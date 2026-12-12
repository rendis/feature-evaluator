package handler

import (
	"context"
	"net/http"
	"sort"
	"strconv"
	"time"

	"github.com/gin-gonic/gin"
	evalmetrics "github.com/rendis/feature-evaluator/internal/domain/metrics"
	"github.com/rendis/feature-evaluator/internal/dto"
	"github.com/rendis/feature-evaluator/pkg/apierror"
)

func metricsUnavailable(c *gin.Context) {
	dto.RespondError(c, apierror.NewServiceUnavailable("metrics unavailable", "error.metricsUnavailable"))
}

// MetricsHandler handles metrics dashboard endpoints.
type MetricsHandler struct {
	collector *evalmetrics.Collector
}

// NewMetricsHandler creates a new MetricsHandler.
func NewMetricsHandler(collector *evalmetrics.Collector) *MetricsHandler {
	return &MetricsHandler{collector: collector}
}

func parseDays(c *gin.Context) int {
	days, _ := strconv.Atoi(c.DefaultQuery("days", "7"))
	if days < 1 {
		days = 1
	}
	if days > 30 {
		days = 30
	}
	return days
}

func dateRange(days int) []string {
	now := time.Now().UTC()
	dates := make([]string, days)
	for i := range days {
		dates[i] = now.AddDate(0, 0, -i).Format("2006-01-02")
	}
	return dates
}

// Overview godoc
// @Summary Metrics overview
// @Description Returns today's evaluation totals and a multi-day trend
// @Tags metrics
// @Produce json
// @Param days query int false "Number of days for the trend (1-30, default 7)"
// @Param X-Workspace header string false "Workspace key (defaults to default)"
// @Success 200 {object} dto.MetricsOverviewResponse
// @Failure 503 {object} dto.ErrorResponse
// @Security BearerAuth
// @Security ApiKeyAuth
// @Router /admin/dashboard/metrics/overview [get]
func (h *MetricsHandler) Overview(c *gin.Context) {
	ctx, cancel := context.WithTimeout(c.Request.Context(), time.Second)
	defer cancel()
	days := parseDays(c)
	dates := dateRange(days)
	trend, err := h.collector.EvaluationTrend(ctx, dates)
	if err != nil {
		metricsUnavailable(c)
		return
	}

	hits, misses, err := h.collector.CacheTotals(ctx, dates[:1])
	if err != nil {
		metricsUnavailable(c)
		return
	}

	var cacheHitRatio float64
	if total := hits + misses; total > 0 {
		cacheHitRatio = float64(hits) / float64(total)
	}

	c.JSON(http.StatusOK, gin.H{
		"today": gin.H{
			"total":         trend[0].Total,
			"errors":        trend[0].Errors,
			"cacheHitRatio": cacheHitRatio,
		},
		"trend": trend,
	})
}

// Features godoc
// @Summary Top features by evaluations
// @Description Returns the top features ranked by evaluation count over the date range
// @Tags metrics
// @Produce json
// @Param days query int false "Number of days (1-30, default 7)"
// @Param limit query int false "Max results to return (default 10)"
// @Param X-Workspace header string false "Workspace key (defaults to default)"
// @Success 200 {array} dto.MetricsFeatureEntry
// @Failure 503 {object} dto.ErrorResponse
// @Security BearerAuth
// @Security ApiKeyAuth
// @Router /admin/dashboard/metrics/features [get]
func (h *MetricsHandler) Features(c *gin.Context) {
	ctx, cancel := context.WithTimeout(c.Request.Context(), time.Second)
	defer cancel()
	days := parseDays(c)
	limit, _ := strconv.Atoi(c.DefaultQuery("limit", "10"))
	if limit < 1 {
		limit = 10
	}
	dates := dateRange(days)
	agg, err := h.collector.FeatureTotals(ctx, dates)
	if err != nil {
		metricsUnavailable(c)
		return
	}

	sorted := sortMapDesc(agg, limit)
	result := make([]dto.MetricsFeatureEntry, 0, len(sorted))
	for _, kv := range sorted {
		result = append(result, dto.MetricsFeatureEntry{FeatureKey: kv.key, Count: int64(kv.val)})
	}

	c.JSON(http.StatusOK, result)
}

// Reasons godoc
// @Summary Evaluation reason breakdown
// @Description Returns evaluation reason counts aggregated over the date range
// @Tags metrics
// @Produce json
// @Param days query int false "Number of days (1-30, default 7)"
// @Param X-Workspace header string false "Workspace key (defaults to default)"
// @Success 200 {object} map[string]int64
// @Failure 503 {object} dto.ErrorResponse
// @Security BearerAuth
// @Security ApiKeyAuth
// @Router /admin/dashboard/metrics/reasons [get]
func (h *MetricsHandler) Reasons(c *gin.Context) {
	ctx, cancel := context.WithTimeout(c.Request.Context(), time.Second)
	defer cancel()
	days := parseDays(c)
	dates := dateRange(days)
	agg, err := h.collector.ReasonTotals(ctx, dates)
	if err != nil {
		metricsUnavailable(c)
		return
	}

	c.JSON(http.StatusOK, agg)
}

