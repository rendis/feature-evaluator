package handler

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/redis/go-redis/v9"
	"github.com/rendis/feature-evaluator/internal/domain/evaluation"
	"github.com/rendis/feature-evaluator/internal/domain/feature"
	evalmetrics "github.com/rendis/feature-evaluator/internal/domain/metrics"
	"github.com/rendis/feature-evaluator/internal/domain/workspace"
	redisclient "github.com/rendis/feature-evaluator/internal/storage/redis"
	"github.com/stretchr/testify/require"
)

func TestMetricsHTTPAvailability(t *testing.T) {
	addr := os.Getenv("TEST_METRICS_REDIS_ADDR")
	if addr == "" {
		t.Skip("TEST_METRICS_REDIS_ADDR is required")
	}
	ws := fmt.Sprintf("metrics-test-%d", time.Now().UnixNano())
	ctx := workspace.WithKey(t.Context(), ws)
	client, err := redisclient.NewClient(ctx, addr, "")
	require.NoError(t, err)
	require.NoError(t, client.Ping(ctx))
	h := NewMetricsHandler(evalmetrics.NewCollector(client))
	obs := NewFeatureObservabilityHandler(evalmetrics.NewObservabilityService(client, nil, nil))
	endpoints := []gin.HandlerFunc{obs.Overview, obs.Rules, obs.Rule, h.Overview, h.Features, h.Tenants, h.Reasons, h.Environments, h.External, h.Cache}
	get := func(handler gin.HandlerFunc) *httptest.ResponseRecorder {
		rec := httptest.NewRecorder()
		c, _ := gin.CreateTestContext(rec)
		c.Request = httptest.NewRequestWithContext(ctx, http.MethodGet, "/?days=2&limit=1", nil)
		handler(c)
		return rec
	}
	for _, fn := range endpoints {
		require.Equal(t, http.StatusOK, get(fn).Code)
	}
	seedMetricsRange(ctx, t, client.Underlying(), ws)
	require.JSONEq(t, `{"p50Ms":20,"p95Ms":29,"cbOpenEvents":1,"cbCloseEvents":2}`, get(h.External).Body.String())
	require.JSONEq(t, `[{"featureKey":"shared","count":8}]`, get(h.Features).Body.String())
	require.JSONEq(t, `{"hits":3,"misses":1,"ratio":0.75}`, get(h.Cache).Body.String())
	require.JSONEq(t, `{"unauthorized":2}`, get(h.Reasons).Body.String())
	// An absent daily counter must not hide a command error later in the pipeline.
	wrongType := "fe:m:ws:" + ws + ":eval:reason:{" + dateRange(1)[0] + "}"
	require.NoError(t, client.Underlying().Set(ctx, wrongType, "wrong type", time.Minute).Err())
	require.Equal(t, http.StatusServiceUnavailable, get(h.Overview).Code)

	require.NoError(t, client.Close())
	require.Equal(t, http.StatusOK, get(obs.Traces).Code)
	for _, fn := range endpoints {
		rec := get(fn)
		require.Equal(t, http.StatusServiceUnavailable, rec.Code)
		require.Contains(t, rec.Body.String(), "error.metricsUnavailable")
	}
}

func seedMetricsRange(ctx context.Context, t *testing.T, rdb *redis.Client, ws string) {
	t.Helper()
	dates := dateRange(2)
	var keys []string
	key := func(suffix string, day int) string {
		name := "fe:m:ws:" + ws + ":" + suffix + ":{" + dates[day] + "}"
		keys = append(keys, name)
		return name
	}
	t.Cleanup(func() {
		cleanup := redis.NewClient(&redis.Options{Addr: rdb.Options().Addr})
		defer func() { _ = cleanup.Close() }()
		require.NoError(t, cleanup.Del(context.Background(), keys...).Err())
	})
	p := rdb.Pipeline()
	p.RPush(ctx, key("ext:latency", 0), 10)
	p.RPush(ctx, key("ext:latency", 1), 30, "NaN", "Inf")
	p.HSet(ctx, key("ext:cb", 0), "open", 1)
	p.HSet(ctx, key("ext:cb", 1), "close", 2)
	p.Set(ctx, key("cache:hit", 0), 3, time.Minute)
	p.Set(ctx, key("cache:miss", 1), 1, time.Minute)
	for day := range 2 {
		p.HSet(ctx, key("eval:reason", day), "unauthorized", 1)
		p.ZAdd(ctx, key("eval:feature", day), redis.Z{Score: 4, Member: "shared"}, redis.Z{Score: 6, Member: dates[day]})
	}
	_, err := p.Exec(ctx)
	require.NoError(t, err)
}

