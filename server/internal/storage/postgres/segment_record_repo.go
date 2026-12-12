package postgres

import (
	"context"
	"fmt"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/rendis/feature-evaluator/internal/domain/segment"
	"github.com/rendis/feature-evaluator/pkg/apierror"
)

// SegmentRecordRepo implements segment.RecordRepository using PostgreSQL.
type SegmentRecordRepo struct {
	client *Client
}

// NewSegmentRecordRepo creates a new SegmentRecordRepo.
func NewSegmentRecordRepo(client *Client) *SegmentRecordRepo {
	return &SegmentRecordRepo{client: client}
}

// ListRecords returns paginated records from the active dataset.
func (r *SegmentRecordRepo) ListRecords(ctx context.Context, params segment.RecordListParams) (*segment.RecordListResult, error) {
	const filter = `r.workspace_key = $1 AND r.segment_id = s.id AND r.dataset_version = s.active_dataset_version
		AND ($3 = '%%' OR r.record_key ILIKE $3)`
	const order = ` ORDER BY r.created_at DESC, r.record_key ASC`
	rows, err := r.client.db(ctx).Query(ctx, `
		SELECT r.id, r.workspace_key, s.key, r.dataset_version, r.record_key, r.attributes, r.created_at, totals.total
		FROM segments s
		CROSS JOIN LATERAL (SELECT COUNT(*) FROM segment_records r WHERE `+filter+`) totals(total)
		LEFT JOIN LATERAL (
			SELECT r.* FROM segment_records r WHERE `+filter+order+`
			LIMIT $4 OFFSET $5
		) r ON true
		WHERE s.workspace_key = $1 AND s.key = $2`+order,
		wsKey(ctx), params.SegmentKey, containsPattern(params.Query),
		params.PageSize, pageOffset(params.Page, params.PageSize))
	if err != nil {
		return nil, fmt.Errorf("list segment records: %w", err)
	}
	records, total, err := scanSegmentPage(rows, scanSegmentRecord)
	if err != nil {
		return nil, fmt.Errorf("scan segment records: %w", err)
	}
	if total < 0 {
		return nil, segmentNotFound(params.SegmentKey)
	}

	return &segment.RecordListResult{
		Data:       records,
		Total:      total,
		Page:       params.Page,
		PageSize:   params.PageSize,
		TotalPages: calcTotalPages(total, params.PageSize),
	}, nil
}

// Keep the segment row when its active dataset has no matching record.
const activeRecordLookup = `
	FROM segments s
	LEFT JOIN segment_records r ON r.segment_id = s.id AND r.workspace_key = s.workspace_key
		AND r.dataset_version = s.active_dataset_version AND r.record_key = $3
	WHERE s.workspace_key = $1 AND s.key = $2`

// GetRecordByKey returns the record from the active dataset.
func (r *SegmentRecordRepo) GetRecordByKey(ctx context.Context, segmentKey, recordKey string) (*segment.Record, error) {
	rows, err := r.client.db(ctx).Query(ctx, `
		SELECT r.id, r.workspace_key, s.key, r.dataset_version, r.record_key, r.attributes, r.created_at`+
		activeRecordLookup, wsKey(ctx), segmentKey, recordKey)
	if err != nil {
		return nil, fmt.Errorf("find segment record: %w", err)
	}
	defer rows.Close()
	if !rows.Next() {
		if err := rows.Err(); err != nil {
			return nil, fmt.Errorf("find segment record: %w", err)
		}
		return nil, segmentNotFound(segmentKey)
	}
	if rows.RawValues()[0] == nil {
		return nil, apierror.NewNotFound(fmt.Sprintf("segment record %q not found", recordKey), "error.segmentRecordNotFound")
	}
	record, err := scanSegmentRecord(rows, nil)
	if err != nil {
		return nil, fmt.Errorf("scan segment record: %w", err)
	}
	return record, nil
}

