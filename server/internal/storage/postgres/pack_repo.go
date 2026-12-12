package postgres

import (
	"context"
	"fmt"
	"time"

	"github.com/google/uuid"
	"github.com/rendis/feature-evaluator/internal/domain/pack"
	"github.com/rendis/feature-evaluator/pkg/apierror"
)

// PackRepo implements pack.Repository using PostgreSQL.
type PackRepo struct {
	client *Client
}

// NewPackRepo creates a new PackRepo.
func NewPackRepo(client *Client) *PackRepo {
	return &PackRepo{client: client}
}

// Create inserts a new pack and its feature mappings.
func (r *PackRepo) Create(ctx context.Context, p *pack.Pack) error {
	if p.ID == "" {
		id, err := newID()
		if err != nil {
			return err
		}
		p.ID = id
	}
	p.WorkspaceKey = wsKey(ctx)

	metadataJSON, err := jsonBytes(p.Metadata, "{}")
	if err != nil {
		return fmt.Errorf("marshal pack metadata: %w", err)
	}

	return r.WithInheritanceLock(ctx, func(txCtx context.Context) error {
		_, err := r.client.db(txCtx).Exec(txCtx, `
			INSERT INTO packs (
				id, workspace_key, key, name, description, enabled, metadata,
				created_at, updated_at, created_by, updated_by, tier_key, trial_until
			) VALUES (
				$1, $2, $3, $4, $5, $6, $7::jsonb,
				$8, $9, $10, $11, $12, $13
			)
		`,
			p.ID,
			p.WorkspaceKey,
			p.Key,
			p.Name,
			p.Description,
			p.Enabled,
			metadataJSON,
			p.CreatedAt,
			p.UpdatedAt,
			p.CreatedBy,
			p.UpdatedBy,
			p.TierKey,
			p.TrialUntil,
		)
		if isUniqueViolation(err) {
			return apierror.NewConflict(
				fmt.Sprintf("pack with key %q already exists", p.Key),
				"error.packKeyExists",
			)
		}
		if err != nil {
			return fmt.Errorf("insert pack: %w", err)
		}

		if err := r.insertPackFeatures(txCtx, p.ID, p.WorkspaceKey, p.FeatureKeys); err != nil {
			return err
		}

		return r.insertPackInheritance(txCtx, p.ID, p.WorkspaceKey, p.InheritsFrom)
	})
}

// Read the associations in the same snapshot as the updated_at version.
const packSelect = `
	SELECT p.id, p.workspace_key, p.key, p.name, p.description, p.enabled, p.metadata,
	       p.created_at, p.updated_at, p.created_by, p.updated_by, p.tier_key, p.trial_until,
	       ARRAY(SELECT f.key FROM pack_features pf JOIN features f ON f.id = pf.feature_id
	             WHERE pf.pack_id = p.id ORDER BY pf.position, f.key),
	       ARRAY(SELECT parent.key FROM pack_inheritance i JOIN packs parent ON parent.id = i.parent_pack_id
	             WHERE i.pack_id = p.id ORDER BY i.position)
	FROM packs p
`

// GetByKey finds a pack by key.
func (r *PackRepo) GetByKey(ctx context.Context, key string) (*pack.Pack, error) {
	row := r.client.db(ctx).QueryRow(ctx, packSelect+`
		WHERE p.workspace_key = $1 AND p.key = $2
	`, wsKey(ctx), key)

	p, err := scanPack(row)
	if err != nil {
		if isNoRows(err) {
			return nil, apierror.NewNotFound(
				fmt.Sprintf("pack %q not found", key),
				"error.packNotFound",
			)
		}
		return nil, fmt.Errorf("find pack: %w", err)
	}

	return p, nil
}

