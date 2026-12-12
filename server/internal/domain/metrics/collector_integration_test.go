package evalmetrics

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"slices"
	"sync/atomic"
	"testing"
	"time"

	"github.com/redis/go-redis/v9"
	"github.com/rendis/feature-evaluator/internal/domain/externalapi"
	"github.com/rendis/feature-evaluator/internal/domain/feature"
	"github.com/rendis/feature-evaluator/internal/domain/observability"
	"github.com/rendis/feature-evaluator/internal/domain/workspace"
	"github.com/rendis/feature-evaluator/internal/external"
	"github.com/stretchr/testify/require"
)

func TestCollectorWorkspaceMetricsAndExpiry(t *testing.T) {
	rdb := openMetricsTestRedis(t)
	ctx := t.Context()

	id := fmt.Sprintf("metrics-test-%d", time.Now().UnixNano())
	workspaceA, workspaceB := id+"-a", id+"-b"
	ctxA := workspace.WithKey(ctx, workspaceA)
	ctxB := workspace.WithKey(ctx, workspaceB)
	day := time.Now().UTC().Format(time.DateOnly)
	t.Cleanup(func() { cleanMetricsKeys(rdb, day, workspaceA, workspaceB) })

	collector := newCollector(rdb, redisReady)
	collector.Start()
	collector.Record(Event{WorkspaceKey: workspaceA, FeatureKey: "shared", Reason: "error", TenantID: "tenant-a", Environment: "production"})
	collector.Record(Event{WorkspaceKey: workspaceB, FeatureKey: "shared", Reason: "matched_rule", TenantID: "tenant-b", Environment: "staging"})
	collector.Record(Event{WorkspaceKey: workspaceB, FeatureKey: "only-b"})
	collector.RecordCacheAccess(ctxA, true)
	collector.RecordCacheAccess(ctxB, false)
	collector.RecordSegmentLookup(ctxA, "segment-a")
	collector.RecordSegmentLookup(ctxB, "segment-b")
	collector.RecordRateLimitReject(ctxB)
	collector.Stop()

	assertDailyEvaluationCounts(ctxA, ctxB, t, collector, day)
	dates := []string{day}
	features, err := collector.FeatureTotals(ctxA, dates)
	require.NoError(t, err)
	require.Equal(t, map[string]float64{"shared": 1}, features)
	tenants, err := collector.TenantTotals(ctxA, dates)
	require.NoError(t, err)
	require.Equal(t, map[string]float64{"tenant-a": 1}, tenants)
	segments, err := collector.ranking(ctxA, dates, "seg:lookup")
	require.NoError(t, err)
	require.Equal(t, map[string]float64{"segment-a": 1}, segments)
	envs, err := collector.EnvironmentTotals(ctxA, dates)
	require.NoError(t, err)
	require.Equal(t, map[string]int64{"production": 1}, envs)
	if collector.CacheHits(ctxA, day) != 1 || collector.CacheMisses(ctxA, day) != 0 ||
		collector.CacheHits(ctxB, day) != 0 || collector.CacheMisses(ctxB, day) != 1 {
		t.Error("cache counters were not isolated")
	}
	if collector.RateLimitRejects(ctxA, day) != 0 || collector.RateLimitRejects(ctxB, day) != 1 {
		t.Error("rate-limit counters were not isolated")
	}

	key := workspaceMetricKey(workspaceA, day, "eval:daily")
	assertMetricExpiry(ctx, t, rdb, key)
	if err := rdb.Persist(ctx, key).Err(); err != nil {
		t.Fatalf("remove test key expiry: %v", err)
	}
	collector.flush([]Event{{WorkspaceKey: workspaceA, FeatureKey: "shared"}}, nil, nil, nil)
	assertMetricExpiry(ctx, t, rdb, key)
}

