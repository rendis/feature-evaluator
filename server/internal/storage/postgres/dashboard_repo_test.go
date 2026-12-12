package postgres

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/rendis/feature-evaluator/internal/domain/workspace"
	"github.com/rendis/feature-evaluator/internal/dto"
	"github.com/rendis/feature-evaluator/internal/handler"
)

func TestDashboardWorkspaceAggregates(t *testing.T) {
	client, ctx := newIntegrationClient(t)
	h := handler.NewDashboardHandler(NewDashboardRepo(client), nil, client, nil)
	checkEmptyDashboard(ctx, t, h)

	// Use more than one full page and a second workspace with distinct values.
	_, err := client.pool.Exec(ctx, `
		INSERT INTO workspaces (id, key, name, created_at, updated_at)
		VALUES (gen_random_uuid(), 'other', 'Other', NOW(), NOW());
		INSERT INTO features (id, workspace_key, key, name, enabled, value_type, default_value, created_at, updated_at, updated_by)
		SELECT gen_random_uuid(), 'default', 'flag_' || n, 'Feature', n % 2 = 0, 'boolean', 'false',
		       NOW(), NOW() + n * INTERVAL '1 second', 'tester'
		FROM generate_series(1, 103) AS n;
		INSERT INTO features (id, workspace_key, key, name, enabled, value_type, default_value, created_at, updated_at)
		VALUES (gen_random_uuid(), 'other', 'isolated', 'Other', true, 'boolean', 'false', NOW(), NOW() + INTERVAL '1 hour');
		INSERT INTO segments (id, workspace_key, key, name, record_count, created_at, updated_at)
		SELECT gen_random_uuid(), 'default', 'group_' || n, 'Segment', 3, NOW(), NOW()
		FROM generate_series(1, 101) AS n;
		INSERT INTO segments (id, workspace_key, key, name, record_count, created_at, updated_at)
		VALUES (gen_random_uuid(), 'other', 'group_1', 'Other', 999, NOW(), NOW());
		INSERT INTO evaluation_errors (id, workspace_key, feature_key, error_type, message, created_at)
		SELECT gen_random_uuid(), 'default', 'flag_1', CASE WHEN n <= 100 THEN 'timeout' ELSE 'internal_error' END, 'test', NOW()
		FROM generate_series(1, 102) AS n;
		INSERT INTO evaluation_errors (id, workspace_key, feature_key, error_type, message, created_at)
		VALUES (gen_random_uuid(), 'other', 'isolated', 'timeout', 'test', NOW());
	`)
	if err != nil {
		t.Fatal(err)
	}

	checkDashboardStats(ctx, t, h)
	summary := readDashboard[dto.DashboardErrorSummaryResponse](ctx, t, h.ErrorSummary)
	if summary.Total != 102 || len(summary.ByType) != 2 || summary.ByType[0].Type != "timeout" ||
		summary.ByType[0].Count != 100 || summary.ByType[1].Type != "internal_error" || summary.ByType[1].Count != 2 {
		t.Fatalf("wrong error breakdown: %+v", summary)
	}
	activity := readDashboard[[]dto.DashboardActivityItem](ctx, t, h.Activity)
	if len(activity) != 10 || activity[0].FeatureKey != "flag_103" || activity[9].FeatureKey != "flag_94" {
		t.Fatalf("wrong recent activity: %+v", activity)
	}
}

func checkDashboardStats(ctx context.Context, t *testing.T, h *handler.DashboardHandler) {
	t.Helper()
	stats := readDashboard[dto.DashboardStatsResponse](ctx, t, h.Stats)
	if stats.TotalFeatures != 103 || stats.ActiveFeatures != 51 || stats.TotalSegments != 101 || stats.TotalSegmentMembers != 303 {
		t.Fatalf("wrong workspace totals: %+v", stats)
	}
	other := readDashboard[dto.DashboardStatsResponse](workspace.WithKey(ctx, "other"), t, h.Stats)
	if other.TotalFeatures != 1 || other.TotalSegments != 1 || other.TotalSegmentMembers != 999 {
		t.Fatalf("wrong second workspace totals: %+v", other)
	}
}

func checkEmptyDashboard(ctx context.Context, t *testing.T, h *handler.DashboardHandler) {
	t.Helper()
	if stats := readDashboard[dto.DashboardStatsResponse](ctx, t, h.Stats); stats != (dto.DashboardStatsResponse{}) {
		t.Fatalf("expected zero stats: %+v", stats)
	}
	summary := readDashboard[dto.DashboardErrorSummaryResponse](ctx, t, h.ErrorSummary)
	if summary.Total != 0 || summary.ByType == nil || len(summary.ByType) != 0 {
		t.Fatalf("expected empty error breakdown: %+v", summary)
	}
	if items := readDashboard[[]dto.DashboardActivityItem](ctx, t, h.Activity); items == nil || len(items) != 0 {
		t.Fatalf("expected empty activity: %+v", items)
	}
}

func readDashboard[T any](ctx context.Context, t *testing.T, endpoint gin.HandlerFunc) T {
	t.Helper()
	recorder := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(recorder)
	c.Request = httptest.NewRequestWithContext(ctx, http.MethodGet, "/", nil)
	endpoint(c)
	if recorder.Code != http.StatusOK {
		t.Fatalf("unexpected dashboard response %d: %s", recorder.Code, recorder.Body)
	}
	var data T
	if err := json.Unmarshal(recorder.Body.Bytes(), &data); err != nil {
		t.Fatal(err)
	}
	return data
}

func TestDashboardQueryFailureIsNotEmptyData(t *testing.T) {
	client := newEmptyIntegrationClient(t)
	h := handler.NewDashboardHandler(NewDashboardRepo(client), nil, client, nil)
	for _, endpoint := range []gin.HandlerFunc{h.Stats, h.ErrorSummary, h.Activity} {
		recorder := httptest.NewRecorder()
		c, _ := gin.CreateTestContext(recorder)
		c.Request = httptest.NewRequest(http.MethodGet, "/", nil)
		endpoint(c)
		if recorder.Code != http.StatusInternalServerError {
			t.Fatalf("missing schema should return 500, got %d: %s", recorder.Code, recorder.Body)
		}
	}
}
