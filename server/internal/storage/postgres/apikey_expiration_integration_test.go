package postgres

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/rendis/feature-evaluator/internal/domain/apikey"
	"github.com/rendis/feature-evaluator/internal/domain/member"
	"github.com/rendis/feature-evaluator/internal/domain/workspace"
	"github.com/rendis/feature-evaluator/internal/handler"
	"github.com/rendis/feature-evaluator/internal/server/middleware"
	"github.com/stretchr/testify/require"
)

func TestAPIKeyExpirationRejectsMalformedAndPersistsDeadline(t *testing.T) {
	client, ctx := newIntegrationClient(t)
	svc := apikey.NewService(NewAPIKeyRepo(client))
	h := handler.NewAPIKeyHandler(svc)
	router := gin.New()
	router.POST("/api-keys", func(c *gin.Context) {
		c.Set(middleware.CtxUserRole, member.RoleOwner)
		c.Set(middleware.CtxUserEmail, "owner@example.test")
		h.Create(c)
	})

	create := func(expiration string) int {
		t.Helper()
		req := httptest.NewRequestWithContext(ctx, http.MethodPost, "/api-keys", strings.NewReader(`{
			"name":"integration test", "type":"admin", "permissions":["features.read"],
			"expiresAt": `+expiration+`
		}`))
		req.Header.Set("Content-Type", "application/json")
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, req)
		return rec.Code
	}

	require.Equal(t, http.StatusBadRequest, create(`"2099-01-01"`))
	require.Equal(t, http.StatusBadRequest, create(`"2020-01-01T23:59:59Z"`))
	require.Equal(t, http.StatusCreated, create(`"2099-01-01T23:59:59Z"`))
	keys, err := svc.List(ctx)
	require.NoError(t, err)
	require.Len(t, keys, 1)
	require.NotNil(t, keys[0].ExpiresAt)
	require.True(t, keys[0].ExpiresAt.Equal(time.Date(2099, 1, 1, 23, 59, 59, 0, time.UTC)))
}

func TestAPIKeyIsScopedToIssuingWorkspace(t *testing.T) {
	client, ctx := newIntegrationClient(t)
	repo := NewAPIKeyRepo(client)
	svc := apikey.NewService(repo)
	perms := []string{"features.read"}
	raw, key, err := svc.GenerateKey(ctx, "automation", apikey.KeyTypeAdmin, perms, "", "admin@example.test", perms, nil)
	require.NoError(t, err)

	own, err := svc.ValidateAdmin(ctx, raw, perms[0])
	require.NoError(t, err)
	require.Equal(t, key.ID, own.ID)
	other := workspace.WithKey(ctx, "other")
	_, err = svc.ValidateAdmin(other, raw, perms[0])
	require.Error(t, err)

	now := time.Now().UTC()
	require.NoError(t, repo.UpdateLastUsed(other, key.ID, now))
	own, err = svc.Validate(ctx, raw)
	require.NoError(t, err)
	require.Nil(t, own.LastUsedAt)
	require.NoError(t, repo.UpdateLastUsed(ctx, key.ID, now))
	own, err = svc.Validate(ctx, raw)
	require.NoError(t, err)
	require.NotNil(t, own.LastUsedAt)
}