func TestExternalCallsFeedWorkspaceDashboardMetrics(t *testing.T) {
	rdb := openMetricsTestRedis(t)
	t.Setenv("ALLOW_PRIVATE_URLS", "true")
	var attempted atomic.Int64
	endpoint := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/drop" {
			attempted.Add(1)
			// Close the connection before sending headers to exercise a transport failure.
			conn, _, err := http.NewResponseController(w).Hijack()
			if err == nil {
				_ = conn.Close()
			}
			return
		}
		if r.URL.Path == "/reject" {
			w.WriteHeader(http.StatusServiceUnavailable)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	}))
	t.Cleanup(endpoint.Close)

	id := fmt.Sprintf("metrics-external-test-%d", time.Now().UnixNano())
	day := time.Now().UTC().Format(time.DateOnly)
	ctxA := workspace.WithKey(t.Context(), id+"-a")
	ctxB := workspace.WithKey(t.Context(), id+"-b")
	t.Cleanup(func() { cleanMetricsKeys(rdb, day, id+"-a", id+"-b") })
	collector := newCollector(rdb, redisReady)
	collector.Start()
	caller := external.NewCaller(nil, nil)
	caller.SetOnLatency(collector.RecordExternalLatency)
	caller.CBManager().SetOnStateChange(collector.RecordCircuitBreakerEvent)

	api := &externalapi.ExternalAPI{
		Key:     "shared-api",
		Request: externalapi.RequestConfig{Method: http.MethodGet, URLTemplate: endpoint.URL + "/drop"},
		ResponseValidation: externalapi.ResponseValidation{
			Mode: externalapi.ValidationModeHTTPCode,
			HTTP: externalapi.HTTPValidation{Mode: externalapi.HTTPValidationModeAny2xx},
		},
	}
	for range 4 {
		if _, err := caller.CallExternalAPI(ctxA, api, feature.ExternalAPIBinding{}, nil, nil); err == nil {
			t.Error("expected external call failure")
		}
	}
	if got := attempted.Load(); got != 3 {
		t.Errorf("outbound attempts through an open circuit = %d, want 3", got)
	}
	assertRejectedHTTPResponses(ctxB, t, caller, api, endpoint.URL+"/reject")
	api.Request.URLTemplate = endpoint.URL
	if result, err := caller.CallExternalAPI(ctxB, api, feature.ExternalAPIBinding{}, nil, nil); err != nil || !result.Passed {
		t.Errorf("workspace B call = %v, %v, want pass", result, err)
	}
	collector.Stop()

	if a, _ := collector.CircuitBreakerCounts(ctxA, day); a != 1 {
		t.Errorf("workspace A breaker opens = %d, want 1", a)
	}
	if b, _ := collector.CircuitBreakerCounts(ctxB, day); b != 0 {
		t.Errorf("workspace B breaker opens = %d, want 0", b)
	}
	assertWorkspaceLatencies(t, collector, id, day)
}

func assertWorkspaceLatencies(t *testing.T, collector *Collector, id, day string) {
	t.Helper()
	ctxB := workspace.WithKey(t.Context(), id+"-b")
	if p50, p95, count := collector.ExternalLatencyPercentiles(ctxB, day); p50 <= 0 || p95 <= 0 || count != 4 {
		t.Errorf("workspace B external percentiles = %v, %v, count %d, want positive with four calls", p50, p95, count)
	}
	ctxC := workspace.WithKey(t.Context(), id+"-c")
	if p50, p95, count := collector.ExternalLatencyPercentiles(ctxC, day); p50 != 0 || p95 != 0 || count != 0 {
		t.Errorf("workspace C external percentiles = %v, %v, count %d, want empty", p50, p95, count)
	}
}

func TestCollectorCountsValidExternalSamples(t *testing.T) {
	rdb := openMetricsTestRedis(t)
	key := fmt.Sprintf("metrics-samples-%d", time.Now().UnixNano())
	ctx := workspace.WithKey(t.Context(), key)
	day := time.Now().UTC().Format(time.DateOnly)
	t.Cleanup(func() { cleanMetricsKeys(rdb, day, key) })
	collector := newCollector(rdb, redisReady)
	latencyKey := workspaceMetricKey(key, day, "ext:latency")

	if err := rdb.RPush(ctx, latencyKey, "-1", "invalid", "NaN", "+Inf").Err(); err != nil {
		t.Fatal(err)
	}
	if p50, p95, count := collector.ExternalLatencyPercentiles(ctx, day); p50 != 0 || p95 != 0 || count != 0 {
		t.Fatalf("invalid samples produced %v, %v, count %d", p50, p95, count)
	}
	if err := rdb.RPush(ctx, latencyKey, "0", "0").Err(); err != nil {
		t.Fatal(err)
	}
	if p50, p95, count := collector.ExternalLatencyPercentiles(ctx, day); p50 != 0 || p95 != 0 || count != 2 {
		t.Fatalf("zero samples produced %v, %v, count %d, want 0, 0, 2", p50, p95, count)
	}
}

