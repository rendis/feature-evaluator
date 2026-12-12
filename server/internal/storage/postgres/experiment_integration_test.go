package postgres

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/rendis/feature-evaluator/internal/domain/evaluation"
	"github.com/rendis/feature-evaluator/internal/domain/experiment"
	"github.com/rendis/feature-evaluator/internal/domain/feature"
	"github.com/rendis/feature-evaluator/internal/domain/workspace"
	"github.com/rendis/feature-evaluator/internal/engine"
	"github.com/rendis/feature-evaluator/internal/handler"
	"github.com/rendis/feature-evaluator/internal/storage/redis"
	"github.com/stretchr/testify/require"
)

func TestExperimentResultsCountConvertedUsers(t *testing.T) {
	client, ctx := newIntegrationClient(t)
	repos := newCacheConfigRepos(client)
	svc := repos.experimentSvc
	key := createCacheConfigFeature(ctx, t, client)
	id := createCacheConfigExperiment(ctx, t, svc, key)
	exp, err := svc.GetByID(ctx, id)
	require.NoError(t, err)
	exp.Metrics = []experiment.Metric{{Key: "order", Name: "Order"}, {Key: "visit", Name: "Visit"}}
	require.NoError(t, svc.Update(ctx, exp))
	require.NoError(t, svc.Start(ctx, id))

	other := workspace.WithKey(ctx, "other")
	require.NoError(t, workspace.NewService(NewWorkspaceRepo(client)).Create(ctx, &workspace.Workspace{Key: "other", Name: "Other"}))
	createCacheConfigFeature(other, t, client)
	running, err := svc.FindRunningByFeatureKey(other, key)
	require.NoError(t, err)
	require.Nil(t, running)
	require.Error(t, svc.Pause(other, id))

	for _, user := range []string{"a", "b"} {
		require.NoError(t, svc.RecordExposure(ctx, &experiment.Exposure{
			ExperimentID: id, FeatureKey: key, VariantKey: "control", UserID: user,
		}))
	}
	for range 4 {
		require.NoError(t, svc.RecordConversion(ctx, &experiment.Conversion{ExperimentID: id, UserID: "a", MetricKey: "order"}))
	}
	require.NoError(t, svc.RecordConversion(ctx, &experiment.Conversion{ExperimentID: id, UserID: "b", MetricKey: "visit"}))

	router := gin.New()
	router.GET("/experiments/:id/results", handler.NewExperimentHandler(svc, nil).GetResults)
	response := httptest.NewRecorder()
	router.ServeHTTP(response, httptest.NewRequestWithContext(ctx, http.MethodGet, "/experiments/"+id+"/results", nil))
	require.Equal(t, http.StatusOK, response.Code)
	var results experiment.Results
	require.NoError(t, json.Unmarshal(response.Body.Bytes(), &results))
	require.Len(t, results.Variants, 2)
	require.EqualValues(t, 2, results.TotalExposures)
	require.EqualValues(t, 1, results.TotalConversions)
	require.Equal(t, 0.5, results.Variants[0].ConversionRate)
	require.False(t, results.IsSignificant, "treatment has no exposures")
}

func TestExperimentRejectsMistypedVariants(t *testing.T) {
	client, ctx := newIntegrationClient(t)
	repos := newCacheConfigRepos(client)
	svc := repos.experimentSvc
	key := createCacheConfigFeature(ctx, t, client)
	id := createCacheConfigExperiment(ctx, t, svc, key)
	exp, err := svc.GetByID(ctx, id)
	require.NoError(t, err)
	exp.Variants[1].Value = "false"
	require.ErrorContains(t, svc.Update(ctx, exp), "requires a boolean value")
	exp.ID = ""
	require.ErrorContains(t, svc.Create(ctx, exp), "requires a boolean value")

	// Simulate a legacy draft with string values for a boolean feature.
	exp.ID = id
	require.NoError(t, repos.experimentRepo.Update(ctx, exp))
	require.ErrorContains(t, svc.Start(ctx, id), "requires a boolean value")
}

