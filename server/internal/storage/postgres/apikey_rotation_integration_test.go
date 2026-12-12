package postgres

import (
	"encoding/json"
	"net/http"
	"testing"
	"time"

	"github.com/rendis/feature-evaluator/internal/domain/apikey"
	"github.com/rendis/feature-evaluator/internal/domain/workspace"
	"github.com/stretchr/testify/require"
)

func TestAPIKeyRotationOnlyForActiveKeys(t *testing.T) {
	client, ctx := newIntegrationClient(t)
	repo := NewAPIKeyRepo(client)
	svc := apikey.NewService(repo)
	send := managementRequests(t, client)
	type issuedKey struct {
		ID        string    `json:"id"`
		Key       string    `json:"key"`
		ExpiresAt time.Time `json:"expiresAt"`
	}
	create := func(name string) issuedKey {
		t.Helper()
		response := send(http.MethodPost, "/api-keys", `{"name":"`+name+`","type":"admin","permissions":["features.read"],"expiresAt":"2099-01-01T00:00:00Z"}`)
		require.Equal(t, http.StatusCreated, response.Code)
		var key issuedKey
		require.NoError(t, json.Unmarshal(response.Body.Bytes(), &key))
		require.NotEmpty(t, key.ID)
		require.NotEmpty(t, key.Key)
		return key
	}

	active := create("active")
	response := send(http.MethodPut, "/api-keys/"+active.ID+"/rotate", "")
	require.Equal(t, http.StatusOK, response.Code)
	var rotated issuedKey
	require.NoError(t, json.Unmarshal(response.Body.Bytes(), &rotated))
	require.Equal(t, active.ID, rotated.ID)
	require.True(t, active.ExpiresAt.Equal(rotated.ExpiresAt))
	_, err := svc.Validate(ctx, active.Key)
	require.Error(t, err)
	_, err = svc.ValidateAdmin(ctx, rotated.Key, "features.read")
	require.NoError(t, err)

	revoked := create("revoked")
	require.Equal(t, http.StatusOK, send(http.MethodDelete, "/api-keys/"+revoked.ID, "").Code)
	expired := create("expired")
	deadline := time.Now().UTC().Truncate(time.Microsecond)
	_, err = client.pool.Exec(ctx, "UPDATE api_keys SET expires_at = $2 WHERE id = $1", expired.ID, deadline)
	require.NoError(t, err)
	_, err = repo.UpdateHash(ctx, expired.ID, "rejected", "rejected", deadline)
	require.Error(t, err, "rotation at the exact deadline must fail")
	for reason, key := range map[string]issuedKey{"error.apiKeyRevoked": revoked, "error.apiKeyExpired": expired} {
		rejected := send(http.MethodPut, "/api-keys/"+key.ID+"/rotate", "")
		require.Equal(t, http.StatusBadRequest, rejected.Code)
		require.Contains(t, rejected.Body.String(), reason)
		require.NotContains(t, rejected.Body.String(), `"key":`)
		_, err = repo.FindByHash(ctx, apikey.HashKey(key.Key))
		require.NoError(t, err, "rejection must not change the stored secret")
		_, err = svc.Validate(ctx, key.Key)
		require.Error(t, err, reason)
	}
}

func TestAPIKeyRotationRejectsForeignWorkspace(t *testing.T) {
	client, ctx := newIntegrationClient(t)
	send := managementRequests(t, client)
	svc := apikey.NewService(NewAPIKeyRepo(client))
	ws := &workspace.Workspace{Key: "other", Name: "Other"}
	require.NoError(t, workspace.NewService(NewWorkspaceRepo(client)).Create(ctx, ws))
	other := workspace.WithKey(ctx, ws.Key)
	perms := []string{"features.read"}
	raw, foreign, err := svc.GenerateKey(other, "foreign", apikey.KeyTypeAdmin, perms, "", "tester", perms, nil)
	require.NoError(t, err)
	require.Equal(t, http.StatusNotFound, send(http.MethodPut, "/api-keys/"+foreign.ID+"/rotate", "").Code)
	_, err = svc.Validate(other, raw)
	require.NoError(t, err)
}
