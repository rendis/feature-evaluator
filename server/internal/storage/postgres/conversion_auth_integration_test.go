package postgres

import (
	"context"
	"crypto"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"math/big"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/rendis/feature-evaluator/internal/config"
	"github.com/rendis/feature-evaluator/internal/domain/apikey"
	"github.com/rendis/feature-evaluator/internal/domain/experiment"
	"github.com/rendis/feature-evaluator/internal/domain/member"
	"github.com/rendis/feature-evaluator/internal/domain/workspace"
	"github.com/rendis/feature-evaluator/internal/handler"
	"github.com/rendis/feature-evaluator/internal/server/middleware"
	"github.com/stretchr/testify/require"
)

func TestConversionRouteAuthorization(t *testing.T) {
	client, ctx := newIntegrationClient(t)
	id := seedConversionExperiment(ctx, t, client)
	validator, bearer := conversionIdentity(t)
	router := conversionRoute(client, config.AuthConfig{}, validator)
	keys := apikey.NewService(NewAPIKeyRepo(client))
	issue := func(ws string, permission member.Permission) (string, *apikey.APIKey) {
		t.Helper()
		permissions := []string{string(permission)}
		raw, key, err := keys.GenerateKey(workspace.WithKey(ctx, ws), "test", apikey.KeyTypeAdmin, permissions, "", "tester", permissions, nil)
		require.NoError(t, err)
		return raw, key
	}
	writeKey, key := issue("default", member.PermExperimentsWrite)
	readKey, _ := issue("default", member.PermExperimentsRead)
	otherKey, _ := issue("other", member.PermExperimentsWrite)
	revokedKey, revoked := issue("default", member.PermExperimentsWrite)
	require.NoError(t, keys.Revoke(ctx, revoked.ID))

	for _, tc := range []struct {
		name, ws, auth, apiKey string
		status                 int
	}{
		{"missing credentials", "default", "", "", http.StatusUnauthorized},
		{"invalid bearer", "default", "Bearer invalid", "", http.StatusUnauthorized},
		{"revoked", "default", "", revokedKey, http.StatusUnauthorized},
		{"read only", "default", "", readKey, http.StatusForbidden},
		{"foreign key", "default", "", otherKey, http.StatusUnauthorized},
		{"foreign experiment", "other", "", otherKey, http.StatusNotFound},
		{"nonmember", "default", bearer, "", http.StatusForbidden},
	} {
		t.Run(tc.name, func(t *testing.T) {
			postConversion(t, router, id, tc.ws, tc.auth, tc.apiKey, tc.status)
		})
	}
	requireConversionRows(ctx, t, client, 0)
	var members int
	require.NoError(t, client.pool.QueryRow(ctx, "SELECT COUNT(*) FROM members").Scan(&members))
	require.Zero(t, members, "conversion must not bootstrap a workspace")

	postConversion(t, router, id, "", "", writeKey, http.StatusCreated)
	require.Eventually(t, func() bool {
		var used bool
		err := client.pool.QueryRow(ctx, "SELECT last_used_at IS NOT NULL FROM api_keys WHERE id = $1", key.ID).Scan(&used)
		return err == nil && used
	}, 2*time.Second, 10*time.Millisecond)
	requireConversionRows(ctx, t, client, 1)

	_, err := client.pool.Exec(ctx, `INSERT INTO members (id,workspace_key,email,role,created_at,updated_at)
		VALUES (gen_random_uuid(),'default','tester@example.test','viewer',NOW(),NOW())`)
	require.NoError(t, err)
	postConversion(t, router, id, "default", bearer, "", http.StatusForbidden)
	_, err = client.pool.Exec(ctx, "UPDATE members SET role='editor' WHERE workspace_key='default'")
	require.NoError(t, err)
	postConversion(t, router, id, "default", bearer, "", http.StatusCreated)
	postConversion(t, router, id, "other", bearer, "", http.StatusForbidden)
	requireConversionRows(ctx, t, client, 2)
}

func TestConversionRouteDevelopmentRole(t *testing.T) {
	client, ctx := newIntegrationClient(t)
	id := seedConversionExperiment(ctx, t, client)
	for role, want := range map[string]int{"owner": http.StatusCreated, "viewer": http.StatusForbidden} {
		cfg := config.AuthConfig{Disabled: true, DevUserRole: role}
		postConversion(t, conversionRoute(client, cfg, nil), id, "", "", "", want)
	}
	requireConversionRows(ctx, t, client, 1)
}

