package postgres

import (
	"context"
	"fmt"
	"time"

	"github.com/rendis/feature-evaluator/internal/domain/workspace"
	"github.com/rendis/feature-evaluator/pkg/apierror"
)

// WorkspaceRepo implements workspace.Repository using PostgreSQL.
type WorkspaceRepo struct {
	client *Client
}

// NewWorkspaceRepo creates a new WorkspaceRepo.
func NewWorkspaceRepo(client *Client) *WorkspaceRepo {
	return &WorkspaceRepo{client: client}
}

// Create inserts a new workspace row.
func (r *WorkspaceRepo) Create(ctx context.Context, w *workspace.Workspace) error {
	if w.ID == "" {
		id, err := newID()
		if err != nil {
			return err
		}
		w.ID = id
	}

	metadata, err := jsonBytes(w.Metadata, "{}")
	if err != nil {
		return fmt.Errorf("marshal workspace metadata: %w", err)
	}

	_, err = r.client.db(ctx).Exec(ctx, `
		INSERT INTO workspaces (
			id, key, name, description, metadata, created_at, updated_at, created_by, archived_at, archived_by
		) VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7, $8, $9, $10)
	`,
		w.ID,
		w.Key,
		w.Name,
		w.Description,
		metadata,
		w.CreatedAt,
		w.UpdatedAt,
		w.CreatedBy,
		w.ArchivedAt,
		w.ArchivedBy,
	)
	if isUniqueViolation(err) {
		return apierror.NewConflict(
			fmt.Sprintf("workspace with key %q already exists", w.Key),
			"error.workspaceKeyExists",
		)
	}
	if err != nil {
		return fmt.Errorf("insert workspace: %w", err)
	}

	return nil
}

// GetByKey finds a workspace by key.
func (r *WorkspaceRepo) GetByKey(ctx context.Context, key string) (*workspace.Workspace, error) {
	row := r.client.db(ctx).QueryRow(ctx, `
		SELECT id, key, name, description, metadata, created_at, updated_at, created_by, archived_at, archived_by
		FROM workspaces
		WHERE key = $1
	`, key)

	var w workspace.Workspace
	var metadata []byte
	if err := row.Scan(
		&w.ID,
		&w.Key,
		&w.Name,
		&w.Description,
		&metadata,
		&w.CreatedAt,
		&w.UpdatedAt,
		&w.CreatedBy,
		&w.ArchivedAt,
		&w.ArchivedBy,
	); err != nil {
		if isNoRows(err) {
			return nil, apierror.NewNotFound(
				fmt.Sprintf("workspace %q not found", key),
				"error.workspaceNotFound",
			)
		}
		return nil, fmt.Errorf("find workspace: %w", err)
	}
	if err := decodeJSON(metadata, &w.Metadata); err != nil {
		return nil, fmt.Errorf("decode workspace metadata: %w", err)
	}

	return &w, nil
}

// Update changes only the editable fields. Metadata is never decoded and re-encoded on write.
func (r *WorkspaceRepo) Update(ctx context.Context, w *workspace.Workspace, expectedUpdatedAt *time.Time) error {
	err := r.client.db(ctx).QueryRow(ctx, `
 UPDATE workspaces
 SET name = $2, description = $3,
     updated_at = GREATEST(clock_timestamp(), updated_at + INTERVAL '1 microsecond')
 WHERE key = $1 AND ($4::timestamptz IS NULL OR updated_at = $4)
 RETURNING updated_at
 `, w.Key, w.Name, w.Description, expectedUpdatedAt).Scan(&w.UpdatedAt)
	if isNoRows(err) {
		if expectedUpdatedAt != nil {
			return apierror.NewConflict("workspace changed since it was loaded", "error.workspaceVersionConflict")
		}
		return apierror.NewNotFound(fmt.Sprintf("workspace %q not found", w.Key), "error.workspaceNotFound")
	}
	if err != nil {
		return fmt.Errorf("update workspace: %w", err)
	}
	return nil
}

// Archive marks a workspace as archived.
func (r *WorkspaceRepo) Archive(ctx context.Context, key, archivedBy string) error {
	tag, err := r.client.db(ctx).Exec(ctx, `
		UPDATE workspaces
		SET archived_at = NOW(), archived_by = $2, updated_at = NOW()
		WHERE key = $1 AND archived_at IS NULL
	`, key, archivedBy)
	if err != nil {
		return fmt.Errorf("archive workspace: %w", err)
	}
	if tag.RowsAffected() > 0 {
		return nil
	}

	existing, err := r.GetByKey(ctx, key)
	if err != nil {
		return err
	}
	if existing.IsArchived() {
		return apierror.NewConflict(
			fmt.Sprintf("workspace %q is already archived", key),
			"error.workspaceAlreadyArchived",
		)
	}

	return nil
}