func TestMetricsIncludeFilteredBatchResults(t *testing.T) {
	addr := os.Getenv("TEST_METRICS_REDIS_ADDR")
	if addr == "" {
		t.Skip("TEST_METRICS_REDIS_ADDR is required")
	}
	ws := fmt.Sprintf("metrics-list-%d", time.Now().UnixNano())
	ctx := workspace.WithKey(t.Context(), ws)
	client, err := redisclient.NewClient(ctx, addr, "")
	require.NoError(t, err)
	defer func() { require.NoError(t, client.Close()) }()
	require.NoError(t, client.Ping(ctx))
	defer func() {
		require.NoError(t, client.DelPattern(ctx, "fe:m:ws:"+ws+":*"))
		require.NoError(t, client.DelPattern(ctx, "fe:obs:"+ws+":*"))
	}()
	collector := evalmetrics.NewCollector(client)
	obs := evalmetrics.NewObservabilityService(client, nil, collector)
	defer collector.Stop()
	defer func() { require.NoError(t, obs.Stop(ctx)) }()
	flag := &feature.Feature{Key: "private_flag", Enabled: true, AccessPolicy: feature.AccessPolicyRequired, ValueType: feature.ValueTypeBoolean, DefaultValue: false}
	svc := evaluation.NewService(evalReadRepo{flag: flag}, nil, nil, nil)
	svc.SetObserver(obs)
	router := evalRoutesWithService(svc)
	post := func(path, body string, code int) string {
		req := httptest.NewRequestWithContext(ctx, http.MethodPost, path, strings.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("X-Environment", "testing")
		resp := httptest.NewRecorder()
		router.ServeHTTP(resp, req)
		require.Equal(t, code, resp.Code, resp.Body.String())
		return resp.Body.String()
	}
	ofrepBody := `{"context":{"targetingKey":"u","tenantId":"A"}}`
	nativeBody := `{"featureKey":"private_flag","context":{"tenant":{"id":"A"}}}`
	require.NotContains(t, post("/eval/active", `{"context":{"tenant":{"id":"A"}}}`, 200), flag.Key)
	require.NotContains(t, post("/flags", ofrepBody, 200), flag.Key)
	post("/eval", nativeBody, 401)
	post("/flags/private_flag", ofrepBody, 401)
	post("/eval/bulk", `{"features":[`+nativeBody+`,{"featureKey":"private_flag","context":{"tenant":{"id":"B"}}}]}`, 200)
	collector.Stop()
	require.NoError(t, obs.Stop(ctx))
	day := time.Now().UTC().Format(time.DateOnly)
	require.EqualValues(t, 6, collector.DailyCount(ctx, day))
	require.EqualValues(t, 6, collector.ReasonBreakdown(ctx, day)["unauthorized"])
	assertFilteredBatchDimensions(ctx, t, collector)
	overview, err := obs.Overview(ctx, flag.Key)
	require.NoError(t, err)
	require.EqualValues(t, 6, overview.Count)
	require.EqualValues(t, 6, overview.ErrorCount)
}

func assertFilteredBatchDimensions(ctx context.Context, t *testing.T, collector *evalmetrics.Collector) {
	t.Helper()
	router := gin.New()
	h := NewMetricsHandler(collector)
	router.GET("/environments", h.Environments)
	router.GET("/tenants", h.Tenants)
	get := func(path string) string {
		resp := httptest.NewRecorder()
		router.ServeHTTP(resp, httptest.NewRequestWithContext(ctx, http.MethodGet, path+"?days=1&limit=10", nil))
		require.Equal(t, http.StatusOK, resp.Code)
		return resp.Body.String()
	}
	require.JSONEq(t, `{"testing":6}`, get("/environments"))
	require.JSONEq(t, `[{"tenantId":"A","count":5},{"tenantId":"B","count":1}]`, get("/tenants"))
}