func TestExperimentVariantTypesRoundTrip(t *testing.T) {
	client, ctx := newIntegrationClient(t)
	repos := newCacheConfigRepos(client)
	for typ, value := range map[feature.ValueType]any{
		feature.ValueTypeBoolean: false,
		feature.ValueTypeNumber:  5.5,
		feature.ValueTypeString:  "false",
		feature.ValueTypeJSON:    map[string]any{"enabled": true},
	} {
		t.Run(string(typ), func(t *testing.T) {
			flag := &feature.Feature{
				Key: "flag_" + string(typ), Name: "Test", AccessPolicy: feature.AccessPolicyPublic,
				ValueType: typ, DefaultValue: value,
			}
			require.NoError(t, repos.featureSvc.Create(ctx, flag))
			exp := &experiment.Experiment{
				FeatureKey: flag.Key, Name: "Test",
				Variants: []experiment.Variant{
					{Key: "control", Value: value, Weight: 50},
					{Key: "treatment", Value: value, Weight: 50},
				},
			}
			require.NoError(t, repos.experimentSvc.Create(ctx, exp))
			require.NoError(t, repos.experimentSvc.Start(ctx, exp.ID))
			running, err := repos.experimentSvc.FindRunningByFeatureKey(ctx, flag.Key)
			require.NoError(t, err)
			require.NotNil(t, running)
			require.Equal(t, exp.Variants, running.Variants)
		})
	}
}

func TestExperimentEvaluationRejectsStaleRunningCache(t *testing.T) {
	client, ctx := newIntegrationClient(t)
	ws := &workspace.Workspace{Key: "experiment_cache_" + uuid.NewString(), Name: "Experiment cache test"}
	require.NoError(t, workspace.NewService(NewWorkspaceRepo(client)).Create(ctx, ws))
	ctx = workspace.WithKey(ctx, ws.Key)
	cache := newExperimentTestCache(ctx, t)
	repos := newCacheConfigRepos(client)
	svc := experiment.NewService(repos.experimentRepo, NewExposureRepo(client), NewConversionRepo(client), repos.featureSvc, cache)
	eng, err := engine.New()
	require.NoError(t, err)
	evaluator := evaluation.NewService(repos.featureRepo, nil, nil, eng)
	evaluator.SetExperimentService(svc)

	for _, transition := range []struct {
		name  string
		apply func(context.Context, string) error
	}{
		{name: "pause", apply: svc.Pause},
		{name: "complete", apply: svc.Complete},
	} {
		t.Run(transition.name, func(t *testing.T) {
			key := "flag_" + transition.name
			t.Cleanup(func() { cache.Invalidate(ctx, ws.Key, key) })
			require.NoError(t, repos.featureSvc.Create(ctx, &feature.Feature{
				Key: key, Name: key, Enabled: true, AccessPolicy: feature.AccessPolicyPublic,
				ValueType: feature.ValueTypeBoolean, DefaultValue: false,
			}))
			id := createCacheConfigExperiment(ctx, t, svc, key)
			require.NoError(t, svc.Start(ctx, id))
			running, err := svc.FindRunningByFeatureKey(ctx, key)
			require.NoError(t, err)
			require.NotNil(t, running)
			warm, found := cache.GetRunning(ctx, ws.Key, key)
			require.True(t, found)
			require.Equal(t, running, warm)
			current, err := repos.experimentRepo.RunningSnapshotCurrent(ctx, warm)
			require.NoError(t, err)
			require.True(t, current)
			require.NoError(t, transition.apply(ctx, id))

			// An evaluation that read the database before the transition can
			// write its old snapshot to Redis after the lifecycle invalidation.
			cache.SetRunning(ctx, ws.Key, key, running, time.Minute)
			stale, found := cache.GetRunning(ctx, ws.Key, key)
			require.True(t, found)
			require.Equal(t, experiment.StatusRunning, stale.Status)

			input := evaluation.EvalContext{Context: map[string]any{"user": map[string]any{"id": "visitor"}}}
			all, err := evaluator.EvaluateAll(ctx, evaluation.AllRequest{}, input)
			require.NoError(t, err)
			require.NotEmpty(t, all.Features)
			for _, flag := range all.Features {
				require.Equal(t, evaluation.ReasonDefaultValue, flag.Reason)
			}
			// The bulk lookup does not consume or repair the stale individual cache.
			_, found = cache.GetRunning(ctx, ws.Key, key)
			require.True(t, found)
			result := evaluator.Evaluate(ctx, evaluation.Request{FeatureKey: key}, input)
			require.Nil(t, result.Error)
			require.Equal(t, evaluation.ReasonDefaultValue, result.Reason)
			require.Nil(t, result.Experiment)
		})
	}
}