// Update updates a pack and replaces its feature mappings.
func (r *PackRepo) Update(ctx context.Context, p *pack.Pack, expectedUpdatedAt *time.Time) error {
	metadataJSON, err := jsonBytes(p.Metadata, "{}")
	if err != nil {
		return fmt.Errorf("marshal pack metadata: %w", err)
	}

	return r.WithInheritanceLock(ctx, func(txCtx context.Context) error {
		err := r.client.db(txCtx).QueryRow(txCtx, `
			UPDATE packs
			SET name = $3, description = $4, enabled = $5, metadata = $6::jsonb,
			    updated_at = GREATEST(clock_timestamp(), updated_at + INTERVAL '1 microsecond'),
			    updated_by = $7, tier_key = $8, trial_until = $9
			WHERE workspace_key = $1 AND key = $2 AND ($10::timestamptz IS NULL OR updated_at = $10)
			RETURNING id, created_at, created_by, updated_at
		`, wsKey(txCtx), p.Key, p.Name, p.Description, p.Enabled, metadataJSON,
			p.UpdatedBy, p.TierKey, p.TrialUntil, expectedUpdatedAt,
		).Scan(&p.ID, &p.CreatedAt, &p.CreatedBy, &p.UpdatedAt)
		if isNoRows(err) {
			if expectedUpdatedAt != nil {
				return apierror.NewConflict("pack was modified, reload before editing", "error.packVersionConflict")
			}
			return apierror.NewNotFound(fmt.Sprintf("pack %q not found", p.Key), "error.packNotFound")
		}
		if err != nil {
			return fmt.Errorf("update pack: %w", err)
		}
		if _, err := r.client.db(txCtx).Exec(txCtx, `DELETE FROM pack_features WHERE pack_id = $1`, p.ID); err != nil {
			return fmt.Errorf("delete existing pack features: %w", err)
		}
		if err := r.insertPackFeatures(txCtx, p.ID, wsKey(txCtx), p.FeatureKeys); err != nil {
			return err
		}
		if _, err := r.client.db(txCtx).Exec(txCtx, `DELETE FROM pack_inheritance WHERE pack_id = $1`, p.ID); err != nil {
			return fmt.Errorf("delete pack inheritance: %w", err)
		}
		return r.insertPackInheritance(txCtx, p.ID, wsKey(txCtx), p.InheritsFrom)
	})
}

// Delete removes a pack and advances the revisions of its direct children.
func (r *PackRepo) Delete(ctx context.Context, key string) error {
	return r.WithInheritanceLock(ctx, func(txCtx context.Context) error {
		db := r.client.db(txCtx)
		if _, err := db.Exec(txCtx, `
			UPDATE packs child
			SET updated_at = GREATEST(clock_timestamp(), child.updated_at + INTERVAL '1 microsecond')
			WHERE child.workspace_key = $1 AND EXISTS (
				SELECT 1 FROM pack_inheritance i
				JOIN packs parent ON parent.id = i.parent_pack_id
				WHERE i.pack_id = child.id AND parent.workspace_key = $1 AND parent.key = $2
			)
		`, wsKey(txCtx), key); err != nil {
			return fmt.Errorf("advance child pack revisions: %w", err)
		}

		tag, err := db.Exec(txCtx, `
			DELETE FROM packs WHERE workspace_key = $1 AND key = $2
		`, wsKey(txCtx), key)
		if err != nil {
			return fmt.Errorf("delete pack: %w", err)
		}
		if tag.RowsAffected() == 0 {
			return apierror.NewNotFound(fmt.Sprintf("pack %q not found", key), "error.packNotFound")
		}
		return nil
	})
}

// List returns all packs for the workspace.
func (r *PackRepo) List(ctx context.Context) ([]pack.Pack, error) {
	return r.list(ctx, packSelect+` WHERE p.workspace_key = $1 ORDER BY p.updated_at DESC, p.key`, wsKey(ctx))
}

// Toggle enables or disables a pack.
func (r *PackRepo) Toggle(ctx context.Context, key string, enabled bool, updatedBy string) error {
	tag, err := r.client.db(ctx).Exec(ctx, `
		UPDATE packs
		SET enabled = $3, updated_by = $4,
		    updated_at = GREATEST(clock_timestamp(), updated_at + INTERVAL '1 microsecond')
		WHERE workspace_key = $1 AND key = $2
	`, wsKey(ctx), key, enabled, updatedBy)
	if err != nil {
		return fmt.Errorf("toggle pack: %w", err)
	}
	if tag.RowsAffected() == 0 {
		return apierror.NewNotFound(
			fmt.Sprintf("pack %q not found", key),
			"error.packNotFound",
		)
	}

	return nil
}

