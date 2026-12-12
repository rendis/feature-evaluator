package postgres

import (
	"context"
	"fmt"

	"github.com/google/uuid"
	"github.com/rendis/feature-evaluator/internal/domain/experiment"
	"github.com/rendis/feature-evaluator/pkg/apierror"
)

// ExperimentRepo implements experiment.Repository using PostgreSQL.
type ExperimentRepo struct {
	client *Client
}

// NewExperimentRepo creates a new ExperimentRepo.
func NewExperimentRepo(client *Client) *ExperimentRepo {
	return &ExperimentRepo{client: client}
}

// Create inserts a new experiment.
func (r *ExperimentRepo) Create(ctx context.Context, exp *experiment.Experiment) error {
	if exp.ID == "" {
		id, err := newID()
		if err != nil {
			return err
		}
		exp.ID = id
	}
	exp.WorkspaceKey = wsKey(ctx)

	featureID, err := r.featureIDByKey(ctx, exp.FeatureKey)
	if err != nil {
		return err
	}
	exp.FeatureID = featureID.String()
	variantsJSON, err := jsonBytes(exp.Variants, "[]")
	if err != nil {
		return fmt.Errorf("marshal experiment variants: %w", err)
	}
	metricsJSON, err := jsonBytes(exp.Metrics, "[]")
	if err != nil {
		return fmt.Errorf("marshal experiment metrics: %w", err)
	}

	err = r.client.db(ctx).QueryRow(ctx, `
		INSERT INTO experiments (
			id, workspace_key, feature_id, name, description, variants, metrics, status,
			lookup_cache_enabled, lookup_cache_ttl_seconds,
			winner_key, started_at, completed_at, created_by, created_at, updated_at
		) VALUES (
			$1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8,
			$9, $10,
			$11, $12, $13, $14, $15, $16
		) RETURNING created_at, updated_at
	`,
		exp.ID,
		exp.WorkspaceKey,
		featureID,
		exp.Name,
		exp.Description,
		variantsJSON,
		metricsJSON,
		exp.Status,
		exp.LookupCacheEnabled,
		exp.LookupCacheTTLSeconds,
		exp.WinnerKey,
		exp.StartedAt,
		exp.CompletedAt,
		exp.CreatedBy,
		exp.CreatedAt,
		exp.UpdatedAt,
	).Scan(&exp.CreatedAt, &exp.UpdatedAt)
	if err != nil {
		return fmt.Errorf("insert experiment: %w", err)
	}

	return nil
}

// GetByID finds an experiment by ID.
func (r *ExperimentRepo) GetByID(ctx context.Context, id string) (*experiment.Experiment, error) {
	parsed, err := uuid.Parse(id)
	if err != nil {
		return nil, apierror.NewNotFound(
			fmt.Sprintf("experiment %q not found", id),
			"error.experimentNotFound",
		)
	}

	row := r.client.db(ctx).QueryRow(ctx, `
		SELECT e.id, e.workspace_key, f.key, e.feature_id, e.name, e.description, e.variants, e.metrics, e.status,
		       e.lookup_cache_enabled, e.lookup_cache_ttl_seconds,
		       e.winner_key, e.started_at, e.completed_at, e.created_by, e.created_at, e.updated_at
		FROM experiments e
		JOIN features f ON f.id = e.feature_id AND f.workspace_key = e.workspace_key
		WHERE e.workspace_key = $1 AND e.id = $2
	`, wsKey(ctx), parsed)

	exp, err := scanExperiment(row)
	if err != nil {
		if isNoRows(err) {
			return nil, apierror.NewNotFound(
				fmt.Sprintf("experiment %q not found", id),
				"error.experimentNotFound",
			)
		}
		return nil, fmt.Errorf("find experiment: %w", err)
	}

	return exp, nil
}

// WithFeatureLock makes competing starts wait before checking for a running experiment.
func (r *ExperimentRepo) WithFeatureLock(ctx context.Context, featureKey string, fn func(context.Context) error) error {
	return r.client.WithinTx(ctx, func(txCtx context.Context) error {
		if _, err := NewFeatureRepo(r.client).lockFeature(txCtx, featureKey, nil); err != nil {
			return err
		}
		return fn(txCtx)
	})
}

