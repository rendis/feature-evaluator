package postgres

import (
	"context"
	"sync/atomic"
	"testing"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/rendis/feature-evaluator/internal/domain/evaluation"
	"github.com/rendis/feature-evaluator/internal/domain/experiment"
	"github.com/rendis/feature-evaluator/internal/domain/feature"
	"github.com/rendis/feature-evaluator/internal/domain/workspace"
	"github.com/rendis/feature-evaluator/internal/engine"
	"github.com/stretchr/testify/require"
)

// Only the experiment repository uses the traced pool, separate from features and exposures.
type experimentReads struct{ count atomic.Int32 }

func (*experimentReads) TraceQueryStart(ctx context.Context, _ *pgx.Conn, _ pgx.TraceQueryStartData) context.Context {
	return ctx
}

func (tr *experimentReads) TraceQueryEnd(_ context.Context, _ *pgx.Conn, data pgx.TraceQueryEndData) {
	if data.CommandTag.Select() {
		tr.count.Add(1)
	}
}

func tracedExperimentEvaluator(ctx context.Context, t *testing.T, client *Client) (*evaluation.Service, *experimentReads) {
	t.Helper()
	trace := &experimentReads{}
	cfg := client.pool.Config()
	cfg.ConnConfig.Tracer = trace
	pool, err := pgxpool.NewWithConfig(ctx, cfg)
	require.NoError(t, err)
	t.Cleanup(pool.Close)
	eng, err := engine.New()
	require.NoError(t, err)
	svc := evaluation.NewService(NewFeatureRepo(client), nil, nil, eng)
	svc.SetExperimentService(experiment.NewService(NewExperimentRepo(&Client{pool: pool}), NewExposureRepo(client), nil, nil, nil))
	return svc, trace
}

func TestExperimentBatchRead(t *testing.T) {
	client, ctx := newIntegrationClient(t)
	_, err := client.pool.Exec(ctx, `
	INSERT INTO features(id,workspace_key,key,name,enabled,value_type,default_value,access_policy,created_at,updated_at)
	SELECT gen_random_uuid(),'default','flag_'||idx,'flag',true,'boolean','false','public',now(),now() FROM generate_series(1,100) idx`)
	require.NoError(t, err)
	svc, trace := tracedExperimentEvaluator(ctx, t, client)
	input := evaluation.EvalContext{Context: map[string]any{"user": map[string]any{"id": "tester"}}}
	_, err = svc.EvaluateAll(ctx, evaluation.AllRequest{}, evaluation.EvalContext{})
	require.NoError(t, err)
	require.Zero(t, trace.count.Load(), "anonymous evaluations do not assign variants")
	result, err := svc.EvaluateAll(ctx, evaluation.AllRequest{}, input)
	require.NoError(t, err)
	require.Len(t, result.Features, 100)
	require.EqualValues(t, 1, trace.count.Load())

	trace.count.Store(0)
	bulk := svc.BulkEvaluate(ctx, evaluation.BulkRequest{Features: []evaluation.Request{
		{FeatureKey: "flag_1", Context: input.Context},
		{FeatureKey: "flag_2", Context: input.Context},
		{FeatureKey: "flag_1", Context: input.Context},
	}}, evaluation.EvalContext{})
	require.Len(t, bulk.Results, 3)
	for _, got := range bulk.Results {
		require.Equal(t, evaluation.ReasonDefaultValue, got.Reason)
	}
	require.EqualValues(t, 1, trace.count.Load())
}

