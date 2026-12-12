package postgres

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/rendis/feature-evaluator/internal/domain/evaluation"
	"github.com/rendis/feature-evaluator/internal/domain/feature"
	"github.com/rendis/feature-evaluator/internal/domain/workspace"
	"github.com/rendis/feature-evaluator/internal/engine"
	"github.com/rendis/feature-evaluator/internal/storage/redis"
	"github.com/rendis/feature-evaluator/pkg/apierror"
	"github.com/stretchr/testify/require"
)

func TestFeatureCacheAfterWrite(t *testing.T) {
	addr := os.Getenv("REDIS_TEST_ADDR")
	if addr == "" {
		t.Skip("set REDIS_TEST_ADDR to run the Redis integration test")
	}
	client, ctx := newIntegrationClient(t)
	ws := &workspace.Workspace{Key: "cache_test_" + uuid.NewString(), Name: "Cache test"}
	require.NoError(t, workspace.NewService(NewWorkspaceRepo(client)).Create(ctx, ws))
	ctx = workspace.WithKey(ctx, ws.Key)
	cache, err := redis.NewClient(ctx, addr, "")
	require.NoError(t, err)
	defer cache.Close()
	require.NoError(t, cache.Ping(ctx))
	base := NewFeatureRepo(client)
	repo := redis.NewCachedFeatureRepo(base, cache)
	svc := feature.NewService(repo)
	eng, err := engine.New()
	require.NoError(t, err)
	eval := evaluation.NewService(repo, nil, nil, eng)

	// A writer disconnected from Redis can still commit to PostgreSQL.
	disconnected, err := redis.NewClient(ctx, addr, "")
	require.NoError(t, err)
	require.NoError(t, disconnected.Close())
	writer := feature.NewService(redis.NewCachedFeatureRepo(base, disconnected))
	for _, key := range []string{"redis_outage", "before_commit", "rule_edit"} {
		t.Run(key, func(t *testing.T) {
			t.Cleanup(func() {
				require.NoError(t, cache.Underlying().Del(ctx, redis.FeatureWorkspaceKey(ws.Key, key)).Err())
			})
			require.NoError(t, svc.Create(ctx, &feature.Feature{
				Key: key, Name: key, Enabled: true, AccessPolicy: feature.AccessPolicyPublic,
				ValueType: feature.ValueTypeBoolean, DefaultValue: false, EvalCacheEnabled: true,
			}))
			rule := &feature.Rule{Name: "on", Expression: "true", Value: true, Enabled: true}
			require.NoError(t, svc.AddRule(ctx, key, rule))
			read := func() evaluation.Result {
				return eval.Evaluate(ctx, evaluation.Request{FeatureKey: key}, evaluation.EvalContext{})
			}
			require.Equal(t, true, read().Value)
			raw, err := cache.Get(ctx, redis.FeatureWorkspaceKey(ws.Key, key))
			require.NoError(t, err)
			var snapshot feature.Feature
			require.NoError(t, json.Unmarshal([]byte(raw), &snapshot))
			current, err := base.SnapshotCurrent(ctx, &snapshot)
			require.NoError(t, err)
			require.True(t, current)
			require.True(t, rule.UpdatedAt.Equal(snapshot.Rules[0].UpdatedAt))

			switch key {
			case "rule_edit":
				rule.Value = false
				require.NoError(t, writer.UpdateRule(ctx, key, rule))
				got := read()
				require.Equal(t, evaluation.ReasonMatchedRule, got.Reason)
				require.Equal(t, false, got.Value)
				return
			case "redis_outage":
				require.NoError(t, writer.Toggle(ctx, key, false, "tester"))
			case "before_commit":
				// Refill on a separate connection after invalidation but before the outer transaction commits.
				require.NoError(t, client.WithinTx(ctx, func(txCtx context.Context) error {
					if err := svc.Toggle(txCtx, key, false, "tester"); err != nil {
						return err
					}
					if got := read(); got.Value != true {
						return fmt.Errorf("unexpected uncommitted state: %v", got)
					}
					return nil
				}))
			}
			saved, err := base.GetByKey(ctx, key)
			require.NoError(t, err)
			require.False(t, saved.Enabled)
			got := read()
			require.Equal(t, evaluation.ReasonFeatureDisabled, got.Reason, "value=%v", got.Value)
			require.Equal(t, false, got.Value)
		})
	}
}

func TestFeatureStaleUpdateCannotUndoToggle(t *testing.T) {
	client, ctx := newIntegrationClient(t)
	svc := feature.NewService(NewFeatureRepo(client))
	key := createCacheConfigFeature(ctx, t, client)
	old, err := svc.GetByKey(ctx, key)
	require.NoError(t, err)
	require.NoError(t, svc.Toggle(ctx, key, false, "other"))
	old.Name = "Renamed"
	err = svc.Update(ctx, old)
	saved, readErr := svc.GetByKey(ctx, key)
	require.NoError(t, readErr)
	require.False(t, saved.Enabled, "stale save error=%v", err)
	requireConflict(t, err)
}