func assertRejectedHTTPResponses(ctx context.Context, t *testing.T, caller *external.Caller, api *externalapi.ExternalAPI, url string) {
	t.Helper()
	api.Request.URLTemplate = url
	for range 3 {
		result, err := caller.CallExternalAPI(ctx, api, feature.ExternalAPIBinding{}, nil, nil)
		if err != nil || result == nil || result.Passed || result.HTTPStatus != http.StatusServiceUnavailable {
			t.Errorf("configured validation of HTTP 503 = %v, %v, want a non-matching response", result, err)
		}
	}
}

func TestFeatureObservabilityReadsRuleAndExternalHashesOnce(t *testing.T) {
	rdb := openMetricsTestRedis(t)
	ws := fmt.Sprintf("obs-test-%d", time.Now().UnixNano())
	ctx := workspace.WithKey(t.Context(), ws)
	service := &ObservabilityService{rdb: rdb, available: redisReady}
	const featureKey = "checkout"
	featureHash := service.hashKey(ws, "feature", featureKey)
	keys := []string{featureHash, featureHash + ":component:lookup", featureHash + ":rule:rule-id", featureHash + ":rule:rule-id:api:api-id"}
	t.Cleanup(func() { _ = rdb.Del(context.Background(), keys...).Err() })

	recorder := service.Start(observability.EvaluationMeta{WorkspaceKey: ws, FeatureKey: featureKey, StartedAt: time.Now()})
	recorder.RecordComponent(observability.ComponentTrace{Name: "lookup", CacheStatus: observability.CacheStatusHit})
	rule := recorder.StartRule("rule-id", 1)
	rule.RecordExternalCall(observability.ExternalCallTrace{APIKey: "api-id", DurationMs: 3})
	rule.Finalize(true, 5*time.Millisecond)
	recorder.Finalize("matched_rule", "", 8*time.Millisecond)
	if err := service.Stop(ctx); err != nil {
		t.Fatal(err)
	}

	for _, key := range keys {
		if ttl, err := rdb.TTL(ctx, key).Result(); err != nil || ttl <= 0 || ttl > observabilityTTL {
			t.Errorf("observability key %s TTL = %v, %v, want positive within retention", key, ttl, err)
		}
	}
	assertFeatureObservability(ctx, t, service, featureKey)
	assertRuleObservability(ctx, t, service, featureKey)
	if summaries, err := service.Rules(ctx, "*"); err != nil || len(summaries) != 0 {
		t.Errorf("literal feature lookup = %#v, %v, want empty", summaries, err)
	}
	if summaries, err := service.Rules(workspace.WithKey(ctx, ws+"-other"), featureKey); err != nil || len(summaries) != 0 {
		t.Errorf("other workspace rules = %#v, %v, want empty", summaries, err)
	}
	assertUnavailable(ctx, t, rdb, featureKey)
}
func assertUnavailable(ctx context.Context, t *testing.T, rdb *redis.Client, featureKey string) {
	t.Helper()
	unavailable := &ObservabilityService{rdb: rdb, available: func(context.Context) bool { return false }}
	if summaries, err := unavailable.Rules(ctx, featureKey); !errors.Is(err, errUnavailable) || len(summaries) != 0 {
		t.Errorf("rules with open circuit = %#v, %v, want empty and unavailable", summaries, err)
	}
	if overview, err := unavailable.Overview(ctx, featureKey); !errors.Is(err, errUnavailable) || overview != nil {
		t.Errorf("overview with open circuit = %#v, %v, want unavailable", overview, err)
	}
	if summary, err := unavailable.Rule(ctx, featureKey, "rule"); !errors.Is(err, errUnavailable) || summary != nil {
		t.Errorf("rule with open circuit = %#v, %v, want unavailable", summary, err)
	}
}

func assertFeatureObservability(ctx context.Context, t *testing.T, service *ObservabilityService, featureKey string) {
	t.Helper()
	overview, err := service.Overview(ctx, featureKey)
	if err != nil || overview.Count != 1 || len(overview.Components) != 1 || overview.Components[0].Name != "lookup" {
		t.Fatalf("overview = %#v, %v, want one evaluation and one component", overview, err)
	}
}

