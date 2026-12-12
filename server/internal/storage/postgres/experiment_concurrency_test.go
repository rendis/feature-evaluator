package postgres

import (
	"encoding/json"
	"fmt"
	"net/http"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/rendis/feature-evaluator/internal/domain/experiment"
	"github.com/rendis/feature-evaluator/internal/dto"
	"github.com/rendis/feature-evaluator/internal/handler"
	"github.com/rendis/feature-evaluator/pkg/apierror"
	"github.com/stretchr/testify/require"
)

func TestExperimentConcurrentStarts(t *testing.T) {
	client, ctx := newIntegrationClient(t)
	repos := newCacheConfigRepos(client)
	svc := repos.experimentSvc
	key := createCacheConfigFeature(ctx, t, client)
	first := createCacheConfigExperiment(ctx, t, svc, key)
	second := createCacheConfigExperiment(ctx, t, svc, key)
	require.NoError(t, svc.Start(ctx, first))
	require.NoError(t, svc.Pause(ctx, first))

	// Hold the feature row until both a resume and a draft start are waiting.
	// The disposable database belongs exclusively to this test.
	tx, err := client.pool.Begin(ctx)
	require.NoError(t, err)
	defer func() { _ = tx.Rollback(ctx) }()
	_, err = repos.featureRepo.lockFeature(withTx(ctx, tx), key, nil)
	require.NoError(t, err)
	results := make(chan error, 2)
	for _, id := range []string{first, second} {
		go func() { results <- svc.Start(ctx, id) }()
	}
	require.Eventually(t, func() bool {
		var blocked int
		err := client.pool.QueryRow(ctx, `SELECT count(*) FROM pg_stat_activity
			WHERE datname = current_database() AND wait_event_type = 'Lock'`).Scan(&blocked)
		return err == nil && blocked == 2
	}, 5*time.Second, 10*time.Millisecond)
	require.NoError(t, tx.Commit(ctx))
	success, conflict := <-results, <-results
	if success != nil {
		success, conflict = conflict, success
	}
	require.NoError(t, success)
	var apiErr *apierror.APIError
	require.ErrorAs(t, conflict, &apiErr)
	require.Equal(t, http.StatusConflict, apiErr.HTTPStatus)
	require.Equal(t, "error.experimentAlreadyRunning", apiErr.MessageKey)
	items, err := svc.List(ctx)
	require.NoError(t, err)
	require.Len(t, items, 2)
	require.NotEqual(t, items[0].Status == experiment.StatusRunning, items[1].Status == experiment.StatusRunning)
}

func TestExperimentDraftVersions(t *testing.T) {
	client, ctx := newIntegrationClient(t)
	repos := newCacheConfigRepos(client)
	key := createCacheConfigFeature(ctx, t, client)
	h := handler.NewExperimentHandler(repos.experimentSvc, nil)
	router := gin.New()
	router.POST("/experiments", h.Create)
	router.PUT("/experiments/:id", h.Update)
	const variants = `"variants":[{"key":"a","weight":50,"value":false},{"key":"b","weight":50,"value":true}]`
	body := fmt.Sprintf(`{"featureKey":%q,"name":"First",%s}`, key, variants)
	var created dto.ExperimentResponse
	require.NoError(t, json.Unmarshal(integrationRequest(ctx, t, router, "POST", "/experiments", body, 201), &created))
	put := func(expected string, status int) []byte {
		t.Helper()
		if expected != "" {
			expected = fmt.Sprintf(`,"expectedUpdatedAt":%q`, expected)
		}
		payload := fmt.Sprintf(`{"name":"Edited",%s%s}`, variants, expected)
		return integrationRequest(ctx, t, router, "PUT", "/experiments/"+created.ID, payload, status)
	}

	require.NotEmpty(t, created.UpdatedAt)
	put("invalid", 400)
	var edited dto.ExperimentResponse
	require.NoError(t, json.Unmarshal(put(created.UpdatedAt, 200), &edited))
	require.NotEqual(t, created.UpdatedAt, edited.UpdatedAt)
	require.Contains(t, string(put(created.UpdatedAt, 409)), "error.experimentConflict")
	require.Equal(t, created.FeatureKey, edited.FeatureKey)
	put(edited.UpdatedAt, 200)
	put("", 200)

	// Even an unversioned editor cannot write a draft over a transition
	// committed between its own read and write.
	draft, err := repos.experimentSvc.GetByID(ctx, created.ID)
	require.NoError(t, err)
	require.NoError(t, repos.experimentSvc.Start(ctx, created.ID))
	var conflict *apierror.APIError
	require.ErrorAs(t, repos.experimentRepo.Update(ctx, draft), &conflict)
	require.Equal(t, http.StatusConflict, conflict.HTTPStatus)
	require.Contains(t, string(put(draft.UpdatedAt.Format(time.RFC3339Nano), 409)), "error.experimentConflict")
	stored, err := repos.experimentSvc.GetByID(ctx, created.ID)
	require.NoError(t, err)
	require.Equal(t, experiment.StatusRunning, stored.Status)
}
