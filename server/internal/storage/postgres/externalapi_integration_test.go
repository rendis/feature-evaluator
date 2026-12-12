package postgres

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/rendis/feature-evaluator/internal/domain/authprofile"
	"github.com/rendis/feature-evaluator/internal/domain/externalapi"
	"github.com/rendis/feature-evaluator/internal/domain/feature"
	"github.com/rendis/feature-evaluator/internal/domain/workspace"
	"github.com/rendis/feature-evaluator/internal/external"
	"github.com/rendis/feature-evaluator/internal/handler"
	"github.com/rendis/feature-evaluator/internal/secrets"
	"github.com/rendis/feature-evaluator/internal/storage/redis"
	"github.com/rendis/feature-evaluator/pkg/apierror"
	"github.com/stretchr/testify/require"
)

func integrationRequest(ctx context.Context, t *testing.T, router http.Handler, method, path, body string, status int) []byte {
	t.Helper()
	req := httptest.NewRequestWithContext(ctx, method, path, strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	resp := httptest.NewRecorder()
	router.ServeHTTP(resp, req)
	require.Equal(t, status, resp.Code, resp.Body.String())
	return resp.Body.Bytes()
}

func TestExternalAPIExpressionVariablesAndKey(t *testing.T) {
	client, ctx := newIntegrationClient(t)
	svc := externalapi.NewService(NewExternalAPIRepo(client), nil)
	h := handler.NewExternalAPIHandler(svc, nil)
	router := gin.New()
	router.POST("/apis", h.Create)
	router.GET("/apis", h.List)
	router.PUT("/apis/:key", h.Update)
	router.GET("/apis/:key", h.Get)
	const path = "/apis/eligibility"
	const payload = `{
		"key":"eligibility","name":"Eligibility","active":true,
		"request":{"method":"GET","urlTemplate":"https://example.com/check"},
		"expressionVariables":[{"name":"minimum","type":"number","required":true}],
		"responseValidation":{"mode":"both","http":{"mode":"any_2xx"},"body":{"expression":"response.body.score >= vars.minimum"}}
	}`
	integrationRequest(ctx, t, router, http.MethodPost, "/apis", payload, http.StatusCreated)
	get := func() externalapi.ExternalAPI {
		t.Helper()
		var api externalapi.ExternalAPI
		require.NoError(t, json.Unmarshal(integrationRequest(ctx, t, router, http.MethodGet, path, "", http.StatusOK), &api))
		return api
	}
	require.Equal(t, []externalapi.ExpressionVariable{{Name: "minimum", Type: externalapi.ParamTypeNumber, Required: true}}, get().ExpressionVariables)
	updated := strings.ReplaceAll(strings.ReplaceAll(payload, "minimum", "threshold"), "Eligibility", "Updated")
	integrationRequest(ctx, t, router, http.MethodPut, path, updated, http.StatusOK)
	want := []externalapi.ExpressionVariable{{Name: "threshold", Type: externalapi.ParamTypeNumber, Required: true}}
	require.Equal(t, want, get().ExpressionVariables)
	var olderClient map[string]any
	require.NoError(t, json.Unmarshal([]byte(updated), &olderClient))
	delete(olderClient, "expressionVariables")
	olderPayload, err := json.Marshal(olderClient)
	require.NoError(t, err)
	integrationRequest(ctx, t, router, http.MethodPut, path, string(olderPayload), http.StatusOK)
	require.Equal(t, want, get().ExpressionVariables)
	var list struct{ Data []externalapi.ExternalAPI }
	require.NoError(t, json.Unmarshal(integrationRequest(ctx, t, router, http.MethodGet, "/apis", "", http.StatusOK), &list))
	require.Len(t, list.Data, 1)
	require.Equal(t, want, list.Data[0].ExpressionVariables)

	features := feature.NewService(NewFeatureRepo(client))
	require.NoError(t, features.Create(ctx, &feature.Feature{
		Key: "chat", Name: "Chat", ValueType: feature.ValueTypeBoolean, DefaultValue: false, AccessPolicy: feature.AccessPolicyPublic,
	}))
	require.NoError(t, features.AddRule(ctx, "chat", &feature.Rule{
		Name: "Check", Priority: 1, Enabled: true, Expression: `externalApi("eligibility")`, Value: true,
		ExternalAPIBindings: []feature.ExternalAPIBinding{{
			ExternalAPIKey: "eligibility", FailMode: feature.FailModeOpen,
			ParamMappings: []feature.ParamMapping{{ParamName: "threshold", Mode: "literal", LiteralValue: "5"}},
		}},
	}))
	// An API change must not silently turn a working mapping into a missing required variable.
	integrationRequest(ctx, t, router, http.MethodPut, path, payload, http.StatusConflict)
	require.Equal(t, want, get().ExpressionVariables)
	rename := strings.Replace(updated, "eligibility", "other", 1)
	integrationRequest(ctx, t, router, http.MethodPut, path, rename, http.StatusConflict)
	require.Equal(t, "Updated", get().Name)
	assertConditionalSettingsUpdate(ctx, t, router, path, string(olderPayload), "error.externalAPIConflict")
}

func TestExternalAPIConcurrentUpdatesCheckVersion(t *testing.T) {
	client, ctx := newIntegrationClient(t)
	repo := NewExternalAPIRepo(client)
	svc := externalapi.NewService(repo, nil)
	initial := externalCacheFixture("https://validation.example.test")
	require.NoError(t, svc.Create(ctx, initial, nil))

	start := make(chan struct{})
	results := make(chan error, 2)
	for _, name := range []string{"first", "second"} {
		go func() {
			loaded := *initial
			loaded.Name = name
			<-start
			results <- repo.Update(ctx, initial.Key, &loaded)
		}()
	}
	close(start)
	conflicts := 0
	for range 2 {
		if err := <-results; err != nil {
			var conflict *apierror.APIError
			require.ErrorAs(t, err, &conflict)
			require.Equal(t, apierror.CodeConflict, conflict.Code)
			conflicts++
		}
	}
	require.Equal(t, 1, conflicts)
	got, err := svc.GetByKey(ctx, initial.Key)
	require.NoError(t, err)
	require.Equal(t, initial.Version+1, got.Version)
	require.Contains(t, []string{"first", "second"}, got.Name)
}

func TestExternalAPICacheSeparatesVersionsAndInstances(t *testing.T) {
	addr := os.Getenv("REDIS_TEST_ADDR")
	if addr == "" {
		t.Skip("set REDIS_TEST_ADDR to run the Redis integration test")
	}
	client, ctx := newIntegrationClient(t)
	ws := &workspace.Workspace{Key: "external_cache_" + uuid.NewString(), Name: "External cache test"}
	require.NoError(t, workspace.NewService(NewWorkspaceRepo(client)).Create(ctx, ws))
	ctx = workspace.WithKey(ctx, ws.Key)
	rdb, err := redis.NewClient(ctx, addr, "")
	require.NoError(t, err)
	t.Cleanup(func() { require.NoError(t, rdb.Close()) })
	require.NoError(t, rdb.Ping(ctx))

	t.Setenv("ALLOW_PRIVATE_URLS", "true")
	var calls atomic.Int64
	endpoint := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		calls.Add(1)
		w.WriteHeader(http.StatusNoContent)
	}))
	t.Cleanup(endpoint.Close)
	repo := NewExternalAPIRepo(client)
	svc := externalapi.NewService(repo, nil)
	caller := external.NewCaller(rdb, nil)

	initial := externalCacheFixture(endpoint.URL)
	require.NoError(t, svc.Create(ctx, initial, nil))
	assertWarmExternalAPI(ctx, t, caller, initial)
	require.EqualValues(t, 1, calls.Load())

	edit := externalCacheFixture(endpoint.URL)
	edit.Name = "Edited"
	require.NoError(t, svc.Update(ctx, initial.Key, edit, nil, false))
	updated, err := svc.GetByKey(ctx, initial.Key)
	require.NoError(t, err)
	require.Equal(t, initial.Version+1, updated.Version)
	assertWarmExternalAPI(ctx, t, caller, updated)
	require.EqualValues(t, 2, calls.Load())

	require.NoError(t, svc.Delete(ctx, initial.Key))
	recreated := externalCacheFixture(endpoint.URL)
	require.NoError(t, svc.Create(ctx, recreated, nil))
	require.Equal(t, initial.Version, recreated.Version)
	require.NotEqual(t, initial.ID, recreated.ID)
	require.Error(t, repo.Update(ctx, recreated.Key, initial))
	assertWarmExternalAPI(ctx, t, caller, recreated)
	require.EqualValues(t, 3, calls.Load())
}