func TestFeatureReorderCannotDeleteAddedRule(t *testing.T) {
	client, ctx := newIntegrationClient(t)
	svc := feature.NewService(NewFeatureRepo(client))
	key := createCacheConfigFeature(ctx, t, client)
	before, err := svc.GetByKey(ctx, key)
	require.NoError(t, err)
	require.Len(t, before.Rules, 1)
	require.NoError(t, svc.AddRule(ctx, key, &feature.Rule{Name: "new", Priority: 2, Expression: "true", Value: false}))
	err = svc.ReorderRules(ctx, key, []string{before.Rules[0].ID}, nil)
	saved, readErr := svc.GetByKey(ctx, key)
	require.NoError(t, readErr)
	require.Len(t, saved.Rules, 2, "stale reorder error=%v", err)
	requireConflict(t, err)
	first, added := saved.Rules[0], saved.Rules[1]
	require.Error(t, svc.ReorderRules(ctx, key, []string{first.ID, first.ID}, nil))
	require.NoError(t, svc.ReorderRules(ctx, key, []string{added.ID, first.ID}, nil))
	reordered, err := svc.GetByKey(ctx, key)
	require.NoError(t, err)
	require.Len(t, reordered.Rules, 2)
	require.Equal(t, added.ID, reordered.Rules[0].ID)
	require.Equal(t, 1, reordered.Rules[0].Priority)
	require.Equal(t, first.ID, reordered.Rules[1].ID)
	require.Equal(t, 2, reordered.Rules[1].Priority)
	require.Equal(t, first.ExternalAPIBindings, reordered.Rules[1].ExternalAPIBindings)
	requireConflict(t, svc.UpdateRule(ctx, key, &first))
}

func requireConflict(t *testing.T, err error) {
	t.Helper()
	var apiErr *apierror.APIError
	require.ErrorAs(t, err, &apiErr)
	require.Equal(t, 409, apiErr.HTTPStatus)
}

func TestFeatureStaleRuleUpdate(t *testing.T) {
	client, ctx := newIntegrationClient(t)
	svc := feature.NewService(NewFeatureRepo(client))
	key := createCacheConfigFeature(ctx, t, client)
	loaded, err := svc.GetByKey(ctx, key)
	require.NoError(t, err)
	first, second := loaded.Rules[0], loaded.Rules[0]
	first.Name = "first edit"
	require.NoError(t, svc.UpdateRule(ctx, key, &first))
	second.Name = "stale edit"
	err = svc.UpdateRule(ctx, key, &second)
	saved, readErr := svc.GetByKey(ctx, key)
	require.NoError(t, readErr)
	require.Equal(t, first.Name, saved.Rules[0].Name, "stale update error=%v", err)
	requireConflict(t, err)
	require.True(t, first.UpdatedAt.Equal(saved.Rules[0].UpdatedAt))
}

func TestFeatureVersionsInsideTransaction(t *testing.T) {
	client, ctx := newIntegrationClient(t)
	svc := feature.NewService(NewFeatureRepo(client))
	created := &feature.Feature{
		Key: "version_test", Name: "Version test", Enabled: true, AccessPolicy: feature.AccessPolicyPublic,
		ValueType: feature.ValueTypeBoolean, DefaultValue: false,
	}
	require.NoError(t, svc.Create(ctx, created))
	key := created.Key
	persisted, err := svc.GetByKey(ctx, key)
	require.NoError(t, err)
	require.True(t, created.UpdatedAt.Equal(persisted.UpdatedAt))
	require.NoError(t, client.WithinTx(ctx, func(txCtx context.Context) error {
		var previous time.Time
		for _, enabled := range []bool{false, true} {
			if err := svc.Toggle(txCtx, key, enabled, "tester"); err != nil {
				return err
			}
			got, err := svc.GetByKey(txCtx, key)
			if err != nil {
				return err
			}
			if !got.UpdatedAt.After(previous) {
				return fmt.Errorf("version did not advance from %s", previous)
			}
			previous = got.UpdatedAt
		}
		return nil
	}))
	f, err := svc.GetByKey(ctx, key)
	require.NoError(t, err)
	for _, name := range []string{"first", "second"} {
		f.Name = name
		require.NoError(t, svc.Update(ctx, f))
		fresh, err := svc.GetByKey(ctx, key)
		require.NoError(t, err)
		require.True(t, f.UpdatedAt.Equal(fresh.UpdatedAt))
		require.Equal(t, name, fresh.Name)
	}
}