// Update writes only if the revision used to validate the transition is still current.
func (r *ExperimentRepo) Update(ctx context.Context, exp *experiment.Experiment) error {
	parsed, err := uuid.Parse(exp.ID)
	if err != nil {
		return fmt.Errorf("invalid experiment ID: %w", err)
	}

	variantsJSON, err := jsonBytes(exp.Variants, "[]")
	if err != nil {
		return fmt.Errorf("marshal experiment variants: %w", err)
	}
	metricsJSON, err := jsonBytes(exp.Metrics, "[]")
	if err != nil {
		return fmt.Errorf("marshal experiment metrics: %w", err)
	}

	err = r.client.db(ctx).QueryRow(ctx, `
		UPDATE experiments
		SET name = $3, description = $4, variants = $5::jsonb, metrics = $6::jsonb,
		    status = $7, lookup_cache_enabled = $8, lookup_cache_ttl_seconds = $9,
		    winner_key = $10, started_at = $11, completed_at = $12,
		    updated_at = GREATEST(clock_timestamp(), updated_at + interval '1 microsecond')
		WHERE workspace_key = $1 AND id = $2 AND updated_at = $13
		RETURNING updated_at
	`,
		wsKey(ctx),
		parsed,
		exp.Name,
		exp.Description,
		variantsJSON,
		metricsJSON,
		exp.Status,
		exp.LookupCacheEnabled,
		exp.LookupCacheTTLSeconds,
		exp.WinnerKey,
		exp.StartedAt,
		exp.CompletedAt,
		exp.UpdatedAt,
	).Scan(&exp.UpdatedAt)
	if isNoRows(err) {
		return apierror.NewConflict("experiment changed since it was loaded", "error.experimentConflict")
	}
	if err != nil {
		return fmt.Errorf("update experiment: %w", err)
	}

	return nil
}

// List returns all experiments.
func (r *ExperimentRepo) List(ctx context.Context) ([]experiment.Experiment, error) {
	rows, err := r.client.db(ctx).Query(ctx, `
		SELECT e.id, e.workspace_key, f.key, e.feature_id, e.name, e.description, e.variants, e.metrics, e.status,
		       e.lookup_cache_enabled, e.lookup_cache_ttl_seconds,
		       e.winner_key, e.started_at, e.completed_at, e.created_by, e.created_at, e.updated_at
		FROM experiments e
		JOIN features f ON f.id = e.feature_id AND f.workspace_key = e.workspace_key
		WHERE e.workspace_key = $1
		ORDER BY e.updated_at DESC
	`, wsKey(ctx))
	if err != nil {
		return nil, fmt.Errorf("list experiments: %w", err)
	}
	defer rows.Close()

	experiments := make([]experiment.Experiment, 0)
	for rows.Next() {
		exp, err := scanExperiment(rows)
		if err != nil {
			return nil, fmt.Errorf("scan experiment: %w", err)
		}
		experiments = append(experiments, *exp)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate experiments: %w", err)
	}

	if experiments == nil {
		return []experiment.Experiment{}, nil
	}
	return experiments, nil
}

// Legacy workspaces can have multiple running experiments. All reads,
// including cache validation, prefer the most recent start and break ties by ID.
const runningExperimentOrder = "e.started_at DESC NULLS LAST, e.id DESC"

// FindRunningByFeatureKey finds the running experiment for a feature.
func (r *ExperimentRepo) FindRunningByFeatureKey(ctx context.Context, featureKey string) (*experiment.Experiment, error) {
	row := r.client.db(ctx).QueryRow(ctx, `
		SELECT e.id, e.workspace_key, f.key, e.feature_id, e.name, e.description, e.variants, e.metrics, e.status,
		       e.lookup_cache_enabled, e.lookup_cache_ttl_seconds,
		       e.winner_key, e.started_at, e.completed_at, e.created_by, e.created_at, e.updated_at
		FROM experiments e
		JOIN features f ON f.id = e.feature_id AND f.workspace_key = e.workspace_key
		WHERE e.workspace_key = $1 AND f.key = $2 AND e.status = $3
		ORDER BY `+runningExperimentOrder+` LIMIT 1
	`, wsKey(ctx), featureKey, experiment.StatusRunning)

	exp, err := scanExperiment(row)
	if err != nil {
		if isNoRows(err) {
			return nil, nil
		}
		return nil, fmt.Errorf("find running experiment: %w", err)
	}

	return exp, nil
}