func assertRuleObservability(ctx context.Context, t *testing.T, service *ObservabilityService, featureKey string) {
	t.Helper()
	summaries, err := service.Rules(ctx, featureKey)
	if err != nil || len(summaries) != 1 || summaries[0].RuleID != "rule-id" ||
		len(summaries[0].ExternalCalls) != 1 || summaries[0].ExternalCalls[0].APIKey != "api-id" {
		t.Fatalf("rules = %#v, %v, want one rule with one API", summaries, err)
	}
	if detail, err := service.Rule(ctx, featureKey, "rule-id"); err != nil || len(detail.ExternalCalls) != 1 {
		t.Errorf("rule detail = %#v, %v, want one API", detail, err)
	}
}

func TestFeatureObservabilityBoundsUnresponsiveRedis(t *testing.T) {
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen for unresponsive Redis test: %v", err)
	}
	t.Cleanup(func() { _ = listener.Close() })
	// The listener holds the connection without replying to any Redis command.
	rdb := redis.NewClient(&redis.Options{Addr: listener.Addr().String(), ContextTimeoutEnabled: true})
	t.Cleanup(func() { _ = rdb.Close() })
	service := &ObservabilityService{rdb: rdb, available: redisReady}

	start := time.Now()
	recorder := service.Start(observability.EvaluationMeta{FeatureKey: "checkout", StartedAt: start})
	recorder.Finalize("default_value", "", time.Millisecond)
	if err := service.Stop(t.Context()); err != nil {
		t.Fatal(err)
	}
	if elapsed := time.Since(start); elapsed >= time.Second {
		t.Errorf("trace recording took %v against unresponsive Redis", elapsed)
	}
	ctx, cancel := context.WithTimeout(t.Context(), 50*time.Millisecond)
	defer cancel()
	start = time.Now()
	if _, err := service.Overview(ctx, "checkout"); err == nil || time.Since(start) >= time.Second {
		t.Errorf("overview returned err=%v in %v, want a bounded failure", err, time.Since(start))
	}
}

func redisReady(context.Context) bool { return true }

func openMetricsTestRedis(t testing.TB) *redis.Client {
	t.Helper()
	addr := os.Getenv("TEST_METRICS_REDIS_ADDR")
	if addr == "" {
		t.Skip("TEST_METRICS_REDIS_ADDR is required")
	}
	rdb := redis.NewClient(&redis.Options{Addr: addr, DB: 8, ContextTimeoutEnabled: true})
	t.Cleanup(func() { _ = rdb.Close() })
	if err := rdb.Ping(t.Context()).Err(); err != nil {
		t.Fatalf("ping test Redis: %v", err)
	}
	return rdb
}

func assertDailyEvaluationCounts(ctxA, ctxB context.Context, t *testing.T, c *Collector, day string) {
	t.Helper()
	if a, b := c.DailyCount(ctxA, day), c.DailyCount(ctxB, day); a != 1 || b != 2 {
		t.Errorf("workspace totals = %d, %d, want 1, 2", a, b)
	}
	want := []DailyEvaluationCount{{Date: day, Total: 1, Errors: 1}, {Date: "2000-01-01"}}
	got, err := c.EvaluationTrend(ctxA, []string{day, "2000-01-01"})
	if err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(got, want) {
		t.Errorf("workspace trend = %v, want %v", got, want)
	}
}

func assertMetricExpiry(ctx context.Context, t *testing.T, rdb *redis.Client, key string) {
	t.Helper()
	if got, err := rdb.TTL(ctx, key).Result(); err != nil || got <= 0 || got > metricTTL {
		t.Errorf("metric TTL = %v, err = %v, want positive TTL within retention", got, err)
	}
}

func cleanMetricsKeys(rdb *redis.Client, day string, workspaceKeys ...string) {
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	for _, workspaceKey := range workspaceKeys {
		for _, suffix := range []string{"eval:daily", "eval:feature", "eval:reason", "eval:tenant", "eval:env", "eval:overflow", "seg:lookup", "cache:hit", "cache:miss", "rl:reject", "ext:latency", "ext:cb"} {
			_ = rdb.Del(ctx, workspaceMetricKey(workspaceKey, day, suffix)).Err()
		}
	}
}
