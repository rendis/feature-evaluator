package postgres

import (
	"context"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/rendis/feature-evaluator/internal/domain/segment"
	"github.com/rendis/feature-evaluator/pkg/apierror"
)

// SegmentRepo implements segment.Repository using PostgreSQL.
type SegmentRepo struct {
	client *Client
}

// NewSegmentRepo creates a new SegmentRepo.
func NewSegmentRepo(client *Client) *SegmentRepo {
	return &SegmentRepo{client: client}
}

// Create inserts a new segment.
func (r *SegmentRepo) Create(ctx context.Context, seg *segment.Segment) error {
	if seg.ID == "" {
		id, err := newID()
		if err != nil {
			return err
		}
		seg.ID = id
	}
	seg.WorkspaceKey = wsKey(ctx)

	metadataJSON, err := jsonBytes(seg.Metadata, "{}")
	if err != nil {
		return fmt.Errorf("marshal segment metadata: %w", err)
	}
	schemaJSON, err := jsonBytes(seg.Schema, "{}")
	if err != nil {
		return fmt.Errorf("marshal segment schema: %w", err)
	}
	previewFieldsJSON, err := jsonBytes(seg.PreviewFields, "[]")
	if err != nil {
		return fmt.Errorf("marshal segment preview fields: %w", err)
	}

	_, err = r.client.db(ctx).Exec(ctx, `
		INSERT INTO segments (
			id, workspace_key, key, name, description, metadata, schema, record_key_path,
			active_dataset_version, preview_fields, source_type, record_count,
			membership_cache_enabled, membership_cache_ttl_seconds,
			record_cache_enabled, record_cache_ttl_seconds,
			last_import_at, created_at, updated_at, created_by, updated_by
		) VALUES (
			$1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8,
			$9, $10::jsonb, $11, $12, $13, $14,
			$15, $16,
			$17, $18, $19, $20, $21
		)
	`,
		seg.ID,
		seg.WorkspaceKey,
		seg.Key,
		seg.Name,
		seg.Description,
		metadataJSON,
		schemaJSON,
		seg.RecordKeyPath,
		seg.ActiveDatasetVersion,
		previewFieldsJSON,
		seg.SourceType,
		seg.RecordCount,
		seg.MembershipCacheEnabled,
		seg.MembershipCacheTTLSeconds,
		seg.RecordCacheEnabled,
		seg.RecordCacheTTLSeconds,
		seg.LastImportAt,
		seg.CreatedAt,
		seg.UpdatedAt,
		seg.CreatedBy,
		seg.UpdatedBy,
	)
	if isUniqueViolation(err) {
		return apierror.NewConflict(
			fmt.Sprintf("segment with key %q already exists", seg.Key),
			"error.segmentKeyExists",
		)
	}
	if err != nil {
		return fmt.Errorf("insert segment: %w", err)
	}

	return nil
}

const segmentColumns = `id, workspace_key, key, name, description, metadata, schema, record_key_path,
		       active_dataset_version, preview_fields, source_type, record_count,
		       membership_cache_enabled, membership_cache_ttl_seconds,
		       record_cache_enabled, record_cache_ttl_seconds,
		       last_import_at, created_at, updated_at, created_by, updated_by`

// GetByKey finds a segment by key.
func (r *SegmentRepo) GetByKey(ctx context.Context, key string) (*segment.Segment, error) {
	row := r.client.db(ctx).QueryRow(ctx, `
		SELECT `+segmentColumns+`
		FROM segments
		WHERE workspace_key = $1 AND key = $2
	`, wsKey(ctx), key)

	seg, err := scanSegment(row, nil)
	if err != nil {
		if isNoRows(err) {
			return nil, apierror.NewNotFound(
				fmt.Sprintf("segment %q not found", key),
				"error.segmentNotFound",
			)
		}
		return nil, fmt.Errorf("find segment: %w", err)
	}

	return seg, nil
}

// Update updates mutable segment fields.
func (r *SegmentRepo) Update(ctx context.Context, seg *segment.Segment, expected *time.Time) error {
	metadataJSON, err := jsonBytes(seg.Metadata, "null")
	if err != nil {
		return fmt.Errorf("marshal segment metadata: %w", err)
	}
	tag, err := r.client.db(ctx).Exec(ctx, `
		UPDATE segments
		SET name = $3, description = $4, metadata = COALESCE(NULLIF($5::jsonb, 'null'::jsonb), metadata),
		    membership_cache_enabled = $6, membership_cache_ttl_seconds = $7,
		    record_cache_enabled = $8, record_cache_ttl_seconds = $9,
		    updated_at = GREATEST($10, updated_at + INTERVAL '1 microsecond'), updated_by = $11
		WHERE workspace_key = $1 AND key = $2 AND ($12::timestamptz IS NULL OR updated_at = $12)
	`, wsKey(ctx), seg.Key, seg.Name, seg.Description, metadataJSON,
		seg.MembershipCacheEnabled, seg.MembershipCacheTTLSeconds,
		seg.RecordCacheEnabled, seg.RecordCacheTTLSeconds,
		seg.UpdatedAt, seg.UpdatedBy, expected,
	)
	if err != nil {
		return fmt.Errorf("update segment: %w", err)
	}
	if tag.RowsAffected() == 0 {
		return segmentWriteMiss(seg.Key, expected)
	}
	return nil
}