// FindRunningByFeatureKeys returns only active assignment data for the requested flags.
func (r *ExperimentRepo) FindRunningByFeatureKeys(ctx context.Context, keys []string) (map[string]*experiment.AssignmentConfig, error) {
	rows, err := r.client.db(ctx).Query(ctx, `
		SELECT DISTINCT ON (f.key) f.key, e.id, e.feature_id, e.variants
		FROM experiments e
		JOIN features f ON f.id = e.feature_id AND f.workspace_key = e.workspace_key
		WHERE e.workspace_key = $1 AND f.key = ANY($2) AND e.status = $3
		ORDER BY f.key, `+runningExperimentOrder+`
	`, wsKey(ctx), keys, experiment.StatusRunning)
	if err != nil {
		return nil, fmt.Errorf("find running experiments: %w", err)
	}
	defer rows.Close()

	running := make(map[string]*experiment.AssignmentConfig)
	for rows.Next() {
		var key string
		var config experiment.AssignmentConfig
		if err := rows.Scan(&key, &config.ID, &config.FeatureID, &config.Variants); err != nil {
			return nil, fmt.Errorf("scan running experiment: %w", err)
		}
		running[key] = &config
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate running experiments: %w", err)
	}
	return running, nil
}

// RunningSnapshotCurrent verifies a cached revision without loading variant and metric JSON.
func (r *ExperimentRepo) RunningSnapshotCurrent(ctx context.Context, snapshot *experiment.Experiment) (bool, error) {
	id, err := uuid.Parse(snapshot.ID)
	if err != nil {
		return false, nil
	}
	var current bool
	err = r.client.db(ctx).QueryRow(ctx, `
		SELECT e.id = $2 AND e.updated_at = $5 AND e.lookup_cache_enabled AND e.lookup_cache_ttl_seconds = $6 AND e.feature_id::text = $7
		FROM experiments e
		JOIN features f ON f.id = e.feature_id AND f.workspace_key = e.workspace_key
		WHERE e.workspace_key = $1 AND f.key = $3 AND e.status = $4
		ORDER BY `+runningExperimentOrder+` LIMIT 1
	`, wsKey(ctx), id, snapshot.FeatureKey, experiment.StatusRunning, snapshot.UpdatedAt, snapshot.LookupCacheTTLSeconds, snapshot.FeatureID).Scan(&current)
	if isNoRows(err) {
		return false, nil
	}
	if err != nil {
		return false, fmt.Errorf("check running experiment snapshot: %w", err)
	}
	return current, nil
}

func (r *ExperimentRepo) featureIDByKey(ctx context.Context, featureKey string) (uuid.UUID, error) {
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
		return uuid.Nil, fmt.Errorf("find experiment feature id: %w", err)
	}

	return featureID, nil
}

type experimentScanner interface {
	Scan(dest ...any) error
}

func scanExperiment(scanner experimentScanner) (*experiment.Experiment, error) {
	var exp experiment.Experiment
	var variantsJSON []byte
	var metricsJSON []byte
	if err := scanner.Scan(
		&exp.ID,
		&exp.WorkspaceKey,
		&exp.FeatureKey,
		&exp.FeatureID,
		&exp.Name,
		&exp.Description,
		&variantsJSON,
		&metricsJSON,
		&exp.Status,
		&exp.LookupCacheEnabled,
		&exp.LookupCacheTTLSeconds,
		&exp.WinnerKey,
		&exp.StartedAt,
		&exp.CompletedAt,
		&exp.CreatedBy,
		&exp.CreatedAt,
		&exp.UpdatedAt,
	); err != nil {
		return nil, err
	}
	if err := decodeJSON(variantsJSON, &exp.Variants); err != nil {
		return nil, err
	}
	if err := decodeJSON(metricsJSON, &exp.Metrics); err != nil {
		return nil, err
	}

	return &exp, nil
}
