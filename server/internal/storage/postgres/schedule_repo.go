package postgres

import (
	"context"
	"fmt"
	"time"

	"github.com/google/uuid"
	"github.com/rendis/feature-evaluator/internal/domain/schedule"
	"github.com/rendis/feature-evaluator/pkg/apierror"
)

// ScheduleRepo implements schedule.Repository using PostgreSQL.
type ScheduleRepo struct {
	client *Client
}

// NewScheduleRepo creates a new ScheduleRepo.
func NewScheduleRepo(client *Client) *ScheduleRepo {
	return &ScheduleRepo{client: client}
}

// Create inserts a scheduled change.
func (r *ScheduleRepo) Create(ctx context.Context, sc *schedule.ScheduledChange) error {
	if sc.ID == "" {
		id, err := newID()
		if err != nil {
			return err
		}
		sc.ID = id
	}
	sc.WorkspaceKey = wsKey(ctx)

	payloadJSON, err := jsonBytes(sc.Payload, "{}")
	if err != nil {
		return fmt.Errorf("marshal schedule payload: %w", err)
	}
	featureID, err := r.featureIDByKey(ctx, sc.FeatureKey)
	if err != nil {
		return err
	}

	_, err = r.client.db(ctx).Exec(ctx, `
		INSERT INTO schedules (
			id, workspace_key, feature_id, change_type, payload, scheduled_at,
			status, error, executed_at, created_by, created_at
		) VALUES (
			$1, $2, $3, $4, $5::jsonb, $6,
			$7, $8, $9, $10, $11
		)
	`,
		sc.ID,
		sc.WorkspaceKey,
		featureID,
		sc.ChangeType,
		payloadJSON,
		sc.ScheduledAt,
		sc.Status,
		sc.Error,
		sc.ExecutedAt,
		sc.CreatedBy,
		sc.CreatedAt,
	)
	if err != nil {
		return fmt.Errorf("insert schedule: %w", err)
	}

	return nil
}

// GetByID finds a scheduled change by ID.
func (r *ScheduleRepo) GetByID(ctx context.Context, id string) (*schedule.ScheduledChange, error) {
	parsed, err := parseUUID(id)
	if err != nil {
		return nil, apierror.NewBadRequest("invalid schedule ID", "error.invalidId")
	}

	row := r.client.db(ctx).QueryRow(ctx, `
		SELECT s.id, s.workspace_key, f.key, s.change_type, s.payload, s.scheduled_at,
		       s.status, s.error, s.executed_at, s.created_by, s.created_at
		FROM schedules s
		JOIN features f ON f.id = s.feature_id
		WHERE s.workspace_key = $1 AND s.id = $2
	`, wsKey(ctx), parsed)

	sc, err := scanSchedule(row)
	if err != nil {
		if isNoRows(err) {
			return nil, apierror.NewNotFound("scheduled change not found", "error.scheduleNotFound")
		}
		return nil, fmt.Errorf("find schedule: %w", err)
	}

	return sc, nil
}

// Delete removes a change only if it is still pending after waiting for any row lock.
func (r *ScheduleRepo) Delete(ctx context.Context, id string) error {
	parsed, err := parseUUID(id)
	if err != nil {
		return apierror.NewBadRequest("invalid schedule ID", "error.invalidId")
	}

	tag, err := r.client.db(ctx).Exec(ctx, `
		DELETE FROM schedules
		WHERE workspace_key = $1 AND id = $2 AND status = $3
	`, wsKey(ctx), parsed, schedule.StatusPending)
	if err != nil {
		return fmt.Errorf("delete schedule: %w", err)
	}
	if tag.RowsAffected() == 0 {
		return apierror.NewBadRequest("schedule is no longer pending", "error.scheduleNotCancellable")
	}

	return nil
}

// ListByFeature lists scheduled changes for a feature.
func (r *ScheduleRepo) ListByFeature(ctx context.Context, featureKey string) ([]schedule.ScheduledChange, error) {
	rows, err := r.client.db(ctx).Query(ctx, `
		SELECT s.id, s.workspace_key, f.key, s.change_type, s.payload, s.scheduled_at,
		       s.status, s.error, s.executed_at, s.created_by, s.created_at
		FROM schedules s
		JOIN features f ON f.id = s.feature_id
		WHERE s.workspace_key = $1 AND f.key = $2
		ORDER BY s.scheduled_at ASC
	`, wsKey(ctx), featureKey)
	if err != nil {
		return nil, fmt.Errorf("list schedules by feature: %w", err)
	}
	defer rows.Close()

	schedules := make([]schedule.ScheduledChange, 0)
	for rows.Next() {
		sc, err := scanSchedule(rows)
		if err != nil {
			return nil, fmt.Errorf("scan schedule: %w", err)
		}
		schedules = append(schedules, *sc)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate schedules: %w", err)
	}

	if schedules == nil {
		return []schedule.ScheduledChange{}, nil
	}
	return schedules, nil
}