func conversionRoute(client *Client, cfg config.AuthConfig, validator *middleware.JWTValidator) *gin.Engine {
	svc := experiment.NewService(NewExperimentRepo(client), NewExposureRepo(client), NewConversionRepo(client), nil, nil)
	router := gin.New()
	router.Use(middleware.RequestID(), middleware.WorkspaceResolver())
	router.POST("/features/eval/conversions",
		middleware.RequireActiveWorkspace(workspace.NewService(NewWorkspaceRepo(client))),
		middleware.ConversionAuth(cfg, member.NewService(NewMemberRepo(client)), validator, apikey.NewService(NewAPIKeyRepo(client))),
		middleware.RequirePermission(member.PermExperimentsWrite),
		handler.NewExperimentHandler(svc, nil).RecordConversion,
	)
	return router
}

func postConversion(t *testing.T, router *gin.Engine, id, ws, auth, key string, status int) {
	t.Helper()
	body := fmt.Sprintf(`{"experimentId":%q,"userId":"tester","metricKey":"signup","value":1}`, id)
	req := httptest.NewRequest(http.MethodPost, "/features/eval/conversions", strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Workspace", ws)
	req.Header.Set("Authorization", auth)
	req.Header.Set("X-Api-Key", key)
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, req)
	require.Equal(t, status, rec.Code)
	if status == http.StatusCreated {
		require.JSONEq(t, `{"message":"conversion recorded"}`, rec.Body.String())
	}
}

func seedConversionExperiment(ctx context.Context, t *testing.T, client *Client) string {
	t.Helper()
	_, err := client.pool.Exec(ctx, `
		INSERT INTO workspaces (id, key, name, created_at, updated_at)
		VALUES (gen_random_uuid(), 'other', 'Other', NOW(), NOW());
		INSERT INTO features (id,workspace_key,key,name,value_type,default_value,created_at,updated_at)
		VALUES (gen_random_uuid(),'default','test','Test','boolean','false',NOW(),NOW());
		INSERT INTO experiments (id,workspace_key,feature_id,name,variants,metrics,status,created_at,updated_at)
		SELECT gen_random_uuid(),workspace_key,id,'Test','[]','[{"key":"signup"}]','running',NOW(),NOW() FROM features;
		INSERT INTO experiment_exposures (id,workspace_key,feature_id,experiment_id,user_id,variant_key,created_at)
		SELECT gen_random_uuid(),workspace_key,feature_id,id,'tester','control',NOW() FROM experiments;
	`)
	require.NoError(t, err)
	var id string
	require.NoError(t, client.pool.QueryRow(ctx, "SELECT id FROM experiments").Scan(&id))
	return id
}

func requireConversionRows(ctx context.Context, t *testing.T, client *Client, want int) {
	t.Helper()
	var count int
	require.NoError(t, client.pool.QueryRow(ctx, "SELECT COUNT(*) FROM experiment_conversions").Scan(&count))
	require.Equal(t, want, count)
}

func conversionIdentity(t *testing.T) (*middleware.JWTValidator, string) {
	t.Helper()
	key, err := rsa.GenerateKey(rand.Reader, 2048)
	require.NoError(t, err)
	encode := base64.RawURLEncoding.EncodeToString
	mux := http.NewServeMux()
	mux.HandleFunc("/.well-known/openid-configuration", func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewEncoder(w).Encode(map[string]string{"jwks_uri": "http://" + r.Host + "/keys"})
	})
	mux.HandleFunc("/keys", func(w http.ResponseWriter, _ *http.Request) {
		_ = json.NewEncoder(w).Encode(map[string]any{"keys": []map[string]string{{
			"kty": "RSA", "kid": "test", "n": encode(key.N.Bytes()), "e": encode(big.NewInt(int64(key.E)).Bytes()),
		}}})
	})
	issuer := httptest.NewServer(mux)
	t.Cleanup(issuer.Close)
	claims, err := json.Marshal(map[string]any{
		"iss": issuer.URL, "aud": "test", "sub": "tester", "email": "tester@example.test", "exp": time.Now().Add(time.Minute).Unix(),
	})
	require.NoError(t, err)
	content := encode([]byte(`{"kid":"test","alg":"RS256"}`)) + "." + encode(claims)
	digest := sha256.Sum256([]byte(content))
	signature, err := rsa.SignPKCS1v15(rand.Reader, key, crypto.SHA256, digest[:])
	require.NoError(t, err)
	return middleware.NewJWTValidator(issuer.URL, "test"), "Bearer " + content + "." + encode(signature)
}
