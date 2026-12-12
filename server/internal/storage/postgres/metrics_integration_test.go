package postgres

import (
	"context"
	"testing"
	"time"

	"github.com/rendis/feature-evaluator/internal/domain/audit"
	evalmetrics "github.com/rendis/feature-evaluator/internal/domain/metrics"
	"github.com/rendis/feature-evaluator/internal/domain/observability"
	"github.com/rendis/feature-evaluator/internal/domain/workspace"
	"github.com/stretchr/testify/require"
)

func TestMetricsTraceDrainAndCancellation(t *testing.T) {
	client, ctx := newIntegrationClient(t)
	ws := &workspace.Workspace{Key: "other", Name: "Other"}
	require.NoError(t, workspace.NewService(NewWorkspaceRepo(client)).Create(ctx, ws))
	repo := NewEvalTraceRepo(client)
	service := evalmetrics.NewObservabilityService(nil, repo, nil)
	for range 24 {
		service.Start(observability.EvaluationMeta{WorkspaceKey: "default", FeatureKey: "flag"}).Finalize("error", "FEATURE_NOT_FOUND", time.Millisecond)
	}
	service.Start(observability.EvaluationMeta{WorkspaceKey: ws.Key, FeatureKey: "flag"}).Finalize("matched_rule", "", time.Second)
	require.NoError(t, service.Stop(ctx))
	params := audit.TraceListParams{FeatureKey: "flag", Page: 1, PageSize: 50}
	traces, err := repo.List(ctx, params)
	require.NoError(t, err)
	require.Len(t, traces.Data, 24)
	require.Equal(t, "FEATURE_NOT_FOUND", traces.Data[0].ErrorCode)
	other, err := repo.List(workspace.WithKey(ctx, ws.Key), params)
	require.NoError(t, err)
	require.Len(t, other.Data, 1)
	require.Empty(t, other.Data[0].ErrorCode)

	tx, err := client.pool.Begin(ctx)
	require.NoError(t, err)
	defer func() { _ = tx.Rollback(ctx) }()
	_, err = tx.Exec(ctx, "LOCK TABLE evaluation_traces IN ACCESS EXCLUSIVE MODE")
	require.NoError(t, err)
	blocked := evalmetrics.NewObservabilityService(nil, repo, nil)
	for range 100 {
		blocked.Start(observability.EvaluationMeta{WorkspaceKey: "default", FeatureKey: "blocked"}).Finalize("error", "FAILED", time.Millisecond)
	}
	stopCtx, cancel := context.WithTimeout(ctx, 50*time.Millisecond)
	defer cancel()
	require.ErrorIs(t, blocked.Stop(stopCtx), context.DeadlineExceeded)
	require.NoError(t, tx.Rollback(ctx))
	require.NoError(t, blocked.Stop(ctx))
	traces, err = repo.List(ctx, audit.TraceListParams{FeatureKey: "blocked"})
	require.NoError(t, err)
	require.Empty(t, traces.Data)
}
