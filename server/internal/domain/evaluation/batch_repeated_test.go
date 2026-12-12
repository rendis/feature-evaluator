package evaluation

import (
	"context"
	"errors"
	"sync/atomic"
	"testing"
	"time"

	"github.com/rendis/feature-evaluator/internal/domain/feature"
	"github.com/rendis/feature-evaluator/internal/domain/observability"
	"github.com/rendis/feature-evaluator/internal/engine"
	"github.com/stretchr/testify/require"
)

type countedCatalog struct {
	profileCatalog
	reads atomic.Int32
}

func (r *countedCatalog) GetByKey(ctx context.Context, key string) (*feature.Feature, error) {
	r.reads.Add(1)
	if key == "broken" {
		return nil, errors.New("read failed")
	}
	return r.profileCatalog.GetByKey(ctx, key)
}

type batchObserver struct {
	observability.NoopTraceRecorder
	starts atomic.Int32
	shared atomic.Int32
}

func (o *batchObserver) Start(observability.EvaluationMeta) observability.TraceRecorder {
	o.starts.Add(1)
	return o
}

func (o *batchObserver) RecordComponent(c observability.ComponentTrace) {
	if c.Name == "batch_feature_lookup" && c.Outcome == "shared" && c.CacheStatus == observability.CacheStatusNotApplicable {
		o.shared.Add(1)
	}
}

func TestBulkRepeatedFeatureSnapshot(t *testing.T) {
	eng, err := engine.New()
	require.NoError(t, err)
	repo := &countedCatalog{}
	repo.flags = []feature.Feature{{
		Key: "chat", Enabled: true, AccessPolicy: feature.AccessPolicyPublic, Environments: []string{"prod"},
		ValueType: feature.ValueTypeBoolean, DefaultValue: false,
		Rules: []feature.Rule{{Enabled: true, Expression: `user.id == "alice"`, Value: true}},
	}}
	svc := NewService(repo, nil, nil, eng)
	observer := &batchObserver{}
	svc.SetObserver(observer)
	var req BulkRequest
	for range 40 {
		for _, item := range []struct{ id, env string }{{"alice", "prod"}, {"bob", "prod"}, {"alice", "dev"}} {
			req.Features = append(req.Features, Request{FeatureKey: "chat", Environment: item.env,
				Context: map[string]any{"user": map[string]any{"id": item.id}}})
		}
	}
	results := svc.BulkEvaluate(t.Context(), req, EvalContext{}).Results
	require.Len(t, results, len(req.Features))
	for i, result := range results {
		require.Nil(t, result.Error)
		require.Equal(t, req.Features[i].Environment, result.Environment)
		require.Equal(t, i%3 == 0, result.Value)
		require.Equal(t, []Reason{ReasonMatchedRule, ReasonDefaultValue, ReasonEnvironmentMismatch}[i%3], result.Reason)
	}
	require.EqualValues(t, 1, repo.reads.Load())
	require.EqualValues(t, len(results), observer.starts.Load())
	require.EqualValues(t, len(results)-1, observer.shared.Load())

	repo.flags[0].Enabled = false
	for _, result := range svc.BulkEvaluate(t.Context(), req, EvalContext{}).Results {
		require.Equal(t, ReasonFeatureDisabled, result.Reason)
		require.Equal(t, false, result.Value)
	}
	require.EqualValues(t, 2, repo.reads.Load())
}

func TestBulkRepeatedFeatureErrors(t *testing.T) {
	repo := &countedCatalog{}
	svc := NewService(repo, nil, nil, nil)
	req := BulkRequest{Features: []Request{{FeatureKey: "broken"}, {FeatureKey: "missing"}, {FeatureKey: "broken"}, {FeatureKey: "missing"}}}
	results := svc.BulkEvaluate(t.Context(), req, EvalContext{}).Results
	require.Len(t, results, len(req.Features))
	for i, result := range results {
		require.Equal(t, req.Features[i].FeatureKey, result.FeatureKey)
		require.NotNil(t, result.Error)
		require.Equal(t, []string{"FEATURE_LOOKUP_FAILED", "FEATURE_NOT_FOUND"}[i%2], result.Error.Code)
	}
	require.EqualValues(t, 2, repo.reads.Load())
}

func TestBulkRepeatedResultsAreIndependent(t *testing.T) {
	until := time.Now().Add(time.Hour)
	repo := &countedCatalog{}
	repo.flags = []feature.Feature{{
		Key: "limits", Enabled: true, AccessPolicy: feature.AccessPolicyPublic,
		ValueType: feature.ValueTypeJSON, TrialUntil: &until,
		TrialValue: map[string]any{"limits": []any{5.0}}, Metadata: map[string]any{"source": "trial"},
	}}
	req := BulkRequest{Features: []Request{{FeatureKey: "limits"}, {FeatureKey: "limits"}}}
	results := NewService(repo, nil, nil, nil).BulkEvaluate(t.Context(), req, EvalContext{}).Results
	require.Len(t, results, 2)
	require.Equal(t, ReasonTrialActive, results[0].Reason)
	require.Equal(t, ReasonTrialActive, results[1].Reason)
	results[0].Value.(map[string]any)["limits"].([]any)[0] = 10.0
	results[0].Metadata["source"] = "changed"
	require.Equal(t, map[string]any{"limits": []any{5.0}}, results[1].Value)
	require.Equal(t, "trial", results[1].Metadata["source"])
	require.NotSame(t, results[0].TrialEndsAt, results[1].TrialEndsAt)
}