// Tenants godoc
// @Summary Top tenants by evaluations
// @Description Returns the top tenants ranked by evaluation count over the date range
// @Tags metrics
// @Produce json
// @Param days query int false "Number of days (1-30, default 7)"
// @Param limit query int false "Max results to return (default 10)"
// @Param X-Workspace header string false "Workspace key (defaults to default)"
// @Success 200 {array} dto.MetricsTenantEntry
// @Failure 503 {object} dto.ErrorResponse
// @Security BearerAuth
// @Security ApiKeyAuth
// @Router /admin/dashboard/metrics/tenants [get]
func (h *MetricsHandler) Tenants(c *gin.Context) {
	ctx, cancel := context.WithTimeout(c.Request.Context(), time.Second)
	defer cancel()
	days := parseDays(c)
	limit, _ := strconv.Atoi(c.DefaultQuery("limit", "10"))
	if limit < 1 {
		limit = 10
	}
	dates := dateRange(days)
	agg, err := h.collector.TenantTotals(ctx, dates)
	if err != nil {
		metricsUnavailable(c)
		return
	}

	sorted := sortMapDesc(agg, limit)
	result := make([]dto.MetricsTenantEntry, 0, len(sorted))
	for _, kv := range sorted {
		result = append(result, dto.MetricsTenantEntry{TenantID: kv.key, Count: int64(kv.val)})
	}

	c.JSON(http.StatusOK, result)
}

// Environments godoc
// @Summary Environment breakdown
// @Description Returns evaluation counts broken down by environment over the date range
// @Tags metrics
// @Produce json
// @Param days query int false "Number of days (1-30, default 7)"
// @Param X-Workspace header string false "Workspace key (defaults to default)"
// @Success 200 {object} map[string]int64
// @Failure 503 {object} dto.ErrorResponse
// @Security BearerAuth
// @Security ApiKeyAuth
// @Router /admin/dashboard/metrics/environments [get]
func (h *MetricsHandler) Environments(c *gin.Context) {
	ctx, cancel := context.WithTimeout(c.Request.Context(), time.Second)
	defer cancel()
	days := parseDays(c)
	dates := dateRange(days)
	agg, err := h.collector.EnvironmentTotals(ctx, dates)
	if err != nil {
		metricsUnavailable(c)
		return
	}

	c.JSON(http.StatusOK, agg)
}

// Cache godoc
// @Summary Cache statistics
// @Description Returns cache hit/miss counts and hit ratio over the date range
// @Tags metrics
// @Produce json
// @Param days query int false "Number of days (1-30, default 7)"
// @Param X-Workspace header string false "Workspace key (defaults to default)"
// @Success 200 {object} dto.MetricsCacheResponse
// @Failure 503 {object} dto.ErrorResponse
// @Security BearerAuth
// @Security ApiKeyAuth
// @Router /admin/dashboard/metrics/cache [get]
func (h *MetricsHandler) Cache(c *gin.Context) {
	ctx, cancel := context.WithTimeout(c.Request.Context(), time.Second)
	defer cancel()
	days := parseDays(c)
	dates := dateRange(days)
	totalHits, totalMisses, err := h.collector.CacheTotals(ctx, dates)
	if err != nil {
		metricsUnavailable(c)
		return
	}

	var ratio float64
	if total := totalHits + totalMisses; total > 0 {
		ratio = float64(totalHits) / float64(total)
	}

	c.JSON(http.StatusOK, dto.MetricsCacheResponse{Hits: totalHits, Misses: totalMisses, Ratio: ratio})
}

// External godoc
// @Summary External call statistics
// @Description Returns external call latency percentiles and circuit breaker event counts over the date range
// @Tags metrics
// @Produce json
// @Param days query int false "Number of days (1-30, default 7)"
// @Param X-Workspace header string false "Workspace key (defaults to default)"
// @Success 200 {object} dto.MetricsExternalResponse
// @Failure 503 {object} dto.ErrorResponse
// @Security BearerAuth
// @Security ApiKeyAuth
// @Router /admin/dashboard/metrics/external [get]
func (h *MetricsHandler) External(c *gin.Context) {
	ctx, cancel := context.WithTimeout(c.Request.Context(), time.Second)
	defer cancel()
	days := parseDays(c)
	dates := dateRange(days)
	p50, p95, openEvents, closeEvents, err := h.collector.ExternalStats(ctx, dates)
	if err != nil {
		metricsUnavailable(c)
		return
	}

	c.JSON(http.StatusOK, dto.MetricsExternalResponse{
		P50Ms: p50, P95Ms: p95, CBOpenEvents: openEvents, CBCloseEvents: closeEvents,
	})
}

type kv struct {
	key string
	val float64
}

func sortMapDesc(m map[string]float64, limit int) []kv {
	items := make([]kv, 0, len(m))
	for k, v := range m {
		items = append(items, kv{k, v})
	}
	sort.Slice(items, func(i, j int) bool {
		if items[i].val == items[j].val {
			return items[i].key < items[j].key
		}
		return items[i].val > items[j].val
	})
	if limit > 0 && limit < len(items) {
		items = items[:limit]
	}
	return items
}