// ReferencesByFeature fetches only direct links for the requested page, including disabled packs.
func (r *PackRepo) ReferencesByFeature(ctx context.Context, ids []string) (map[string]pack.References, error) {
	rows, err := r.client.db(ctx).Query(ctx, `
        SELECT pf.feature_id, p.key, p.name, p.tier_key
        FROM pack_features pf
        JOIN packs p ON p.id = pf.pack_id
        JOIN features f ON f.id = pf.feature_id
        WHERE p.workspace_key = $1 AND f.workspace_key = $1 AND pf.feature_id = ANY($2::text[]::uuid[])
        ORDER BY p.updated_at DESC, p.key
    `, wsKey(ctx), ids)
	if err != nil {
		return nil, fmt.Errorf("list pack references: %w", err)
	}
	defer rows.Close()
	refs := make(map[string]pack.References, len(ids))
	for rows.Next() {
		var id string
		var ref pack.Reference
		if err := rows.Scan(&id, &ref.Key, &ref.Name, &ref.TierKey); err != nil {
			return nil, fmt.Errorf("scan pack reference: %w", err)
		}
		refs[id] = append(refs[id], ref)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate pack references: %w", err)
	}
	return refs, nil
}

func (r *PackRepo) list(ctx context.Context, query string, args ...any) ([]pack.Pack, error) {
	rows, err := r.client.db(ctx).Query(ctx, query, args...)
	if err != nil {
		return nil, fmt.Errorf("list packs: %w", err)
	}
	defer rows.Close()

	packs := make([]pack.Pack, 0)
	for rows.Next() {
		item, err := scanPack(rows)
		if err != nil {
			return nil, fmt.Errorf("scan pack: %w", err)
		}
		packs = append(packs, *item)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate packs: %w", err)
	}
	return packs, nil
}

func (r *PackRepo) insertPackFeatures(ctx context.Context, packID string, workspaceKey string, featureKeys []string) error {
	if len(featureKeys) == 0 {
		return nil
	}

	rows, err := r.client.db(ctx).Query(ctx, `
		SELECT id, key
		FROM features
		WHERE workspace_key = $1 AND key = ANY($2)
	`, workspaceKey, featureKeys)
	if err != nil {
		return fmt.Errorf("load features for pack: %w", err)
	}
	defer rows.Close()

	featureIDs := make(map[string]uuid.UUID, len(featureKeys))
	for rows.Next() {
		var id uuid.UUID
		var key string
		if err := rows.Scan(&id, &key); err != nil {
			return fmt.Errorf("scan feature for pack: %w", err)
		}
		featureIDs[key] = id
	}
	if err := rows.Err(); err != nil {
		return fmt.Errorf("iterate features for pack: %w", err)
	}

	ids := make([]uuid.UUID, len(featureKeys))
	for idx, key := range featureKeys {
		id, ok := featureIDs[key]
		if !ok {
			return apierror.NewBadRequest(
				fmt.Sprintf("feature %q does not exist", key),
				"error.featureNotFound",
			)
		}

		ids[idx] = id
	}
	_, err = r.client.db(ctx).Exec(ctx, `
		INSERT INTO pack_features (pack_id, feature_id, position)
		SELECT $1, id, pos - 1 FROM unnest($2::uuid[]) WITH ORDINALITY AS input(id, pos)
	`, packID, ids)
	if isUniqueViolation(err) {
		return apierror.NewBadRequest("duplicate feature in pack", "error.badRequest")
	}
	if err != nil {
		return fmt.Errorf("insert pack feature associations: %w", err)
	}
	return nil
}

