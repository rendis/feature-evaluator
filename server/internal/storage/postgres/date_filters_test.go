package postgres

import (
	"math"
	"strings"
	"testing"
	"time"

	"github.com/rendis/feature-evaluator/internal/domain/audit"
	"github.com/rendis/feature-evaluator/internal/domain/changelog"
	"github.com/rendis/feature-evaluator/pkg/apierror"
	"github.com/stretchr/testify/require"
)

func TestActivityDateRange(t *testing.T) {
	db, ctx := newIntegrationClient(t)
	changes, failures, traces := NewChangelogRepo(db), NewEvalErrorRepo(db), NewEvalTraceRepo(db)
	const day = "2026-04-05"
	start, err := time.Parse(time.DateOnly, day)
	require.NoError(t, err)
	end := start.Add(24 * time.Hour)
	for _, at := range []time.Time{start.Add(-time.Microsecond), start, end.Add(-time.Microsecond), end} {
		require.NoError(t, changes.Create(ctx, &changelog.ChangeEntry{
			EntityType: changelog.EntityExperiment, EntityKey: "ab", Action: changelog.ActionUpdate, Actor: "review", ActorType: changelog.ActorUser, CreatedAt: at,
		}))
		require.NoError(t, failures.Create(ctx, &audit.EvalError{FeatureKey: "chat", TenantID: "A", ErrorType: audit.ErrorTypeExpression, CreatedAt: at}))
		require.NoError(t, traces.Create(ctx, &audit.EvalTrace{FeatureKey: "chat", RequestID: "trace_123", CreatedAt: at}))
	}

	result, err := changes.ListByEntity(ctx, "experiment", "ab", changelog.ListParams{From: day, To: day, Actor: "review", Action: "update", Page: 1, PageSize: 20})
	require.NoError(t, err)
	require.Len(t, result.Data, 2)
	require.True(t, result.Data[0].CreatedAt.Equal(end.Add(-time.Microsecond)))
	require.True(t, result.Data[1].CreatedAt.Equal(start))

	errors, err := failures.List(ctx, audit.ListParams{From: "2026-04-04T21:00:00-03:00", To: "2026-04-05T00:00:00Z", FeatureKey: "chat", TenantID: "A", Page: 1, PageSize: 25})
	require.NoError(t, err)
	require.Len(t, errors.Data, 1)
	require.True(t, errors.Data[0].CreatedAt.Equal(start))

	usedRedis := false
	page, err := traces.List(ctx, audit.TraceListParams{From: day, To: day, Search: "123", UsedRedis: &usedRedis, FeatureKey: "chat", Page: 2, PageSize: 1})
	require.NoError(t, err)
	require.EqualValues(t, 2, page.Total)
	require.Len(t, page.Data, 1)
	require.True(t, page.Data[0].CreatedAt.Equal(start))
}

func TestActivityDateRangeRejectsMalformedFilters(t *testing.T) {
	for _, pair := range [][2]string{{"2025-02-29", ""}, {"", "2026-01-02 16:00:00"}, {"2026-01-03", "2026-01-02"}} {
		_, err := newActivityFilter(t.Context(), pair[0], pair[1])
		var invalid *apierror.APIError
		require.ErrorAs(t, err, &invalid)
		require.Equal(t, 400, invalid.HTTPStatus)
		require.Equal(t, "error.invalidDateRange", invalid.MessageKey)
	}
}

func TestListInputBounds(t *testing.T) {
	require.Equal(t, 0, pageOffset(1, 20))
	require.Equal(t, 40, pageOffset(3, 20))
	require.Greater(t, pageOffset(math.MaxInt, 100), math.MaxInt-100)
	prefix := strings.Repeat("s", 199)
	require.Equal(t, prefix, sanitizeSearch(prefix+"á"))
}
