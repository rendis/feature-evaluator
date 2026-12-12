package evalmetrics

import (
	"fmt"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/redis/go-redis/v9"
	"github.com/rendis/feature-evaluator/internal/domain/workspace"
	"github.com/stretchr/testify/require"
)

func TestMetricDimensions(t *testing.T) {
	rdb := openMetricsTestRedis(t)
	ws := fmt.Sprintf("metrics-test-%d", time.Now().UnixNano())
	other := ws + "-other"
	day := time.Now().UTC().Format(time.DateOnly)
	t.Cleanup(func() { cleanMetricsKeys(rdb, day, ws, other) })
	ctx := workspace.WithKey(t.Context(), ws)
	key := func(s string) string { return workspaceMetricKey(ws, day, "eval:"+s) }
	// Existing data must count towards the same limits, even after restarting.
	tenants := make([]redis.Z, 9999)
	for i := range tenants {
		tenants[i] = redis.Z{Member: fmt.Sprintf("saved-%d", i), Score: 4}
	}
	require.NoError(t, rdb.ZAdd(ctx, key("tenant"), tenants...).Err())
	env := make(map[string]any, 127)
	for i := range 127 {
		env[fmt.Sprintf("saved-%d", i)] = 4
	}
	require.NoError(t, rdb.HSet(ctx, key("env"), env).Err())

	c := newCollector(rdb, redisReady)
	record := func(space, id string) {
		c.Record(Event{WorkspaceKey: space, FeatureKey: "known", Reason: "default_value", TenantID: id, Environment: id})
	}
	record(ws, strings.Repeat("x", 257))
	record(ws, "last")
	record(ws, "last")
	record(ws, "over")
	record(ws, "saved-1")
	record(other, "over")
	c.Record(Event{WorkspaceKey: ws, FeatureKey: "missing", Reason: "error", ErrorCode: "FEATURE_NOT_FOUND"})
	c.Record(Event{WorkspaceKey: ws, FeatureKey: "unknown", Reason: "error", ErrorCode: "FEATURE_LOOKUP_FAILED"})
	c.Record(Event{WorkspaceKey: ws, FeatureKey: "known", Reason: "error", ErrorCode: "AUTH_VALIDATION_FAILED"})
	c.Stop()

	trend, err := c.EvaluationTrend(ctx, []string{day})
	require.NoError(t, err)
	require.Equal(t, []DailyEvaluationCount{{Date: day, Total: 8, Errors: 3}}, trend)
	features, err := c.FeatureTotals(ctx, []string{day})
	require.NoError(t, err)
	require.Equal(t, map[string]float64{"known": 6}, features)
	require.EqualValues(t, 10000, rdb.ZCard(ctx, key("tenant")).Val())
	require.EqualValues(t, 128, rdb.HLen(ctx, key("env")).Val())
	require.EqualValues(t, 2, rdb.ZScore(ctx, key("tenant"), "last").Val())
	require.EqualValues(t, 5, rdb.ZScore(ctx, key("tenant"), "saved-1").Val())
	require.Equal(t, "2", rdb.HGet(ctx, key("env"), "last").Val())
	require.Equal(t, "5", rdb.HGet(ctx, key("env"), "saved-1").Val())
	require.Equal(t, map[string]string{"tenant": "2", "env": "2"}, rdb.HGetAll(ctx, key("overflow")).Val())
	for _, suffix := range []string{"feature", "tenant", "env", "overflow"} {
		assertMetricExpiry(ctx, t, rdb, key(suffix))
	}
	assertOtherWorkspaceDimensions(t, c, other, day)
}

func assertOtherWorkspaceDimensions(t *testing.T, c *Collector, ws, day string) {
	t.Helper()
	ctx := workspace.WithKey(t.Context(), ws)
	tenants, err := c.TenantTotals(ctx, []string{day})
	require.NoError(t, err)
	require.Equal(t, map[string]float64{"over": 1}, tenants)
	envs, err := c.EnvironmentTotals(ctx, []string{day})
	require.NoError(t, err)
	require.Equal(t, map[string]int64{"over": 1}, envs)
}

func TestConcurrentDimensionLimit(t *testing.T) {
	rdb := openMetricsTestRedis(t)
	ws := fmt.Sprintf("metrics-test-%d", time.Now().UnixNano())
	day := time.Now().UTC().Format(time.DateOnly)
	t.Cleanup(func() { cleanMetricsKeys(rdb, day, ws) })
	ctx := workspace.WithKey(t.Context(), ws)
	var workers sync.WaitGroup
	for writer := range 2 {
		c := newCollector(rdb, redisReady)
		for i := range 100 {
			label := fmt.Sprintf("env-%d-%d", writer, i)
			c.Record(Event{WorkspaceKey: ws, FeatureKey: "known", Reason: "default_value", Environment: label})
		}
		workers.Go(c.Stop)
	}
	workers.Wait()
	totals, err := newCollector(rdb, redisReady).EnvironmentTotals(ctx, []string{day})
	require.NoError(t, err)
	require.Len(t, totals, 128)
	require.Equal(t, "72", rdb.HGet(ctx, workspaceMetricKey(ws, day, "eval:overflow"), "env").Val())
}

func TestDimensionLengths(t *testing.T) {
	e := Event{TenantID: strings.Repeat("é", 128), Environment: strings.Repeat("é", 64)}
	original := e
	e.boundLabels()
	require.Equal(t, original, e)
	e.TenantID += "a"
	e.Environment += "a"
	e.boundLabels()
	require.Empty(t, e.TenantID)
	require.Empty(t, e.Environment)
	require.True(t, e.oversizedTenant)
	require.True(t, e.oversizedEnvironment)
}

func BenchmarkCollectorDimensions(b *testing.B) {
	rdb := openMetricsTestRedis(b)
	ws := fmt.Sprintf("metrics-test-%d", time.Now().UnixNano())
	day := time.Now().UTC().Format(time.DateOnly)
	b.Cleanup(func() { cleanMetricsKeys(rdb, day, ws) })
	c := newCollector(rdb, redisReady)
	events := make([]Event, batchSize)
	for i := range events {
		events[i] = Event{WorkspaceKey: ws, FeatureKey: "known", Reason: "default_value", TenantID: fmt.Sprintf("tenant-%d", i), Environment: "production"}
	}
	for b.Loop() {
		c.flush(events, nil, nil, nil)
	}
	ctx := workspace.WithKey(b.Context(), ws)
	require.EqualValues(b, b.N*batchSize, c.DailyCount(ctx, day))
	totals, err := c.EnvironmentTotals(ctx, []string{day})
	require.NoError(b, err)
	require.EqualValues(b, b.N*batchSize, totals["production"])
}
