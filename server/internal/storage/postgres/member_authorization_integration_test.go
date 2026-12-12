package postgres

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/rendis/feature-evaluator/internal/config"
	"github.com/rendis/feature-evaluator/internal/domain/apikey"
	"github.com/rendis/feature-evaluator/internal/domain/member"
	"github.com/rendis/feature-evaluator/internal/domain/workspace"
	"github.com/rendis/feature-evaluator/internal/handler"
	"github.com/rendis/feature-evaluator/internal/server/middleware"
	"github.com/stretchr/testify/require"
)

func managementRequests(t *testing.T, client *Client) func(string, string, string) *httptest.ResponseRecorder {
	t.Helper()
	validator, bearer := conversionIdentity(t)
	members := member.NewService(NewMemberRepo(client))
	keys := apikey.NewService(NewAPIKeyRepo(client))
	h := handler.NewMemberHandler(members)
	k := handler.NewAPIKeyHandler(keys)
	router := gin.New()
	router.Use(middleware.WorkspaceResolver(), middleware.RequireActiveWorkspace(workspace.NewService(NewWorkspaceRepo(client))),
		middleware.AdminAuth(config.AuthConfig{}, members, validator, keys))
	manage := middleware.RequirePermission(member.PermMembersManage)
	router.GET("/members/me", h.GetMe)
	router.POST("/members", manage, h.Create)
	router.PUT("/members/:id/role", manage, h.UpdateRole)
	router.DELETE("/members/:id", manage, h.Delete)
	router.POST("/members/:id/transfer-ownership", middleware.RequirePermission(member.PermOwnershipTransfer), h.TransferOwnership)
	router.POST("/api-keys", manage, k.Create)
	router.PUT("/api-keys/:id/rotate", manage, k.Rotate)
	router.DELETE("/api-keys/:id", manage, k.Revoke)
	return func(method, path, body string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(method, path, strings.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Authorization", bearer)
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, req)
		return rec
	}
}

func TestMemberOwnershipAuthorization(t *testing.T) {
	client, ctx := newIntegrationClient(t)
	repo := NewMemberRepo(client)
	send := managementRequests(t, client)
	require.Equal(t, http.StatusOK, send(http.MethodGet, "/members/me", "").Code)
	owner, err := repo.GetByEmail(ctx, "tester@example.test")
	require.NoError(t, err)
	require.Equal(t, member.RoleOwner, owner.Role)
	path := "/members/" + owner.ID
	require.Equal(t, http.StatusConflict, send(http.MethodDelete, path, "").Code)
	require.Equal(t, http.StatusConflict, send(http.MethodPut, path+"/role", `{"role":"admin"}`).Code)
	require.Equal(t, http.StatusBadRequest, send(http.MethodPost, path+"/transfer-ownership", `{"toMemberId":"`+owner.ID+`"}`).Code)

	const invite = `{"email":"invite@example.test","role":"viewer"}`
	require.Equal(t, http.StatusCreated, send(http.MethodPost, "/members", invite).Code)
	next, err := repo.GetByEmail(ctx, "invite@example.test")
	require.NoError(t, err)
	nextPath := "/members/" + next.ID
	require.Equal(t, http.StatusOK, send(http.MethodPut, nextPath+"/role", `{"role":"editor"}`).Code)
	require.Equal(t, http.StatusBadRequest, send(http.MethodPut, nextPath+"/role", `{"role":"unknown"}`).Code)
	require.Equal(t, http.StatusForbidden, send(http.MethodPut, nextPath+"/role", `{"role":"owner"}`).Code)
	require.Equal(t, http.StatusOK, send(http.MethodPost, path+"/transfer-ownership", `{"toMemberId":"`+next.ID+`"}`).Code)

	// The same JWT now authenticates an admin. Neither ordinary route can grant ownership.
	require.Equal(t, http.StatusForbidden, send(http.MethodPost, "/members", `{"email":"new@example.test","role":"owner"}`).Code)
	require.Equal(t, http.StatusForbidden, send(http.MethodPut, path+"/role", `{"role":"owner"}`).Code)
	require.Equal(t, http.StatusForbidden, send(http.MethodPost, nextPath+"/transfer-ownership", `{"toMemberId":"`+owner.ID+`"}`).Code)
	require.Equal(t, http.StatusConflict, send(http.MethodPut, nextPath+"/role", `{"role":"viewer"}`).Code)
	require.Equal(t, http.StatusConflict, send(http.MethodDelete, nextPath, "").Code)
	all, err := repo.List(ctx)
	require.NoError(t, err)
	require.Len(t, all, 2)
	require.Equal(t, member.RoleAdmin, all[0].Role)
	require.Equal(t, member.RoleOwner, all[1].Role)
}

func TestMemberConcurrentTransfers(t *testing.T) {
	client, ctx := newIntegrationClient(t)
	repo := NewMemberRepo(client)
	send := managementRequests(t, client)
	owner, err := member.NewService(repo).ClaimOwnership(ctx, "tester@example.test", "Owner")
	require.NoError(t, err)
	path := "/members/" + owner.ID + "/transfer-ownership"
	start := make(chan struct{})
	codes := make(chan int, 2)
	for _, email := range []string{"one@example.test", "two@example.test"} {
		target := &member.Member{Email: email, Role: member.RoleViewer}
		require.NoError(t, member.NewService(repo).Create(ctx, target))
		go func() {
			<-start
			codes <- send(http.MethodPost, path, `{"toMemberId":"`+target.ID+`"}`).Code
		}()
	}
	close(start)
	require.ElementsMatch(t, []int{http.StatusOK, http.StatusForbidden}, []int{<-codes, <-codes})
	owners, err := repo.CountByRole(ctx, member.RoleOwner)
	require.NoError(t, err)
	require.Equal(t, int64(1), owners)
	all, err := repo.List(ctx)
	require.NoError(t, err)
	for _, m := range all {
		if m.Role == member.RoleOwner {
			require.NotEqual(t, owner.ID, m.ID)
			// Simulate stale writes issued before promotion, after their initial checks.
			require.Error(t, repo.Delete(ctx, m.ID))
			require.Error(t, repo.UpdateRole(ctx, m.ID, member.RoleViewer))
		} else {
			require.Error(t, repo.TransferOwnership(ctx, owner.ID, m.ID))
		}
	}
}

func TestMemberCannotTransferAnotherOwnersRole(t *testing.T) {
	client, ctx := newIntegrationClient(t)
	repo := NewMemberRepo(client)
	svc := member.NewService(repo)
	send := managementRequests(t, client)
	_, err := svc.ClaimOwnership(ctx, "tester@example.test", "Owner")
	require.NoError(t, err)
	// Older workspaces can have multiple owners.
	other := &member.Member{Email: "other@example.test", Role: member.RoleOwner}
	require.NoError(t, repo.Create(ctx, other))
	target := &member.Member{Email: "viewer@example.test", Role: member.RoleViewer}
	require.NoError(t, svc.Create(ctx, target))
	path := "/members/" + other.ID
	require.Equal(t, http.StatusForbidden, send(http.MethodPost, path+"/transfer-ownership", `{"toMemberId":"`+target.ID+`"}`).Code)
	require.Equal(t, http.StatusForbidden, send(http.MethodDelete, path, "").Code)
	require.Equal(t, http.StatusForbidden, send(http.MethodPut, path+"/role", `{"role":"viewer"}`).Code)
	count, err := repo.CountByRole(ctx, member.RoleOwner)
	require.NoError(t, err)
	require.Equal(t, int64(2), count)
}