// WithinTx keeps the schedule, feature and changelog changes in the same transaction.
func (r *ScheduleRepo) WithinTx(ctx context.Context, fn func(context.Context) error) error {
	return r.client.WithinTx(ctx, fn)
}

// ClaimNextPending locks the target feature as well as the schedule so workers
// cannot apply overlapping changes to the same feature out of order.
func (r *ScheduleRepo) ClaimNextPending(ctx context.Context, skippedIDs ...string) (*schedule.ScheduledChange, error) {
	row := r.client.db(ctx).QueryRow(ctx, `
		WITH next_schedule AS (
			SELECT s.id, f.key
			FROM schedules s
			JOIN features f ON f.id = s.feature_id
			WHERE s.status = $1 AND s.scheduled_at <= $2
			  AND ($4::text[] IS NULL OR s.id <> ALL($4::text[]::uuid[]))
			  -- SKIP LOCKED can retain a lock on a schedule whose feature was skipped.
			  -- Only the oldest pending change per feature is eligible to take locks.
			  AND NOT EXISTS (
			      SELECT 1 FROM schedules earlier
			      WHERE earlier.workspace_key = s.workspace_key AND earlier.feature_id = s.feature_id
			        AND earlier.status = $1 AND (earlier.scheduled_at, earlier.id) < (s.scheduled_at, s.id)
			  )
			ORDER BY s.scheduled_at, s.id
			FOR UPDATE OF s, f SKIP LOCKED
			LIMIT 1
		)
		UPDATE schedules s
		SET status = $3
		FROM next_schedule ns
		WHERE s.id = ns.id
		RETURNING s.id, s.workspace_key, ns.key, s.change_type, s.payload, s.scheduled_at,
		          s.status, s.error, s.executed_at, s.created_by, s.created_at
	`, schedule.StatusPending, time.Now().UTC(), schedule.StatusExecuting, skippedIDs)
	sc, err := scanSchedule(row)
	if isNoRows(err) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("claim schedule: %w", err)
	}
	return sc, nil
}

// SetCompleted marks a schedule as completed.
func (r *ScheduleRepo) SetCompleted(ctx context.Context, id string) error {
	return r.finish(ctx, id, schedule.StatusCompleted, "")
}

// SetFailed marks a schedule as failed.
func (r *ScheduleRepo) SetFailed(ctx context.Context, id, errMsg string) error {
	return r.finish(ctx, id, schedule.StatusFailed, errMsg)
}

func (r *ScheduleRepo) finish(ctx context.Context, id string, status schedule.Status, errMsg string) error {
	parsed, err := parseUUID(id)
	if err != nil {
		return fmt.Errorf("invalid schedule ID: %w", err)
	}
	tag, err := r.client.db(ctx).Exec(ctx, `
		UPDATE schedules
		SET status = $2, error = $3, executed_at = $4
		WHERE id = $1 AND status = $5 AND workspace_key = $6
	`, parsed, status, errMsg, time.Now().UTC(), schedule.StatusExecuting, wsKey(ctx))
	if err != nil {
		return fmt.Errorf("finish schedule: %w", err)
	}
	if tag.RowsAffected() != 1 {
		return fmt.Errorf("schedule %s is no longer executing", id)
	}
	return nil
}

func (r *ScheduleRepo) featureIDByKey(ctx context.Context, featureKey string) (uuid.UUID, error) {
	var featureID uuid.UUID
	if err := r.client.db(ctx).QueryRow(ctx, `
		SELECT id
		FROM features
		WHERE workspace_key = $1 AND key = $2
	`, wsKey(ctx), featureKey).Scan(&featureID); err != nil {
		if isNoRows(err) {
			return uuid.Nil, apierror.NewNotFound(
				fmt.Sprintf("feature %q not found", featureKey),
				"error.featureNotFound",
			)
		}
		return uuid.Nil, fmt.Errorf("find feature id for schedule: %w", err)
	}

	return featureID, nil
}

type scheduleScanner interface {
	Scan(dest ...any) error
}

func scanSchedule(scanner scheduleScanner) (*schedule.ScheduledChange, error) {
	var sc schedule.ScheduledChange
	var payloadJSON []byte
	if err := scanner.Scan(
		&sc.ID,
		&sc.WorkspaceKey,
		&sc.FeatureKey,
		&sc.ChangeType,
		&payloadJSON,
		&sc.ScheduledAt,
		&sc.Status,
		&sc.Error,
		&sc.ExecutedAt,
		&sc.CreatedBy,
		&sc.CreatedAt,
	); err != nil {
		return nil, err
	}
	if err := decodeJSON(payloadJSON, &sc.Payload); err != nil {
		return nil, err
	}

	return &sc, nil
}
