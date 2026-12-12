package postgres

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/rendis/feature-evaluator/internal/domain/member"
	"github.com/rendis/feature-evaluator/internal/domain/workspace"
	"github.com/rendis/feature-evaluator/internal/handler"
	"github.com/rendis/feature-evaluator/internal/server/middleware"
	"github.com/stretchr/testify/require"
)

func TestWorkspaceAccessFiltersMembershipAndProtectsTargets(t *testing.T) {
	client, ctx := newIntegrationClient(t)
	workspaces := workspace.NewService(NewWorkspaceRepo(client))
	members := member.NewService(NewMemberRepo(client))
	ownerEmail, inviteeEmail := "owner@example.test", "invitee@example.test"
	h := handler.NewWorkspaceHandler(workspaces, members, client)
	send := workspaceAccessRequests(ctx, t, h)
	list := func(email string) []workspace.Workspace {
		t.Helper()
		response := send(http.MethodGet, "/workspaces?includeArchived=true", email, "default", "", http.StatusOK)
		var decoded handler.WorkspaceListResponse
		require.NoError(t, json.Unmarshal(response.Body.Bytes(), &decoded))
		return decoded.Data
	}

	fresh := list(ownerEmail)
	require.Len(t, fresh, 1)
	require.True(t, fresh[0].BootstrapAvailable)
	count, err := NewMemberRepo(client).CountAll(ctx)
	require.NoError(t, err)
	require.Zero(t, count, "discovering a workspace must not assign a role")
	_, err = members.ClaimOwnership(ctx, ownerEmail, "Owner")
	require.NoError(t, err)

	send(http.MethodPost, "/workspaces", ownerEmail, "default", `{"key":"team","name":"Team"}`, http.StatusCreated)
	teamCtx := workspace.WithKey(ctx, "team")
	owner, err := members.GetByEmail(teamCtx, ownerEmail)
	require.NoError(t, err)
	require.Equal(t, member.RoleOwner, owner.Role)
	require.NoError(t, members.Create(teamCtx, &member.Member{Email: inviteeEmail, Role: member.RoleViewer}))

	invited := list(inviteeEmail)
	require.Len(t, invited, 1)
	require.Equal(t, "team", invited[0].Key)
	require.Equal(t, "viewer", invited[0].MembershipRole)
	send(http.MethodGet, "/workspaces/default", inviteeEmail, "team", "", http.StatusNotFound)
	send(http.MethodPost, "/workspaces/team/archive", inviteeEmail, "team", "", http.StatusForbidden)
	send(http.MethodPost, "/workspaces/team/archive", ownerEmail, "default", "", http.StatusOK)
	require.NotNil(t, list(inviteeEmail)[0].ArchivedAt)
	send(http.MethodPost, "/workspaces/team/restore", inviteeEmail, "team", "", http.StatusForbidden)
	send(http.MethodPost, "/workspaces/team/restore", ownerEmail, "default", "", http.StatusOK)
	require.Nil(t, list(inviteeEmail)[0].ArchivedAt)

	require.NoError(t, workspaces.Create(ctx, &workspace.Workspace{Key: "legacy", Name: "Legacy", CreatedBy: ownerEmail}))
	send(http.MethodGet, "/workspaces/legacy", inviteeEmail, "team", "", http.StatusNotFound)
	legacyCtx := workspace.WithKey(ctx, "legacy")
	_, err = members.ClaimOwnership(legacyCtx, inviteeEmail, "")
	require.Error(t, err)
	_, err = members.ClaimOwnership(legacyCtx, ownerEmail, "")
	require.NoError(t, err)
}