// UpdateDataset publishes the imported version without overwriting concurrent edits.
func (r *SegmentRepo) UpdateDataset(ctx context.Context, seg *segment.Segment, expected *time.Time) error {
	schemaJSON, err := jsonBytes(seg.Schema, "{}")
	if err != nil {
		return fmt.Errorf("marshal segment schema: %w", err)
	}
	previewFieldsJSON, err := jsonBytes(seg.PreviewFields, "[]")
	if err != nil {
		return fmt.Errorf("marshal segment preview fields: %w", err)
	}

	tag, err := r.client.db(ctx).Exec(ctx, `
		UPDATE segments
		SET schema = $3::jsonb, record_key_path = $4, active_dataset_version = $5,
		    preview_fields = $6::jsonb, source_type = $7, record_count = $8,
		    last_import_at = $9, updated_at = GREATEST($10, updated_at + INTERVAL '1 microsecond'), updated_by = $11
		WHERE workspace_key = $1 AND id = $2 AND ($12::timestamptz IS NULL OR updated_at = $12)
	`, wsKey(ctx), seg.ID, schemaJSON, seg.RecordKeyPath, seg.ActiveDatasetVersion,
		previewFieldsJSON, seg.SourceType, seg.RecordCount, seg.LastImportAt, seg.UpdatedAt, seg.UpdatedBy, expected,
	)
	if err != nil {
		return fmt.Errorf("update segment dataset: %w", err)
	}
	if tag.RowsAffected() == 0 {
		return segmentWriteMiss(seg.Key, expected)
	}

	return nil
}

// Delete removes the segment and its records through ON DELETE CASCADE.
func (r *SegmentRepo) Delete(ctx context.Context, key string, expected *time.Time) error {
	tag, err := r.client.db(ctx).Exec(ctx, `
		DELETE FROM segments
		WHERE workspace_key = $1 AND key = $2 AND ($3::timestamptz IS NULL OR updated_at = $3)
	`, wsKey(ctx), key, expected)
	if err != nil {
		return fmt.Errorf("delete segment: %w", err)
	}
	if tag.RowsAffected() == 0 {
		return segmentWriteMiss(key, expected)
	}

	return nil
}

func segmentWriteMiss(key string, expected *time.Time) error {
	if expected != nil {
		return apierror.NewConflict("segment changed since it was loaded", "error.editConflict")
	}
	return segmentNotFound(key)
}

// List returns paginated segments.
func (r *SegmentRepo) List(ctx context.Context, params segment.ListParams) (*segment.ListResult, error) {
	const filter = `workspace_key = $1 AND ($2 = '%%' OR key ILIKE $2 OR name ILIKE $2)`
	const order = ` ORDER BY created_at DESC, key ASC`
	rows, err := r.client.db(ctx).Query(ctx, `
		SELECT `+segmentColumns+`, totals.total
		FROM (SELECT COUNT(*) FROM segments WHERE `+filter+`) totals(total)
		LEFT JOIN (
			SELECT * FROM segments WHERE `+filter+order+`
			LIMIT $3 OFFSET $4
		) page ON true`+order, wsKey(ctx), containsPattern(params.Search), params.PageSize, pageOffset(params.Page, params.PageSize))
	if err != nil {
		return nil, fmt.Errorf("list segments: %w", err)
	}
	segments, total, err := scanSegmentPage(rows, scanSegment)
	if err != nil {
		return nil, fmt.Errorf("scan segments: %w", err)
	}

	return &segment.ListResult{
		Data:       segments,
		Total:      total,
		Page:       params.Page,
		PageSize:   params.PageSize,
		TotalPages: calcTotalPages(total, params.PageSize),
	}, nil
}

// Both lists append the total to each row. A null ID represents an empty
// page with a count, while no rows at all means the parent segment is absent.
func scanSegmentPage[T any](rows pgx.Rows, scan func(pgx.Row, *int64) (*T, error)) ([]T, int64, error) {
	defer rows.Close()
	items := make([]T, 0)
	total := int64(-1)
	for rows.Next() {
		if rows.RawValues()[0] == nil {
			dest := make([]any, len(rows.RawValues()))
			dest[len(dest)-1] = &total
			if err := rows.Scan(dest...); err != nil {
				return nil, 0, err
			}
			continue
		}
		item, err := scan(rows, &total)
		if err != nil {
			return nil, 0, err
		}
		items = append(items, *item)
	}
	return items, total, rows.Err()
}

func scanSegment(scanner pgx.Row, total *int64) (*segment.Segment, error) {
	var seg segment.Segment
	var metadataJSON []byte
	var schemaJSON []byte
	var previewFieldsJSON []byte
	dest := []any{
		&seg.ID,
		&seg.WorkspaceKey,
		&seg.Key,
		&seg.Name,
		&seg.Description,
		&metadataJSON,
		&schemaJSON,
		&seg.RecordKeyPath,
		&seg.ActiveDatasetVersion,
		&previewFieldsJSON,
		&seg.SourceType,
		&seg.RecordCount,
		&seg.MembershipCacheEnabled,
		&seg.MembershipCacheTTLSeconds,
		&seg.RecordCacheEnabled,
		&seg.RecordCacheTTLSeconds,
		&seg.LastImportAt,
		&seg.CreatedAt,
		&seg.UpdatedAt,
		&seg.CreatedBy,
		&seg.UpdatedBy,
	}
	if total != nil {
		dest = append(dest, total)
	}
	if err := scanner.Scan(dest...); err != nil {
		return nil, err
	}
	if err := decodeJSON(metadataJSON, &seg.Metadata); err != nil {
		return nil, err
	}
	if err := decodeJSON(schemaJSON, &seg.Schema); err != nil {
		return nil, err
	}
	if err := decodeJSON(previewFieldsJSON, &seg.PreviewFields); err != nil {
		return nil, err
	}

	return &seg, nil
}