func externalCacheFixture(endpoint string) *externalapi.ExternalAPI {
	return &externalapi.ExternalAPI{
		Key: "eligibility", Name: "Eligibility", Active: true,
		Request: externalapi.RequestConfig{Method: http.MethodGet, URLTemplate: endpoint},
		ResponseValidation: externalapi.ResponseValidation{
			Mode: externalapi.ValidationModeHTTPCode,
			HTTP: externalapi.HTTPValidation{Mode: externalapi.HTTPValidationModeAny2xx},
		},
	}
}

func assertWarmExternalAPI(ctx context.Context, t *testing.T, caller *external.Caller, api *externalapi.ExternalAPI) {
	t.Helper()
	binding := feature.ExternalAPIBinding{CacheEnabled: true, CacheTTL: 5}
	for _, expectedCacheHit := range []bool{false, true} {
		result, err := caller.CallExternalAPI(ctx, api, binding, nil, nil)
		require.NoError(t, err)
		require.True(t, result.Passed)
		require.Equal(t, expectedCacheHit, result.Cached)
	}
}

func TestAuthProfileEditPreservesStoredKey(t *testing.T) {
	client, ctx := newIntegrationClient(t)
	cipher, err := secrets.NewCipher(base64.StdEncoding.EncodeToString(make([]byte, 32)))
	require.NoError(t, err)
	svc := authprofile.NewService(NewAuthProfileRepo(client), cipher)
	h := handler.NewAuthProfileHandler(svc, nil, nil)
	router := gin.New()
	router.POST("/profiles", h.Create)
	router.GET("/profiles/:key", h.Get)
	router.PUT("/profiles/:key", h.Update)
	integrationRequest(ctx, t, router, http.MethodPost, "/profiles", `{
		"key":"incoming","name":"Incoming","type":"api_key","active":true,
		"config":{"name":"X-Test","location":"header"},"secretPayload":{"apiKey":"synthetic"}
	}`, http.StatusCreated)
	const update = `{
		"key":"incoming","name":"Edited","type":"api_key","active":true,
		"config":{"name":"X-Test","location":"header"},"replaceSecret":false
	}`
	resp := integrationRequest(ctx, t, router, http.MethodPut, "/profiles/incoming", update, http.StatusOK)
	require.NotContains(t, string(resp), "synthetic")
	profile, values, err := svc.Resolve(ctx, "incoming")
	require.NoError(t, err)
	require.Equal(t, "Edited", profile.Name)
	require.Equal(t, "synthetic", values["apiKey"])
	assertConditionalSettingsUpdate(ctx, t, router, "/profiles/incoming", update, "error.authProfileConflict")
}