func TestWorkspaceBootstrapRollsBackIfOwnerCannotBeStored(t *testing.T) {
	client, ctx := newIntegrationClient(t)
	workspaces := workspace.NewService(NewWorkspaceRepo(client))
	members := member.NewService(NewMemberRepo(client))
	_, err := client.db(ctx).Exec(ctx, `DELETE FROM workspaces WHERE key = 'default'`)
	require.NoError(t, err)
	_, err = client.db(ctx).Exec(ctx, `ALTER TABLE members ADD CHECK (workspace_key <> 'would_fail')`)
	require.NoError(t, err)
	send := workspaceAccessRequests(ctx, t, handler.NewWorkspaceHandler(workspaces, members, client))
	const email = "first@example.test"
	response := send(http.MethodGet, "/workspaces", email, "default", "", http.StatusOK)
	var access handler.WorkspaceListResponse
	require.NoError(t, json.Unmarshal(response.Body.Bytes(), &access))
	require.True(t, access.CanBootstrap)
	require.Empty(t, access.Data)

	send(http.MethodPost, "/workspaces", email, "default", `{"key":"would_fail","name":"Would fail"}`, http.StatusInternalServerError)
	empty, err := workspaces.IsEmpty(ctx, false)
	require.NoError(t, err)
	require.True(t, empty)
	send(http.MethodPost, "/workspaces", email, "default", `{"key":"first","name":"First"}`, http.StatusCreated)
	owner, err := members.GetByEmail(workspace.WithKey(ctx, "first"), email)
	require.NoError(t, err)
	require.Equal(t, member.RoleOwner, owner.Role)
}

func workspaceAccessRequests(ctx context.Context, t *testing.T, h *handler.WorkspaceHandler) func(string, string, string, string, string, int) *httptest.ResponseRecorder {
	t.Helper()
	router := gin.New()
	router.Use(middleware.WorkspaceResolver())
	router.Use(func(c *gin.Context) { c.Set(middleware.CtxUserEmail, c.GetHeader("Test-Email")) })
	router.GET("/workspaces", h.List)
	router.GET("/workspaces/:key", h.Get)
	router.POST("/workspaces", h.Create)
	router.PUT("/workspaces/:key", h.Update)
	router.POST("/workspaces/:key/archive", h.Archive)
	router.POST("/workspaces/:key/restore", h.Restore)

	return func(method, path, email, key, body string, status int) *httptest.ResponseRecorder {
		t.Helper()
		req := httptest.NewRequestWithContext(ctx, method, path, strings.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Test-Email", email)
		req.Header.Set("X-Workspace", key)
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, req)
		require.Equal(t, status, rec.Code, rec.Body.String())
		return rec
	}
}

func TestWorkspaceEditsPreserveMetadataAndRejectStaleVersion(t *testing.T) {
	client, ctx := newIntegrationClient(t)
	workspaces := workspace.NewService(NewWorkspaceRepo(client))
	members := member.NewService(NewMemberRepo(client))
	const owner = "owner@example.test"
	const viewer = "viewer@example.test"
	_, err := members.ClaimOwnership(ctx, owner, "Owner")
	require.NoError(t, err)
	require.NoError(t, members.Create(ctx, &member.Member{Email: viewer, Role: member.RoleViewer}))
	_, err = client.db(ctx).Exec(ctx, `UPDATE workspaces SET metadata='{"externalId":9007199254740993}' WHERE key='default'`)
	require.NoError(t, err)
	send := workspaceAccessRequests(ctx, t, handler.NewWorkspaceHandler(workspaces, members, client))
	const path = "/workspaces/default"
	original, err := workspaces.GetByKey(ctx, "default")
	require.NoError(t, err)
	body, err := json.Marshal(map[string]any{"name": "Edited", "description": "Owner only", "expectedUpdatedAt": original.UpdatedAt})
	require.NoError(t, err)
	send(http.MethodPut, path, viewer, "default", string(body), http.StatusForbidden)
	send(http.MethodPut, path, owner, "default", `{"name":"Invalid","expectedUpdatedAt":"broken"}`, http.StatusBadRequest)
	send(http.MethodPut, path, owner, "default", string(body), http.StatusOK)
	conflict := send(http.MethodPut, path, owner, "default", string(body), http.StatusConflict)
	require.Contains(t, conflict.Body.String(), "error.workspaceVersionConflict")
	current, err := workspaces.GetByKey(ctx, "default")
	require.NoError(t, err)
	require.Equal(t, "Edited", current.Name)
	require.True(t, current.UpdatedAt.After(original.UpdatedAt))
	send(http.MethodPut, path, owner, "default", `{"name":"Legacy client"}`, http.StatusOK)
	var id string
	require.NoError(t, client.db(ctx).QueryRow(ctx, `SELECT metadata->>'externalId' FROM workspaces WHERE key='default'`).Scan(&id))
	require.Equal(t, "9007199254740993", id)
}
