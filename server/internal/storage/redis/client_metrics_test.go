package redis_test

import (
	"testing"
	"time"

	"github.com/google/uuid"
	evalmetrics "github.com/rendis/feature-evaluator/internal/domain/metrics"
	"github.com/rendis/feature-evaluator/internal/domain/observability"
	"github.com/rendis/feature-evaluator/internal/domain/workspace"
	"github.com/rendis/feature-evaluator/internal/storage/redis"
	"github.com/stretchr/testify/require"
)

func TestMetricsRecoverWithoutHealthOrCacheRequests(t *testing.T) {
	ws := "recovery_" + uuid.NewString()
	ctx := workspace.WithKey(t.Context(), ws)
	t.Run("collector", func(t *testing.T) {
		client, pings := redis.RecoverableTestClient(t)
		defer func() { require.NoError(t, client.DelPattern(ctx, "fe:m:ws:"+ws+":*")) }()
		c := evalmetrics.NewCollector(client)
		day := time.Now().UTC().Format(time.DateOnly)
		c.Record(evalmetrics.Event{WorkspaceKey: ws, FeatureKey: "check", Reason: "default_value"})
		require.Zero(t, pings(), "enqueue must not probe Redis")
		c.Stop()
		require.True(t, client.Available())
		require.EqualValues(t, 1, c.DailyCount(ctx, day))
		_, err := c.EvaluationTrend(ctx, []string{day})
		require.NoError(t, err)
		require.EqualValues(t, 1, pings())
	})

	t.Run("trace worker", func(t *testing.T) {
		client, pings := redis.RecoverableTestClient(t)
		defer func() { require.NoError(t, client.Del(ctx, "fe:obs:"+ws+":feature:check")) }()
		s := evalmetrics.NewObservabilityService(client, nil, nil)
		rec := s.Start(observability.EvaluationMeta{WorkspaceKey: ws, FeatureKey: "check"})
		rec.Finalize("default_value", "", time.Millisecond)
		require.NoError(t, s.Stop(ctx))
		require.True(t, client.Available())
		overview, err := s.Overview(ctx, "check")
		require.NoError(t, err)
		require.EqualValues(t, 1, overview.Count)
		require.EqualValues(t, 1, pings())
	})
}
