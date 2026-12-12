package postgres

import (
	"encoding/json"
	"net/http"
	"testing"

	"github.com/rendis/feature-evaluator/internal/domain/evaluation"
	"github.com/rendis/feature-evaluator/internal/domain/feature"
	"github.com/rendis/feature-evaluator/internal/domain/pack"
	"github.com/rendis/feature-evaluator/internal/handler"
	"github.com/stretchr/testify/require"
)

func TestBulkRepeatedFlagAcrossTenants(t *testing.T) {
	f := newPlanFixture(t)
	ctx := f.seed(t)
	f.activate(ctx, t, "A", "ampliado", nil)
	const path = "/features/eval/bulk"
	f.router.POST(path, handler.NewEvalHandler(f.eval).BulkEvaluate)
	var req evaluation.BulkRequest
	for range 50 {
		for _, tenant := range []string{"A", "B"} {
			req.Features = append(req.Features, evaluation.Request{
				FeatureKey: "chat", Context: map[string]any{"tenant": map[string]any{"id": tenant}},
			})
		}
	}
	// Warm the snapshot so the number of actual reads is observable in Redis.
	_, err := f.features.GetByKey(ctx, "chat")
	require.NoError(t, err)
	for _, active := range []bool{true, false} {
		if !active {
			_, err = f.packs.Deactivate(ctx, "ampliado", pack.TargetTenant, "A", nil)
			require.NoError(t, err)
		}
		before := f.hits.Load()
		resp := f.post(ctx, t, path, req, "")
		require.Equal(t, http.StatusOK, resp.Code)
		var result evaluation.BulkResult
		require.NoError(t, json.Unmarshal(resp.Body.Bytes(), &result))
		require.Len(t, result.Results, len(req.Features))
		for i, item := range result.Results {
			require.Nil(t, item.Error)
			require.Equal(t, active && i%2 == 0, item.Value)
		}
		if f.cache != nil {
			require.EqualValues(t, 1, f.hits.Load()-before)
		}
	}
}

func TestBulkRepeatedJSONByTenant(t *testing.T) {
	f := newPlanFixture(t)
	ctx := f.seed(t)
	const path = "/features/eval/bulk"
	f.router.POST(path, handler.NewEvalHandler(f.eval).BulkEvaluate)
	limits := func(sites float64) map[string]any {
		return map[string]any{"plan": []any{map[string]any{"sites": sites}}}
	}
	require.NoError(t, f.features.Create(ctx, &feature.Feature{
		Key: "limits", Name: "Limits", Enabled: true, AccessPolicy: feature.AccessPolicyPublic,
		ValueType: feature.ValueTypeJSON, DefaultValue: limits(5), Metadata: map[string]any{"source": "default"},
	}))
	f.addRule(ctx, t, "limits", "expanded", 1, `tenant.id == "A"`, limits(10))
	var req evaluation.BulkRequest
	for _, tenant := range []string{"A", "B", "A"} {
		req.Features = append(req.Features, evaluation.Request{FeatureKey: "limits", Context: map[string]any{"tenant": map[string]any{"id": tenant}}})
	}
	resp := f.post(ctx, t, path, req, "")
	require.Equal(t, http.StatusOK, resp.Code)
	var got evaluation.BulkResult
	require.NoError(t, json.Unmarshal(resp.Body.Bytes(), &got))
	require.Len(t, got.Results, 3)
	for i, sites := range []float64{10, 5, 10} {
		require.Nil(t, got.Results[i].Error)
		require.Equal(t, limits(sites), got.Results[i].Value)
		require.Equal(t, "default", got.Results[i].Metadata["source"])
	}
}