type settingsRevision struct {
	ID      string `json:"id"`
	Version int    `json:"version"`
	Name    string `json:"name"`
}

func assertConditionalSettingsUpdate(ctx context.Context, t *testing.T, router http.Handler, path, request, conflictKey string) {
	t.Helper()
	readRevision := func(body []byte) settingsRevision {
		t.Helper()
		var revision settingsRevision
		require.NoError(t, json.Unmarshal(body, &revision))
		return revision
	}
	before := readRevision(integrationRequest(ctx, t, router, http.MethodGet, path, "", http.StatusOK))
	var payload map[string]any
	require.NoError(t, json.Unmarshal([]byte(request), &payload))
	send := func(status int) []byte {
		t.Helper()
		body, err := json.Marshal(payload)
		require.NoError(t, err)
		return integrationRequest(ctx, t, router, http.MethodPut, path, string(body), status)
	}
	payload["expectedId"], payload["expectedVersion"] = before.ID, before.Version
	payload["name"] = "Conditional edit"
	after := readRevision(send(http.StatusOK))
	require.Equal(t, settingsRevision{ID: before.ID, Version: before.Version + 1, Name: "Conditional edit"}, after)

	payload["name"] = "Stale edit"
	require.Contains(t, string(send(http.StatusConflict)), conflictKey)
	payload["expectedId"], payload["expectedVersion"] = uuid.NewString(), after.Version
	require.Contains(t, string(send(http.StatusConflict)), conflictKey)
	payload["expectedId"], payload["expectedVersion"] = after.ID, 0
	send(http.StatusBadRequest)
	payload["expectedId"], payload["expectedVersion"] = "invalid", after.Version
	send(http.StatusBadRequest)
	require.Equal(t, after, readRevision(integrationRequest(ctx, t, router, http.MethodGet, path, "", http.StatusOK)))
}

