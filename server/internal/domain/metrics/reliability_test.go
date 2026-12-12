package evalmetrics

import (
	"context"
	"fmt"
	"net"
	"testing"
	"time"

	"github.com/redis/go-redis/v9"
	"github.com/rendis/feature-evaluator/internal/domain/observability"
	"github.com/rendis/feature-evaluator/internal/domain/workspace"
	"github.com/stretchr/testify/require"
)

func TestTraceSamplingSpreadsBulkRequests(t *testing.T) {
	var sampled int
	for i := 0; i < 1000; i++ {
		if shouldSampleTrace("one-bulk-request", fmt.Sprintf("flag_%d", i)) {
			sampled++
		}
	}
	require.InDelta(t, 100, sampled, 35)
}

func TestCollectorCountsAuthorizationErrorsAndCacheEnabled(t *testing.T) {
	rdb := openMetricsTestRedis(t)
	ws := fmt.Sprintf("metrics-test-%d", time.Now().UnixNano())
	ctx := workspace.WithKey(t.Context(), ws)
	day := time.Now().UTC().Format(time.DateOnly)
	t.Cleanup(func() { cleanMetricsKeys(rdb, day, ws) })
	c := newCollector(rdb, redisReady)
	c.flush([]Event{
		{WorkspaceKey: ws, FeatureKey: "flag", Reason: "unauthorized", ErrorCode: "UNAUTHORIZED"},
		{WorkspaceKey: ws, FeatureKey: "flag", Reason: "error", ErrorCode: "AUTH_VALIDATION_FAILED"},
		{WorkspaceKey: ws, FeatureKey: "flag", Reason: "default_value"},
	}, nil, nil, nil)
	trend, err := c.EvaluationTrend(ctx, []string{day})
	require.NoError(t, err)
	require.EqualValues(t, 3, trend[0].Total)
	require.EqualValues(t, 2, trend[0].Errors)
	require.Equal(t, map[string]int64{"unauthorized": 1, "error": 1, "default_value": 1}, c.ReasonBreakdown(ctx, day))

	s := &ObservabilityService{rdb: rdb, available: redisReady}
	key := s.hashKey(ws, "feature", "flag")
	t.Cleanup(func() { _ = rdb.Del(context.Background(), key, key+":component:lookup").Err() })
	rec := s.Start(observability.EvaluationMeta{WorkspaceKey: ws, FeatureKey: "flag", StartedAt: time.Now()})
	rec.RecordComponent(observability.ComponentTrace{Name: "lookup", CacheEnabled: true, CacheStatus: observability.CacheStatusHit})
	rec.Finalize("default_value", "", time.Millisecond)
	require.NoError(t, s.Stop(ctx))
	overview, err := s.Overview(ctx, "flag")
	require.NoError(t, err)
	require.Len(t, overview.Components, 1)
	require.True(t, overview.Components[0].CacheEnabled)
}

func TestTraceQueueCancellationAndSaturation(t *testing.T) {
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	require.NoError(t, err)
	defer func() { _ = listener.Close() }()
	rdb := redis.NewClient(&redis.Options{Addr: listener.Addr().String(), ContextTimeoutEnabled: true})
	defer func() { _ = rdb.Close() }()
	s := &ObservabilityService{rdb: rdb, available: redisReady}
	const count = 4 * traceQueueCapacity
	for range count {
		s.Start(observability.EvaluationMeta{FeatureKey: "checkout"}).Finalize("default_value", "", time.Millisecond)
	}
	require.Positive(t, s.queue.dropped.Load())
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	require.ErrorIs(t, s.Stop(ctx), context.Canceled)
	require.NoError(t, s.Stop(t.Context()))
	require.EqualValues(t, count, s.queue.dropped.Load()+s.queue.redisFailures.Load())
}

func TestTraceQueueSkipsUnknownHashes(t *testing.T) {
	rdb := openMetricsTestRedis(t)
	s := &ObservabilityService{rdb: rdb, available: redisReady}
	ws := fmt.Sprintf("metrics-test-%d", time.Now().UnixNano())
	key := s.hashKey(ws, "feature", "known")
	unknown := s.hashKey(ws, "feature", "unknown")
	t.Cleanup(func() { _ = rdb.Del(context.Background(), key, unknown).Err() })
	s.Start(observability.EvaluationMeta{WorkspaceKey: ws, FeatureKey: "unknown"}).Finalize("error", "FEATURE_NOT_FOUND", time.Millisecond)
	s.Start(observability.EvaluationMeta{WorkspaceKey: ws, FeatureKey: "unknown"}).Finalize("error", "FEATURE_LOOKUP_FAILED", time.Millisecond)
	for range 100 {
		s.Start(observability.EvaluationMeta{WorkspaceKey: ws, FeatureKey: "known"}).Finalize("default_value", "", time.Millisecond)
	}
	require.NoError(t, s.Stop(t.Context()))
	require.EqualValues(t, 0, s.queue.redisFailures.Load())
	require.EqualValues(t, 0, rdb.Exists(t.Context(), unknown).Val())
	require.Equal(t, "100", rdb.HGet(t.Context(), key, "count").Val())
}
