package postgres

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/rendis/feature-evaluator/internal/domain/securitypolicy"
	"github.com/rendis/feature-evaluator/internal/dto"
	"github.com/rendis/feature-evaluator/internal/handler"
	"github.com/rendis/feature-evaluator/internal/server/middleware"
	"github.com/stretchr/testify/require"
)

const securityPolicyPath = "/features/admin/system/security-policy"

func TestSecurityPolicyConcurrentEdits(t *testing.T) {
	client, ctx := newIntegrationClient(t)
	repo := NewSecurityPolicyRepo(client)
	var replicas [2]*gin.Engine
	for i := range replicas {
		svc := securitypolicy.NewService(repo, securitypolicy.ManagedPolicy{CORSOrigins: []string{"https://console.example.org"}})
		h := handler.NewSecurityPolicyHandler(svc)
		router := gin.New()
		router.GET(securityPolicyPath, h.Get)
		router.PUT(securityPolicyPath, func(c *gin.Context) {
			c.Set(middleware.CtxUserEmail, fmt.Sprintf("owner%d@example.org", i))
			h.Update(c)
		})
		replicas[i] = router
	}
	get := func(i int) dto.SecurityPolicyResponse {
		t.Helper()
		var resp dto.SecurityPolicyResponse
		require.NoError(t, json.Unmarshal(integrationRequest(ctx, t, replicas[i], http.MethodGet, securityPolicyPath, "", 200), &resp))
		return resp
	}
	put := func(body string, status int) {
		t.Helper()
		integrationRequest(ctx, t, replicas[0], http.MethodPut, securityPolicyPath, body, status)
	}

	put(`{"corsOrigins":[],"expectedUpdatedAt":"bad"}`, 400)
	put(`{"corsOrigins":[],"expectedUpdatedAt":"2026-01-01T00:00:00Z"}`, 409)
	require.Nil(t, get(0).UpdatedAt)
	first := raceSecurityPolicyUpdates(ctx, t, replicas, "0001-01-01T00:00:00Z")
	require.NotNil(t, first.UpdatedAt)
	require.Equal(t, first, get(0))
	require.Equal(t, first, get(1))

	// Force subsecond precision and a clock behind the stored version.
	_, err := client.pool.Exec(ctx, `UPDATE system_security_policies SET updated_at = '2999-01-01T00:00:00.123456Z'`)
	require.NoError(t, err)
	const version = "2999-01-01T00:00:00.123456Z"
	require.Equal(t, version, *get(0).UpdatedAt)
	second := raceSecurityPolicyUpdates(ctx, t, replicas, version)
	require.Equal(t, "2999-01-01T00:00:00.123457Z", *second.UpdatedAt)
	require.Equal(t, second, get(0))
	require.Equal(t, second, get(1))

	// Legacy clients may still clear managed origins unconditionally.
	put(`{"corsOrigins":[]}`, 200)
	cleared := get(1)
	require.Empty(t, cleared.CORSOrigins.Managed)
	require.Equal(t, []string{"https://console.example.org"}, cleared.CORSOrigins.Effective)
	require.Equal(t, "2999-01-01T00:00:00.123458Z", *cleared.UpdatedAt)
}

func raceSecurityPolicyUpdates(ctx context.Context, t *testing.T, replicas [2]*gin.Engine, version string) dto.SecurityPolicyResponse {
	t.Helper()
	type result struct {
		idx int
		rec *httptest.ResponseRecorder
	}
	start := make(chan struct{})
	results := make(chan result, len(replicas))
	for i, router := range replicas {
		go func() {
			body := fmt.Sprintf(`{"corsOrigins":["https://admin%d.example.org"],"expectedUpdatedAt":%q}`, i, version)
			req := httptest.NewRequestWithContext(ctx, http.MethodPut, securityPolicyPath, strings.NewReader(body))
			req.Header.Set("Content-Type", "application/json")
			rec := httptest.NewRecorder()
			<-start
			router.ServeHTTP(rec, req)
			results <- result{i, rec}
		}()
	}
	close(start)
	winner, loser := <-results, <-results
	if winner.rec.Code == http.StatusConflict {
		winner, loser = loser, winner
	}
	require.Equal(t, http.StatusOK, winner.rec.Code, winner.rec.Body.String())
	require.Equal(t, http.StatusConflict, loser.rec.Code, loser.rec.Body.String())
	var conflict dto.ErrorResponse
	require.NoError(t, json.Unmarshal(loser.rec.Body.Bytes(), &conflict))
	require.NotNil(t, conflict.Error)
	require.Equal(t, "error.securityPolicyConflict", conflict.Error.MessageKey)
	var saved dto.SecurityPolicyResponse
	require.NoError(t, json.Unmarshal(winner.rec.Body.Bytes(), &saved))
	require.Equal(t, fmt.Sprintf("owner%d@example.org", winner.idx), saved.UpdatedBy)
	require.Equal(t, []string{fmt.Sprintf("https://admin%d.example.org", winner.idx)}, saved.CORSOrigins.Managed)
	return saved
}
