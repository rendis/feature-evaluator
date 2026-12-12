package postgres

import (
	"context"
	"fmt"

	"github.com/google/uuid"
	"github.com/rendis/feature-evaluator/internal/domain/experiment"
)

// ExposureRepo implements experiment.ExposureRepository using PostgreSQL.
type ExposureRepo struct {
	client *Client
}

// NewExposureRepo creates a new ExposureRepo.
func NewExposureRepo(client *Client) *ExposureRepo {
	return &ExposureRepo{client: client}
}

// Upsert inserts or updates an exposure.
func (r *ExposureRepo) Upsert(ctx context.Context, exp *experiment.Exposure) error {
	if exp.ID == "" {
		id, err := newID()
		if err != nil {
			return err
		}
		exp.ID = id
	}
	exp.WorkspaceKey = wsKey(ctx)

	experimentID, err := uuid.Parse(exp.ExperimentID)
	if err != nil {
		return fmt.Errorf("invalid experiment id: %w", err)
	}
	// Skip repeats before ON CONFLICT so they don't even lock the exposure row.
	// The conflict clause still handles simultaneous first assignments.
	var matched bool
	err = r.client.db(ctx).QueryRow(ctx, `
		WITH target AS (
			SELECT e.id, e.feature_id
			FROM experiments e
			JOIN features f ON f.id = e.feature_id AND f.workspace_key = e.workspace_key
			WHERE e.workspace_key = $2 AND e.id = $3 AND f.key = $4
		), saved AS (
			INSERT INTO experiment_exposures AS prior (
				id, workspace_key, experiment_id, feature_id, user_id, variant_key, created_at
			)
			SELECT $1, $2, t.id, t.feature_id, $5, $6, $7
			FROM target t
			WHERE NOT EXISTS (
				SELECT 1 FROM experiment_exposures ee
				WHERE ee.experiment_id = t.id AND ee.user_id = $5 AND ee.variant_key = $6
				  AND ee.feature_id = t.feature_id
			)
			ON CONFLICT (experiment_id, user_id) DO UPDATE
			SET variant_key = EXCLUDED.variant_key, feature_id = EXCLUDED.feature_id
			WHERE (prior.variant_key, prior.feature_id) IS DISTINCT FROM (EXCLUDED.variant_key, EXCLUDED.feature_id)
		)
		SELECT EXISTS (SELECT 1 FROM target)
	`, exp.ID, exp.WorkspaceKey, experimentID, exp.FeatureKey, exp.UserID, exp.VariantKey, exp.CreatedAt).Scan(&matched)
	if err != nil {
		return fmt.Errorf("upsert exposure: %w", err)
	}
	if !matched {
		return fmt.Errorf("experiment does not match exposure feature in workspace")
	}
	return nil
}

// Find finds an exposure by experiment and user.
func (r *ExposureRepo) Find(ctx context.Context, experimentID, userID string) (*experiment.Exposure, error) {
	parsed, err := uuid.Parse(experimentID)
	if err != nil {
		return nil, nil
	}

	row := r.client.db(ctx).QueryRow(ctx, `
		SELECT ee.id, ee.workspace_key, ee.experiment_id::text, f.key, ee.user_id, ee.variant_key, ee.created_at
		FROM experiment_exposures ee
		JOIN features f ON f.id = ee.feature_id
		WHERE ee.workspace_key = $1 AND ee.experiment_id = $2 AND ee.user_id = $3
	`, wsKey(ctx), parsed, userID)

	var exp experiment.Exposure
	if err := row.Scan(&exp.ID, &exp.WorkspaceKey, &exp.ExperimentID, &exp.FeatureKey, &exp.UserID, &exp.VariantKey, &exp.CreatedAt); err != nil {
		if isNoRows(err) {
			return nil, nil
		}
		return nil, fmt.Errorf("find exposure: %w", err)
	}

	return &exp, nil
}

// CountByVariant aggregates exposures by variant.
func (r *ExposureRepo) CountByVariant(ctx context.Context, experimentID string) (map[string]int64, error) {
	parsed, err := uuid.Parse(experimentID)
	if err != nil {
		return map[string]int64{}, nil
	}

	rows, err := r.client.db(ctx).Query(ctx, `
		SELECT variant_key, COUNT(*)
		FROM experiment_exposures
		WHERE workspace_key = $1 AND experiment_id = $2
		GROUP BY variant_key
	`, wsKey(ctx), parsed)
	if err != nil {
		return nil, fmt.Errorf("count exposures by variant: %w", err)
	}
	defer rows.Close()

	result := make(map[string]int64)
	for rows.Next() {
		var key string
		var count int64
		if err := rows.Scan(&key, &count); err != nil {
			return nil, fmt.Errorf("scan exposure aggregate: %w", err)
		}
		result[key] = count
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate exposure aggregates: %w", err)
	}

	return result, nil
}