func TestExperimentLegacyRunningDuplicates(t *testing.T) {
	client, ctx := newIntegrationClient(t)
	ws := &workspace.Workspace{Key: "experiment_duplicate_" + uuid.NewString(), Name: "Duplicate starts"}
	require.NoError(t, workspace.NewService(NewWorkspaceRepo(client)).Create(ctx, ws))
	ctx = workspace.WithKey(ctx, ws.Key)
	repos := newCacheConfigRepos(client)
	cache := newExperimentTestCache(ctx, t)
	svc := experiment.NewService(repos.experimentRepo, NewExposureRepo(client), nil, repos.featureSvc, cache)
	eng, err := engine.New()
	require.NoError(t, err)
	evaluator := evaluation.NewService(repos.featureRepo, nil, nil, eng)
	evaluator.SetExperimentService(svc)
	const key = "duplicate_starts"
	t.Cleanup(func() { cache.Invalidate(ctx, ws.Key, key) })
	require.NoError(t, repos.featureSvc.Create(ctx, &feature.Feature{
		Key: key, Name: key, Enabled: true, AccessPolicy: feature.AccessPolicyPublic,
		ValueType: feature.ValueTypeBoolean, DefaultValue: false,
	}))
	// Insert the historical inconsistency directly, including a tie on started_at.
	seed := func(id string, started time.Time, value bool) *experiment.Experiment {
		t.Helper()
		exp := &experiment.Experiment{
			ID: id, FeatureKey: key, Name: key, Status: experiment.StatusRunning,
			LookupCacheEnabled: true, LookupCacheTTLSeconds: 60,
			StartedAt: &started, CreatedAt: started, UpdatedAt: started,
			Variants: []experiment.Variant{{Key: "a", Weight: 50, Value: value}, {Key: "b", Weight: 50, Value: value}},
		}
		require.NoError(t, repos.experimentRepo.Create(ctx, exp))
		return exp
	}
	now := time.Now().UTC()
	seed("00000000-0000-0000-0000-000000000003", now.Add(-time.Hour), false)
	selected := seed("00000000-0000-0000-0000-000000000002", now, true)
	other := seed("00000000-0000-0000-0000-000000000001", now, false)
	cache.SetRunning(ctx, ws.Key, key, other, time.Minute)
	warm, found := cache.GetRunning(ctx, ws.Key, key)
	require.True(t, found)
	require.Equal(t, other.ID, warm.ID)

	req := evaluation.Request{FeatureKey: key, Context: map[string]any{"user": map[string]any{"id": "visitor"}}}
	input := evaluation.EvalContext{Context: req.Context}
	single := evaluator.Evaluate(ctx, req, input)
	bulk := evaluator.BulkEvaluate(ctx, evaluation.BulkRequest{Features: []evaluation.Request{req}}, input)
	require.Len(t, bulk.Results, 1)
	for _, result := range []evaluation.Result{single, bulk.Results[0]} {
		require.Equal(t, evaluation.ReasonExperiment, result.Reason)
		require.Equal(t, selected.ID, result.Experiment.ExperimentID)
		require.Equal(t, true, result.Value)
	}
	warm, found = cache.GetRunning(ctx, ws.Key, key)
	require.True(t, found)
	require.Equal(t, selected.ID, warm.ID)
}

func newExperimentTestCache(ctx context.Context, t *testing.T) *redis.ExperimentCache {
	t.Helper()
	addr := os.Getenv("REDIS_TEST_ADDR")
	if addr == "" {
		t.Skip("set REDIS_TEST_ADDR to run the Redis integration test")
	}
	redisClient, err := redis.NewClient(ctx, addr, "")
	require.NoError(t, err)
	t.Cleanup(func() { require.NoError(t, redisClient.Close()) })
	require.NoError(t, redisClient.Ping(ctx))
	return redis.NewExperimentCache(redisClient)
}
