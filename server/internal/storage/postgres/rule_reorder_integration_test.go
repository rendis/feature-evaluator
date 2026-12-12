package postgres

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/rendis/feature-evaluator/internal/domain/feature"
	"github.com/rendis/feature-evaluator/internal/handler"
	"github.com/stretchr/testify/require"
)

func TestFeatureReorderRejectsStaleFeatureVersion(t *testing.T) {
	client, ctx := newIntegrationClient(t)
	svc := feature.NewService(NewFeatureRepo(client))
	key := createCacheConfigFeature(ctx, t, client)
	require.NoError(t, svc.AddRule(ctx, key, &feature.Rule{
		Name: "Second rule", Priority: 2, Enabled: true, Expression: "true", Value: true,
	}))
	load := func() *feature.Feature {
		t.Helper()
		snapshot, err := svc.GetByKey(ctx, key)
		require.NoError(t, err)
		require.Len(t, snapshot.Rules, 2)
		return snapshot
	}
	initial := load()
	original := []string{initial.Rules[0].ID, initial.Rules[1].ID}
	reordered := []string{original[1], original[0]}
	path := "/admin/features/" + key + "/rules/reorder"

	h := handler.NewRuleHandler(svc, nil, nil, nil, nil, nil, nil)
	router := gin.New()
	router.PUT("/admin/features/:key/rules/reorder", h.Reorder)
	put := func(ids []string, expected string, status int) []byte {
		t.Helper()
		payload := map[string]any{"ruleIds": ids}
		if expected != "" {
			payload["expectedUpdatedAt"] = expected
		}
		body, err := json.Marshal(payload)
		require.NoError(t, err)
		return integrationRequest(ctx, t, router, http.MethodPut, path, string(body), status)
	}
	assertOrder := func(snapshot *feature.Feature, order []string) {
		t.Helper()
		for i, id := range order {
			require.Equal(t, id, snapshot.Rules[i].ID)
			require.Equal(t, i+1, snapshot.Rules[i].Priority)
		}
	}

	firstSave := func(txCtx context.Context) error {
		return svc.ReorderRules(txCtx, key, reordered, &initial.UpdatedAt)
	}
	staleBody, err := json.Marshal(map[string]any{
		"ruleIds": original, "expectedUpdatedAt": initial.UpdatedAt.Format(time.RFC3339Nano),
	})
	require.NoError(t, err)
	stale := httptest.NewRequestWithContext(ctx, http.MethodPut, path, bytes.NewReader(staleBody))
	stale.Header.Set("Content-Type", "application/json")
	conflict := reorderAfterPendingWrite(t, client, router, stale, firstSave)
	require.Equal(t, http.StatusConflict, conflict.Code, conflict.Body.String())
	require.Contains(t, conflict.Body.String(), "error.ruleConflict")

	fresh := load()
	require.True(t, fresh.UpdatedAt.After(initial.UpdatedAt))
	assertOrder(fresh, reordered)

	invalid := put(original, "bad-version", http.StatusBadRequest)
	require.Contains(t, string(invalid), "error.invalidExpectedUpdatedAt")
	assertOrder(load(), reordered)
	require.True(t, load().UpdatedAt.Equal(fresh.UpdatedAt))
	put(original, fresh.UpdatedAt.Format(time.RFC3339Nano), http.StatusOK)
	assertOrder(load(), original)
	put(reordered, "", http.StatusOK)
	assertOrder(load(), reordered)
}

// Hold the new order uncommitted until the stale request waits on the feature row.
func reorderAfterPendingWrite(
	t *testing.T, client *Client, router http.Handler, staged *http.Request, first func(context.Context) error,
) *httptest.ResponseRecorder {
	t.Helper()
	ctx, cancel := context.WithTimeout(staged.Context(), 10*time.Second)
	defer cancel()
	tx, err := client.pool.Begin(ctx)
	require.NoError(t, err)
	defer func() { _ = tx.Rollback(context.Background()) }()
	require.NoError(t, first(withTx(ctx, tx)))

	response := httptest.NewRecorder()
	done := make(chan struct{})
	go func() {
		defer close(done)
		router.ServeHTTP(response, staged.WithContext(ctx))
	}()
	require.Eventually(t, func() bool {
		var waiting bool
		err := client.pool.QueryRow(ctx, `
			SELECT EXISTS (
				SELECT 1 FROM pg_stat_activity
				WHERE datname = current_database() AND $1 = ANY (pg_blocking_pids(pid))
			)
		`, tx.Conn().PgConn().PID()).Scan(&waiting)
		return err == nil && waiting
	}, 5*time.Second, 10*time.Millisecond)
	require.NoError(t, tx.Commit(ctx))
	select {
	case <-done:
		return response
	case <-ctx.Done():
		t.Fatal("stale reorder did not finish")
		return nil
	}
}