func TestExperimentBatchAssignments(t *testing.T) {
	client, ctx := newIntegrationClient(t)
	repos := newCacheConfigRepos(client)
	other := workspace.WithKey(ctx, "other")
	require.NoError(t, workspace.NewService(NewWorkspaceRepo(client)).Create(ctx, &workspace.Workspace{Key: "other", Name: "Other"}))
	seed := func(scope context.Context, key string) string {
		t.Helper()
		require.NoError(t, repos.featureSvc.Create(scope, &feature.Feature{
			Key: key, Name: key, Enabled: true, AccessPolicy: feature.AccessPolicyPublic,
			ValueType: feature.ValueTypeBoolean, DefaultValue: false,
		}))
		exp := &experiment.Experiment{
			FeatureKey: key, Name: "Experiment", Metrics: []experiment.Metric{{Key: "order", Name: "Order"}},
			Variants: []experiment.Variant{{Key: "control", Value: false, Weight: 50}, {Key: "treatment", Value: true, Weight: 50}},
		}
		require.NoError(t, repos.experimentSvc.Create(scope, exp))
		require.NoError(t, repos.experimentSvc.Start(scope, exp.ID))
		return exp.ID
	}
	id := seed(ctx, "chat")
	otherID := seed(other, "chat")
	pausedID := seed(ctx, "calls")
	require.NoError(t, repos.experimentSvc.Pause(ctx, pausedID))
	missing, err := repos.experimentSvc.FindRunningByFeatureKeys(ctx, []string{"calls", "unknown"})
	require.NoError(t, err)
	require.Empty(t, missing)
	active, err := repos.experimentSvc.FindRunningByFeatureKey(ctx, "chat")
	require.NoError(t, err)
	require.NotNil(t, active)
	svc, trace := tracedExperimentEvaluator(ctx, t, client)
	request := func(user string) evaluation.Request {
		return evaluation.Request{FeatureKey: "chat", Context: map[string]any{"user": map[string]any{"id": user}}}
	}
	bulk := svc.BulkEvaluate(ctx, evaluation.BulkRequest{Features: []evaluation.Request{request("alice"), request("bob")}}, evaluation.EvalContext{})
	require.EqualValues(t, 1, trace.count.Load())
	for i, user := range []string{"alice", "bob"} {
		assertExperimentExposure(ctx, t, repos.experimentSvc, bulk.Results[i], id, user, active.Variants)
	}
	all, err := svc.EvaluateAll(ctx, evaluation.AllRequest{}, evaluation.EvalContext{Context: request("carol").Context})
	require.NoError(t, err)
	require.EqualValues(t, 2, trace.count.Load())
	require.Len(t, all.Features, 2)
	require.Equal(t, evaluation.ReasonDefaultValue, all.Features[0].Reason)
	assertExperimentExposure(ctx, t, repos.experimentSvc, all.Features[1], id, "carol", active.Variants)
	all, err = svc.EvaluateAll(other, evaluation.AllRequest{}, evaluation.EvalContext{Context: request("alice").Context})
	require.NoError(t, err)
	require.Len(t, all.Features, 1)
	assertExperimentExposure(other, t, repos.experimentSvc, all.Features[0], otherID, "alice", active.Variants)
}

func assertExperimentExposure(ctx context.Context, t *testing.T, svc *experiment.Service, got evaluation.Result, id, user string, variants []experiment.Variant) {
	t.Helper()
	variant := experiment.AssignVariant(id, user, variants)
	require.Equal(t, evaluation.ReasonExperiment, got.Reason)
	require.Equal(t, &evaluation.ExperimentInfo{ExperimentID: id, VariantKey: variant}, got.Experiment)
	require.Equal(t, variant == "treatment", got.Value)
	conversion := &experiment.Conversion{ExperimentID: id, UserID: user, MetricKey: "order"}
	require.NoError(t, svc.RecordConversion(ctx, conversion))
	require.Equal(t, variant, conversion.VariantKey)
}

func TestExperimentRepeatedExposure(t *testing.T) {
	client, ctx := newIntegrationClient(t)
	repos := newCacheConfigRepos(client)
	key := createCacheConfigFeature(ctx, t, client)
	id := createCacheConfigExperiment(ctx, t, repos.experimentSvc, key)
	require.NoError(t, repos.experimentSvc.Start(ctx, id))
	input := evaluation.EvalContext{Context: map[string]any{"user": map[string]any{"id": "visitor"}}}
	svc, _ := tracedExperimentEvaluator(ctx, t, client)
	evaluate := func() evaluation.Result {
		t.Helper()
		result := svc.Evaluate(ctx, evaluation.Request{FeatureKey: key}, input)
		require.Equal(t, evaluation.ReasonExperiment, result.Reason)
		return result
	}
	revision := func() string {
		t.Helper()
		var version string
		require.NoError(t, client.pool.QueryRow(ctx, "SELECT xmin::text || ':' || xmax::text FROM experiment_exposures WHERE experiment_id=$1 AND user_id='visitor'", id).Scan(&version))
		return version
	}
	first := evaluate()
	version := revision()
	require.Equal(t, first.Experiment, evaluate().Experiment)
	require.Equal(t, version, revision())
	require.Error(t, repos.experimentSvc.RecordExposure(workspace.WithKey(ctx, "other"), &experiment.Exposure{ExperimentID: id, FeatureKey: key, UserID: "visitor", VariantKey: "wrong"}))
	next := &experiment.Exposure{ExperimentID: id, FeatureKey: key, UserID: "visitor", VariantKey: "control"}
	if first.Experiment.VariantKey == "control" {
		next.VariantKey = "treatment"
	}
	require.NoError(t, repos.experimentSvc.RecordExposure(ctx, next))
	exposure, err := NewExposureRepo(client).Find(ctx, id, "visitor")
	require.NoError(t, err)
	require.NotNil(t, exposure)
	require.Equal(t, next.VariantKey, exposure.VariantKey)
}
