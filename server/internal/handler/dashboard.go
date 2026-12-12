package handler

import (
	"context"
	"net/http"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/rendis/feature-evaluator/internal/domain/dashboard"
	evalmetrics "github.com/rendis/feature-evaluator/internal/domain/metrics"
	"github.com/rendis/feature-evaluator/internal/dto"
)

type dashboardMetricsReader interface {
	DailyCount(ctx context.Context, day string) int64
	ReasonBreakdown(ctx context.Context, day string) map[string]int64
	CacheHits(ctx context.Context, day string) int64
	CacheMisses(ctx context.Context, day string) int64
	RateLimitRejects(ctx context.Context, day string) int64
	ExternalLatencyPercentiles(ctx context.Context, day string) (float64, float64, int)
	CircuitBreakerCounts(ctx context.Context, day string) (int64, int64)
}

// DashboardHandler handles dashboard aggregate endpoints.
type DashboardHandler struct {
	reader  dashboard.Reader
	metrics dashboardMetricsReader
	probe   *dependencyProbe
}

// NewDashboardHandler creates a new DashboardHandler.
func NewDashboardHandler(
	reader dashboard.Reader,
	metrics dashboardMetricsReader,
	postgres postgresPinger,
	redis redisDependencyChecker,
) *DashboardHandler {
	return &DashboardHandler{
		reader:  reader,
		metrics: metrics,
		probe:   newDependencyProbe(postgres, redis),
	}
}

// Stats godoc
// @Summary Dashboard stats
// @Description Returns aggregate counts of features, active features, segments, and segment members
// @Tags dashboard
// @Produce json
// @Param X-Workspace header string false "Workspace key (defaults to default)"
// @Success 200 {object} dto.DashboardStatsResponse
// @Failure 500 {object} dto.ErrorResponse
// @Security BearerAuth
// @Security ApiKeyAuth
// @Router /admin/dashboard/stats [get]
func (h *DashboardHandler) Stats(c *gin.Context) {
	stats, err := h.reader.Stats(c.Request.Context())
	if err != nil {
		dto.RespondError(c, err)
		return
	}
	c.JSON(http.StatusOK, dto.DashboardStatsResponse(stats))
}

// Activity godoc
// @Summary Dashboard activity
// @Description Returns the 10 most recently updated features for the activity feed
// @Tags dashboard
// @Produce json
// @Param X-Workspace header string false "Workspace key (defaults to default)"
// @Success 200 {array} dto.DashboardActivityItem
// @Failure 500 {object} dto.ErrorResponse
// @Security BearerAuth
// @Security ApiKeyAuth
// @Router /admin/dashboard/activity [get]
func (h *DashboardHandler) Activity(c *gin.Context) {
	recentFeatures, err := h.reader.RecentFeatures(c.Request.Context())
	if err != nil {
		dto.RespondError(c, err)
		return
	}

	activities := make([]gin.H, 0, len(recentFeatures))
	for _, f := range recentFeatures {
		activities = append(activities, gin.H{
			"id":          f.ID,
			"type":        "feature_updated",
			"featureKey":  f.Key,
			"description": f.Name,
			"createdBy":   f.UpdatedBy,
			"createdAt":   f.UpdatedAt,
		})
	}

	c.JSON(http.StatusOK, activities)
}

// ErrorSummary godoc
// @Summary Dashboard error summary
// @Description Returns aggregated evaluation error counts for the dashboard
// @Tags dashboard
// @Produce json
// @Param X-Workspace header string false "Workspace key (defaults to default)"
// @Success 200 {object} dto.DashboardErrorSummaryResponse
// @Failure 500 {object} dto.ErrorResponse
// @Security BearerAuth
// @Security ApiKeyAuth
// @Router /admin/dashboard/error-summary [get]
func (h *DashboardHandler) ErrorSummary(c *gin.Context) {
	counts, err := h.reader.ErrorsByType(c.Request.Context())
	if err != nil {
		dto.RespondError(c, err)
		return
	}
	summary := dto.DashboardErrorSummaryResponse{ByType: counts}
	for _, item := range counts {
		summary.Total += item.Count
	}
	c.JSON(http.StatusOK, summary)
}

// Operations godoc
// @Summary Dashboard operations
// @Description Returns the current system status, dependency health, and runtime metrics snapshot
// @Tags dashboard
// @Produce json
// @Param X-Workspace header string false "Workspace key (defaults to default)"
// @Success 200 {object} dto.DashboardOperationsResponse
// @Security BearerAuth
// @Security ApiKeyAuth
// @Router /admin/dashboard/operations [get]
func (h *DashboardHandler) Operations(c *gin.Context) {
	ctx := c.Request.Context()
	snapshot := h.probe.Check(ctx)
	ctx, cancel := context.WithTimeout(ctx, time.Second)
	defer cancel()
	today := time.Now().UTC().Format("2006-01-02")

	hits := h.metrics.CacheHits(ctx, today)
	misses := h.metrics.CacheMisses(ctx, today)
	cacheHitRatio := 0.0
	totalCacheAccess := hits + misses
	if totalCacheAccess > 0 {
		cacheHitRatio = float64(hits) / float64(totalCacheAccess)
	}

	externalP50, externalP95, externalSamples := h.metrics.ExternalLatencyPercentiles(ctx, today)
	cbOpenEvents, cbCloseEvents := h.metrics.CircuitBreakerCounts(ctx, today)
	reasons := h.metrics.ReasonBreakdown(ctx, today)

	c.JSON(http.StatusOK, gin.H{
		"checkedAt":     snapshot.CheckedAt,
		"overallStatus": snapshot.OverallStatus,
		"services": gin.H{
			"postgresql": snapshot.PostgreSQL,
			"redis":      snapshot.Redis,
		},
		"metrics": dto.DashboardOperationsMetrics{
			CacheAccesses:             totalCacheAccess,
			ExternalLatencySamples:    externalSamples,
			EvaluationsToday:          h.metrics.DailyCount(ctx, today),
			ErrorsToday:               evalmetrics.EvaluationErrors(reasons),
			CacheHitRatio:             cacheHitRatio,
			RateLimitRejectsToday:     h.metrics.RateLimitRejects(ctx, today),
			ExternalP50Ms:             externalP50,
			ExternalP95Ms:             externalP95,
			CircuitBreakerOpenEvents:  cbOpenEvents,
			CircuitBreakerCloseEvents: cbCloseEvents,
		},
	})
}
