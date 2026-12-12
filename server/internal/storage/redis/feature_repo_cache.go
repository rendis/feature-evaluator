package redis

import (
	"context"
	"encoding/json"
	"time"

	"github.com/rendis/feature-evaluator/internal/domain/feature"
	"github.com/rendis/feature-evaluator/internal/domain/observability"
	"github.com/rendis/feature-evaluator/internal/domain/workspace"
)

type featureSource interface {
	feature.Repository
	SnapshotCurrent(ctx context.Context, snapshot *feature.Feature) (bool, error)
}

type featureSnapshot struct {
	feature.Feature
	AuthProfileID string `json:"authProfileId,omitempty"`
}

// CachedFeatureRepo decorates a feature repository with Redis-backed snapshot caching.
type CachedFeatureRepo struct {
	base  featureSource
	cache *Client
}

// NewCachedFeatureRepo creates a Redis-backed feature repository decorator.
func NewCachedFeatureRepo(base featureSource, cache *Client) *CachedFeatureRepo {
	return &CachedFeatureRepo{base: base, cache: cache}
}

// Create implements feature.Repository.
func (r *CachedFeatureRepo) Create(ctx context.Context, feat *feature.Feature) error {
	if err := r.base.Create(ctx, feat); err != nil {
		return err
	}
	r.invalidate(ctx, feat.Key)
	return nil
}

// GetByKey implements feature.Repository.
func (r *CachedFeatureRepo) GetByKey(ctx context.Context, key string) (*feature.Feature, error) {
	start := time.Now()
	cachedFeature, err := r.loadCachedFeature(ctx, key)
	if err != nil {
		return nil, err
	}
	if cachedFeature != nil {
		r.recordLookup(ctx, *cachedFeature, observability.CacheStatusHit, time.Since(start), "cached")
		if trace, ok := observability.TraceRecorderFromContext(ctx); ok && trace != nil {
			trace.MarkUsedRedis()
		}
		return cachedFeature, nil
	}

	feat, err := r.base.GetByKey(ctx, key)
	if err != nil {
		return nil, err
	}

	status := observability.CacheStatusDisabled
	if r.cache != nil && feat.EvalCacheEnabled && feat.EvalCacheTTLSeconds > 0 {
		payload, marshalErr := json.Marshal(featureSnapshot{Feature: *feat, AuthProfileID: feat.AuthProfileID})
		if marshalErr == nil {
			_ = r.cache.Set(
				ctx,
				FeatureWorkspaceKey(workspace.KeyFromContext(ctx), feat.Key),
				payload,
				time.Duration(feat.EvalCacheTTLSeconds)*time.Second,
			)
		}
		status = observability.CacheStatusMiss
	} else if feat.EvalCacheEnabled && feat.EvalCacheTTLSeconds > 0 {
		status = observability.CacheStatusComputed
	}

	r.recordLookup(ctx, *feat, status, time.Since(start), "loaded")
	return feat, nil
}

func (r *CachedFeatureRepo) loadCachedFeature(ctx context.Context, key string) (*feature.Feature, error) {
	if r.cache == nil {
		return nil, nil
	}
	cacheKey := FeatureWorkspaceKey(workspace.KeyFromContext(ctx), key)
	cached, _ := r.cache.Get(ctx, cacheKey)
	if cached == "" {
		return nil, nil
	}
	var snapshot featureSnapshot
	if err := json.Unmarshal([]byte(cached), &snapshot); err != nil ||
		snapshot.WorkspaceKey != workspace.KeyFromContext(ctx) || snapshot.Key != key || !snapshot.EvalCacheEnabled ||
		(snapshot.AuthProfileKey != "" && snapshot.AuthProfileID == "") {
		_ = r.cache.Del(ctx, cacheKey)
		return nil, nil
	}
	feat := snapshot.Feature
	feat.AuthProfileID = snapshot.AuthProfileID
	// DEL can fail during an outage, or race a read that fills the old snapshot.
	current, err := r.base.SnapshotCurrent(ctx, &feat)
	if err != nil || !current {
		return nil, err
	}
	return &feat, nil
}