// InsertMany imports a full dataset version in bulk.
func (r *SegmentRecordRepo) InsertMany(ctx context.Context, records []segment.Record) error {
	if len(records) == 0 {
		return nil
	}

	segmentKey := records[0].SegmentKey
	segmentID, err := r.segmentIDByKey(ctx, segmentKey)
	if err != nil {
		return err
	}

	rows := make([][]any, 0, len(records))
	workspaceKey := wsKey(ctx)
	for _, record := range records {
		id := record.ID
		if id == "" {
			generated, err := newID()
			if err != nil {
				return err
			}
			id = generated
		}
		attributesJSON, err := jsonBytes(record.Attributes, "{}")
		if err != nil {
			return fmt.Errorf("marshal segment record attributes: %w", err)
		}
		rows = append(rows, []any{id, workspaceKey, segmentID, record.DatasetVersion, record.RecordKey, attributesJSON, record.CreatedAt})
	}

	_, err = r.client.db(ctx).CopyFrom(
		ctx,
		pgx.Identifier{"segment_records"},
		[]string{"id", "workspace_key", "segment_id", "dataset_version", "record_key", "attributes", "created_at"},
		pgx.CopyFromRows(rows),
	)
	if err != nil {
		return fmt.Errorf("copy segment records: %w", err)
	}

	return nil
}

// DeleteAllBySegmentExceptVersion deletes stale dataset versions.
func (r *SegmentRecordRepo) DeleteAllBySegmentExceptVersion(ctx context.Context, segmentKey, datasetVersion string) (int64, error) {
	segmentID, err := r.segmentIDByKey(ctx, segmentKey)
	if err != nil {
		return 0, err
	}

	tag, err := r.client.db(ctx).Exec(ctx, `
		DELETE FROM segment_records
		WHERE workspace_key = $1
		  AND segment_id = $2
		  AND dataset_version <> $3
	`, wsKey(ctx), segmentID, datasetVersion)
	if err != nil {
		return 0, fmt.Errorf("delete stale segment records: %w", err)
	}

	return tag.RowsAffected(), nil
}

// ExistsRecordKey returns membership and its active version from one snapshot.
func (r *SegmentRecordRepo) ExistsRecordKey(ctx context.Context, segmentKey, recordKey string) (bool, string, error) {
	var exists bool
	var version string
	err := r.client.db(ctx).QueryRow(ctx, `
		SELECT r.record_key IS NOT NULL, s.active_dataset_version`+
		activeRecordLookup, wsKey(ctx), segmentKey, recordKey).Scan(&exists, &version)
	if isNoRows(err) {
		return false, "", segmentNotFound(segmentKey)
	}
	if err != nil {
		return false, "", fmt.Errorf("exists segment record key: %w", err)
	}
	return exists, version, nil
}

func (r *SegmentRecordRepo) segmentIDByKey(ctx context.Context, segmentKey string) (uuid.UUID, error) {
	var segmentID uuid.UUID
	if err := r.client.db(ctx).QueryRow(ctx, `
		SELECT id
		FROM segments
		WHERE workspace_key = $1 AND key = $2
	`, wsKey(ctx), segmentKey).Scan(&segmentID); err != nil {
		if isNoRows(err) {
			return uuid.Nil, segmentNotFound(segmentKey)
		}
		return uuid.Nil, fmt.Errorf("find segment id: %w", err)
	}

	return segmentID, nil
}

func segmentNotFound(key string) error {
	return apierror.NewNotFound(fmt.Sprintf("segment %q not found", key), "error.segmentNotFound")
}

func scanSegmentRecord(scanner pgx.Row, total *int64) (*segment.Record, error) {
	var record segment.Record
	var attributesJSON []byte
	dest := []any{
		&record.ID,
		&record.WorkspaceKey,
		&record.SegmentKey,
		&record.DatasetVersion,
		&record.RecordKey,
		&attributesJSON,
		&record.CreatedAt,
	}
	if total != nil {
		dest = append(dest, total)
	}
	if err := scanner.Scan(dest...); err != nil {
		return nil, err
	}
	if err := decodeJSON(attributesJSON, &record.Attributes); err != nil {
		return nil, err
	}

	return &record, nil
}