func (r *PackRepo) insertPackInheritance(ctx context.Context, packID, workspaceKey string, parentKeys []string) error {
	if len(parentKeys) == 0 {
		return nil
	}

	rows, err := r.client.db(ctx).Query(ctx, `
		SELECT id, key
		FROM packs
		WHERE workspace_key = $1 AND key = ANY($2)
	`, workspaceKey, parentKeys)
	if err != nil {
		return fmt.Errorf("load parent packs for inheritance: %w", err)
	}
	defer rows.Close()

	parentIDs := make(map[string]uuid.UUID, len(parentKeys))
	for rows.Next() {
		var id uuid.UUID
		var key string
		if err := rows.Scan(&id, &key); err != nil {
			return fmt.Errorf("scan parent pack for inheritance: %w", err)
		}
		parentIDs[key] = id
	}
	if err := rows.Err(); err != nil {
		return fmt.Errorf("iterate parent packs for inheritance: %w", err)
	}

	ids := make([]uuid.UUID, len(parentKeys))
	for idx, key := range parentKeys {
		id, ok := parentIDs[key]
		if !ok {
			return apierror.NewBadRequest(
				fmt.Sprintf("parent pack %q does not exist", key),
				"error.packNotFound",
			)
		}

		ids[idx] = id
	}
	_, err = r.client.db(ctx).Exec(ctx, `
		INSERT INTO pack_inheritance (pack_id, parent_pack_id, position)
		SELECT $1, id, pos - 1 FROM unnest($2::uuid[]) WITH ORDINALITY AS input(id, pos)
	`, packID, ids)
	if isUniqueViolation(err) {
		return apierror.NewBadRequest("duplicate parent pack in pack", "error.badRequest")
	}
	if err != nil {
		return fmt.Errorf("insert pack parent pack associations: %w", err)
	}
	return nil
}

// WithInheritanceLock serializes pack association writes in a workspace.
func (r *PackRepo) WithInheritanceLock(ctx context.Context, fn func(context.Context) error) error {
	return withPackAssociationsLock(ctx, r.client, fn)
}

// Take this lock before touching pack or feature rows so cascades and edits
// agree on which packs need a new revision. Foreign key checks can proceed.
func withPackAssociationsLock(ctx context.Context, client *Client, fn func(context.Context) error) error {
	return client.WithinTx(ctx, func(txCtx context.Context) error {
		if _, err := client.db(txCtx).Exec(txCtx,
			`SELECT key FROM workspaces WHERE key = $1 FOR NO KEY UPDATE`, wsKey(txCtx)); err != nil {
			return fmt.Errorf("lock pack associations: %w", err)
		}
		return fn(txCtx)
	})
}

// ListAllInheritance includes packs with no parents, so service validation can
// distinguish a leaf from an unknown key without reloading each parent.
func (r *PackRepo) ListAllInheritance(ctx context.Context) (map[string][]string, error) {
	rows, err := r.client.db(ctx).Query(ctx, `
		SELECT p.key, ARRAY(SELECT parent.key FROM pack_inheritance i
		                   JOIN packs parent ON parent.id = i.parent_pack_id
		                   WHERE i.pack_id = p.id ORDER BY i.position)
		FROM packs p WHERE p.workspace_key = $1
	`, wsKey(ctx))
	if err != nil {
		return nil, fmt.Errorf("list all pack inheritance: %w", err)
	}
	defer rows.Close()

	result := make(map[string][]string)
	for rows.Next() {
		var key string
		var parents []string
		if err := rows.Scan(&key, &parents); err != nil {
			return nil, fmt.Errorf("scan all pack inheritance: %w", err)
		}
		result[key] = parents
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate all pack inheritance: %w", err)
	}
	return result, nil
}

type packScanner interface {
	Scan(dest ...any) error
}

func scanPack(scanner packScanner) (*pack.Pack, error) {
	var p pack.Pack
	var metadataJSON []byte
	if err := scanner.Scan(
		&p.ID,
		&p.WorkspaceKey,
		&p.Key,
		&p.Name,
		&p.Description,
		&p.Enabled,
		&metadataJSON,
		&p.CreatedAt,
		&p.UpdatedAt,
		&p.CreatedBy,
		&p.UpdatedBy,
		&p.TierKey,
		&p.TrialUntil,
		&p.FeatureKeys,
		&p.InheritsFrom,
	); err != nil {
		return nil, err
	}
	if err := decodeJSON(metadataJSON, &p.Metadata); err != nil {
		return nil, err
	}

	return &p, nil
}