// Update implements feature.Repository.
func (r *CachedFeatureRepo) Update(ctx context.Context, feat *feature.Feature) error {
	if err := r.base.Update(ctx, feat); err != nil {
		return err
	}
	r.invalidate(ctx, feat.Key)
	return nil
}

// Delete implements feature.Repository.
func (r *CachedFeatureRepo) Delete(ctx context.Context, key string) error {
	if err := r.base.Delete(ctx, key); err != nil {
		return err
	}
	r.invalidate(ctx, key)
	return nil
}

// List implements feature.Repository.
func (r *CachedFeatureRepo) List(ctx context.Context, params feature.ListParams) (*feature.ListResult, error) {
	return r.base.List(ctx, params)
}

// ListEnabled implements feature.Repository.
func (r *CachedFeatureRepo) ListEnabled(ctx context.Context) ([]feature.Feature, error) {
	return r.base.ListEnabled(ctx)
}

// Toggle implements feature.Repository.
func (r *CachedFeatureRepo) Toggle(ctx context.Context, key string, enabled bool, updatedBy string) error {
	if err := r.base.Toggle(ctx, key, enabled, updatedBy); err != nil {
		return err
	}
	r.invalidate(ctx, key)
	return nil
}

// AddRule implements feature.Repository.
func (r *CachedFeatureRepo) AddRule(ctx context.Context, featureKey string, rule *feature.Rule) error {
	if err := r.base.AddRule(ctx, featureKey, rule); err != nil {
		return err
	}
	r.invalidate(ctx, featureKey)
	return nil
}

// UpdateRule implements feature.Repository.
func (r *CachedFeatureRepo) UpdateRule(ctx context.Context, featureKey string, rule *feature.Rule) error {
	if err := r.base.UpdateRule(ctx, featureKey, rule); err != nil {
		return err
	}
	r.invalidate(ctx, featureKey)
	return nil
}

// DeleteRule implements feature.Repository.
func (r *CachedFeatureRepo) DeleteRule(ctx context.Context, featureKey string, ruleID string, expectedUpdatedAt *time.Time) error {
	if err := r.base.DeleteRule(ctx, featureKey, ruleID, expectedUpdatedAt); err != nil {
		return err
	}
	r.invalidate(ctx, featureKey)
	return nil
}

// ReorderRules implements feature.Repository.
func (r *CachedFeatureRepo) ReorderRules(ctx context.Context, featureKey string, ruleIDs []string, expectedUpdatedAt *time.Time) error {
	if err := r.base.ReorderRules(ctx, featureKey, ruleIDs, expectedUpdatedAt); err != nil {
		return err
	}
	r.invalidate(ctx, featureKey)
	return nil
}

func (r *CachedFeatureRepo) invalidate(ctx context.Context, key string) {
	if r.cache == nil {
		return
	}
	// A deleted feature also deletes its experiments. The same key may be reused.
	ws := workspace.KeyFromContext(ctx)
	_ = r.cache.Del(ctx, FeatureWorkspaceKey(ws, key), experimentKey(ws, key))
}

func (r *CachedFeatureRepo) recordLookup(
	ctx context.Context,
	feat feature.Feature,
	status observability.CacheStatus,
	duration time.Duration,
	outcome string,
) {
	trace, ok := observability.TraceRecorderFromContext(ctx)
	if !ok || trace == nil {
		return
	}
	trace.RecordComponent(observability.ComponentTrace{
		Name:         "feature_lookup",
		CacheBackend: observability.CacheBackendRedis,
		CacheEnabled: feat.EvalCacheEnabled,
		CacheStatus:  status,
		TTLSeconds:   feat.EvalCacheTTLSeconds,
		DurationMs:   duration.Milliseconds(),
		Outcome:      outcome,
	})
}

var _ feature.Repository = (*CachedFeatureRepo)(nil)