func TestExternalAPIBindingReferencesAreAtomic(t *testing.T) {
	client, ctx := newIntegrationClient(t)
	apis := externalapi.NewService(NewExternalAPIRepo(client), nil)
	api := externalCacheFixture("https://example.com/check")
	require.NoError(t, apis.Create(ctx, api, nil))
	features := feature.NewService(NewFeatureRepo(client))
	require.NoError(t, features.Create(ctx, &feature.Feature{
		Key: "chat", Name: "Chat", ValueType: feature.ValueTypeBoolean, DefaultValue: false, AccessPolicy: feature.AccessPolicyPublic,
	}))
	rule := &feature.Rule{
		Name: "Check", Priority: 1, Enabled: true, Expression: `externalApi("eligibility")`, Value: true,
		ExternalAPIBindings: []feature.ExternalAPIBinding{{ExternalAPIKey: api.Key, FailMode: feature.FailModeOpen}},
	}
	changes := []func(context.Context) error{
		func(other context.Context) error { return apis.Delete(other, api.Key) },
		func(other context.Context) error {
			otherAPI := *api
			otherAPI.Key = "renamed"
			return apis.Update(other, api.Key, &otherAPI, nil, false)
		},
	}
	require.NoError(t, client.WithinTx(ctx, func(tx context.Context) error {
		if err := features.AddRule(tx, "chat", rule); err != nil {
			return err
		}
		for _, change := range changes {
			// Use another connection and assert a database lock, not a scheduling delay.
			err := client.WithinTx(ctx, func(other context.Context) error {
				if _, err := client.db(other).Exec(other, "SET LOCAL lock_timeout='100ms'"); err != nil {
					return err
				}
				return change(other)
			})
			var pgErr *pgconn.PgError
			require.ErrorAs(t, err, &pgErr)
			require.Equal(t, "55P03", pgErr.Code)
		}
		return nil
	}))
	for _, change := range changes {
		requireConflict(t, change(ctx))
	}
	require.NoError(t, features.DeleteRule(ctx, "chat", rule.ID, nil))
	require.NoError(t, apis.Delete(ctx, api.Key))
	err := features.AddRule(ctx, "chat", rule)
	var problem *apierror.APIError
	require.ErrorAs(t, err, &problem)
	require.Equal(t, "error.externalApiNotFound", problem.MessageKey)
}

func TestExternalAPIMappingRequiredOnRuleWrite(t *testing.T) {
	client, ctx := newIntegrationClient(t)
	apis := externalapi.NewService(NewExternalAPIRepo(client), nil)
	api := externalCacheFixture("https://example.com/check")
	api.ExpressionVariables = []externalapi.ExpressionVariable{{Name: "minimum", Type: externalapi.ParamTypeNumber, Required: true}}
	require.NoError(t, apis.Create(ctx, api, nil))
	features := feature.NewService(NewFeatureRepo(client))
	require.NoError(t, features.Create(ctx, &feature.Feature{
		Key: "chat", Name: "Chat", ValueType: feature.ValueTypeBoolean, DefaultValue: false, AccessPolicy: feature.AccessPolicyPublic,
	}))
	binding := feature.ExternalAPIBinding{ExternalAPIKey: api.Key, FailMode: feature.FailModeOpen}
	rule := &feature.Rule{
		Name: "Check", Priority: 1, Enabled: true, Expression: `externalApi("eligibility")`, Value: true,
		ExternalAPIBindings: []feature.ExternalAPIBinding{binding},
	}
	var problem *apierror.APIError
	require.ErrorAs(t, features.AddRule(ctx, "chat", rule), &problem)
	require.Equal(t, "error.missingRequiredParam", problem.MessageKey)
	mapping := feature.ParamMapping{ParamName: "minimum", Mode: "input", InputPath: "user.score"}
	rule.ExternalAPIBindings[0].ParamMappings = []feature.ParamMapping{mapping}
	require.NoError(t, features.AddRule(ctx, "chat", rule))
	for _, invalid := range []feature.ExternalAPIBinding{
		binding,
		{ExternalAPIKey: api.Key, ParamMappings: []feature.ParamMapping{mapping, mapping}},
		{ExternalAPIKey: api.Key, ParamMappings: []feature.ParamMapping{{ParamName: "minimum", Mode: "input"}}},
		{ExternalAPIKey: api.Key, ParamMappings: []feature.ParamMapping{{ParamName: "minimum", Mode: "unknown"}}},
		{ExternalAPIKey: api.Key, ParamMappings: []feature.ParamMapping{mapping}, FailMode: "unknown"},
	} {
		rule.ExternalAPIBindings[0] = invalid
		require.ErrorAs(t, features.UpdateRule(ctx, "chat", rule), &problem)
		require.Equal(t, http.StatusBadRequest, problem.HTTPStatus)
	}
	got, err := features.GetByKey(ctx, "chat")
	require.NoError(t, err)
	require.Equal(t, []feature.ParamMapping{mapping}, got.Rules[0].ExternalAPIBindings[0].ParamMappings)
}