// Restore marks an archived workspace as active.
func (r *WorkspaceRepo) Restore(ctx context.Context, key string) error {
	tag, err := r.client.db(ctx).Exec(ctx, `
		UPDATE workspaces
		SET archived_at = NULL, archived_by = '', updated_at = NOW()
		WHERE key = $1 AND archived_at IS NOT NULL
	`, key)
	if err != nil {
		return fmt.Errorf("restore workspace: %w", err)
	}
	if tag.RowsAffected() > 0 {
		return nil
	}

	existing, err := r.GetByKey(ctx, key)
	if err != nil {
		return err
	}
	if !existing.IsArchived() {
		return apierror.NewConflict(
			fmt.Sprintf("workspace %q is already active", key),
			"error.workspaceAlreadyActive",
		)
	}

	return nil
}

// The migration-created default workspace can be claimed only before any memberships exist.
// An empty legacy workspace can be claimed by the authenticated user who created it.
const workspaceCanBootstrap = `
	NOT EXISTS (SELECT 1 FROM members WHERE workspace_key = w.key)
	AND (
		lower(w.created_by) = $1
		OR (w.key = 'default' AND w.created_by = 'system:migration' AND NOT EXISTS (SELECT 1 FROM members))
	)`

// List returns all workspaces for development mode.
func (r *WorkspaceRepo) List(ctx context.Context, includeArchived bool) ([]workspace.Workspace, error) {
	return r.list(ctx, `
		SELECT id, key, name, description, metadata, created_at, updated_at, created_by, archived_at, archived_by, '', false
		FROM workspaces WHERE ($1 OR archived_at IS NULL) ORDER BY key
	`, includeArchived)
}

// ListAccessible returns memberships and eligible bootstrap workspaces without making any changes.
func (r *WorkspaceRepo) ListAccessible(ctx context.Context, email string, includeArchived bool, key string) ([]workspace.Workspace, error) {
	return r.list(ctx, `
		SELECT w.id, w.key, w.name, w.description, w.metadata, w.created_at, w.updated_at,
		       w.created_by, w.archived_at, w.archived_by, COALESCE(m.role, ''), m.role IS NULL
		FROM workspaces w
		LEFT JOIN members m ON m.workspace_key = w.key AND m.email = $1
		WHERE ($2 OR w.archived_at IS NULL)
		  AND ($3 = '' OR w.key = $3)
		  AND $1 <> ''
		  AND (m.role IS NOT NULL OR (`+workspaceCanBootstrap+`))
		ORDER BY w.key
	`, email, includeArchived, key)
}

func (r *WorkspaceRepo) list(ctx context.Context, query string, args ...any) ([]workspace.Workspace, error) {
	rows, err := r.client.db(ctx).Query(ctx, query, args...)
	if err != nil {
		return nil, fmt.Errorf("list workspaces: %w", err)
	}
	defer rows.Close()

	workspaces := make([]workspace.Workspace, 0)
	for rows.Next() {
		var w workspace.Workspace
		var metadata []byte
		if err := rows.Scan(
			&w.ID,
			&w.Key,
			&w.Name,
			&w.Description,
			&metadata,
			&w.CreatedAt,
			&w.UpdatedAt,
			&w.CreatedBy,
			&w.ArchivedAt,
			&w.ArchivedBy,
			&w.MembershipRole,
			&w.BootstrapAvailable,
		); err != nil {
			return nil, fmt.Errorf("scan workspace: %w", err)
		}
		if err := decodeJSON(metadata, &w.Metadata); err != nil {
			return nil, fmt.Errorf("decode workspace metadata: %w", err)
		}
		workspaces = append(workspaces, w)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate workspaces: %w", err)
	}

	return workspaces, nil
}

// IsEmpty identifies a fresh installation. A creating transaction locks the check against other inserts.
func (r *WorkspaceRepo) IsEmpty(ctx context.Context, lock bool) (bool, error) {
	db := r.client.db(ctx)
	if lock {
		if _, err := db.Exec(ctx, `LOCK TABLE workspaces IN SHARE ROW EXCLUSIVE MODE`); err != nil {
			return false, fmt.Errorf("locking workspace bootstrap: %w", err)
		}
	}
	var empty bool
	if err := db.QueryRow(ctx, `SELECT NOT EXISTS (SELECT 1 FROM workspaces)`).Scan(&empty); err != nil {
		return false, fmt.Errorf("checking workspace bootstrap: %w", err)
	}
	return empty, nil
}

// CountActive counts active workspaces.
func (r *WorkspaceRepo) CountActive(ctx context.Context) (int64, error) {
	var count int64
	if err := r.client.db(ctx).QueryRow(ctx, `
		SELECT COUNT(*)
		FROM workspaces
		WHERE archived_at IS NULL
	`).Scan(&count); err != nil {
		return 0, fmt.Errorf("count active workspaces: %w", err)
	}

	return count, nil
}
