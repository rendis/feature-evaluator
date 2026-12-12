package postgres

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/rendis/feature-evaluator/internal/domain/feature"
	"github.com/rendis/feature-evaluator/internal/dto"
	"github.com/rendis/feature-evaluator/internal/engine"
	"github.com/rendis/feature-evaluator/internal/handler"
	"github.com/rendis/feature-evaluator/internal/storage/redis"
	"github.com/stretchr/testify/require"
)

func featureVersionRequests(t *testing.T) (dto.FeatureDetailResponse, func(string, string, string, int) []byte) {
	t.Helper()
	client, ctx := newIntegrationClient(t)
	key := "version_" + strings.ReplaceAll(uuid.NewString(), "-", "")
	var cache *redis.Client
	if addr := os.Getenv("REDIS_TEST_ADDR"); addr != "" {
		var err error
		cache, err = redis.NewClient(ctx, addr, "")
		require.NoError(t, err)
		t.Cleanup(func() { require.NoError(t, cache.Close()) })
		t.Cleanup(func() { require.NoError(t, cache.Del(ctx, redis.FeatureWorkspaceKey("default", key))) })
		require.NoError(t, cache.Ping(ctx))
	}
	svc := feature.NewService(redis.NewCachedFeatureRepo(NewFeatureRepo(client), cache))
	f := handler.NewFeatureHandler(svc, nil, nil, nil)
	eng, err := engine.New()
	require.NoError(t, err)
	r := handler.NewRuleHandler(svc, nil, nil, nil, nil, eng, nil)
	router := gin.New()
	router.POST("/features", f.Create)
	router.GET("/features/:key", f.Get)
	router.PUT("/features/:key", f.Update)
	router.POST("/features/:key/rules", r.Create)
	router.PUT("/features/:key/rules/reorder", r.Reorder)
	router.PUT("/features/:key/rules/:ruleId", r.Update)
	router.DELETE("/features/:key/rules/:ruleId", r.Delete)
	body := fmt.Sprintf(`{"key":%q,"name":"Original","valueType":"boolean","defaultValue":false,"accessPolicy":"public","evalCacheEnabled":true}`, key)
	var created dto.FeatureDetailResponse
	raw := integrationRequest(ctx, t, router, http.MethodPost, "/features", body, http.StatusCreated)
	require.NoError(t, json.Unmarshal(raw, &created))
	return created, func(method, path, payload string, status int) []byte {
		t.Helper()
		return integrationRequest(ctx, t, router, method, "/features/"+key+path, payload, status)
	}
}

func TestFeatureVersionHTTP(t *testing.T) {
	created, send := featureVersionRequests(t)
	var current dto.FeatureDetailResponse
	require.NoError(t, json.Unmarshal(send(http.MethodGet, "", "", http.StatusOK), &current))
	require.Equal(t, created.UpdatedAt, current.UpdatedAt)

	edit := func(name, version string, status int) []byte {
		t.Helper()
		return send(http.MethodPut, "", fmt.Sprintf(`{"name":%q,"expectedUpdatedAt":%q}`, name, version), status)
	}
	var edited dto.FeatureDetailResponse
	require.NoError(t, json.Unmarshal(edit("Saved", current.UpdatedAt, http.StatusOK), &edited))
	require.NotEqual(t, current.UpdatedAt, edited.UpdatedAt)
	require.Contains(t, string(edit("Stale", current.UpdatedAt, http.StatusConflict)), "error.featureConflict")
	require.Contains(t, string(edit("Bad", "", http.StatusBadRequest)), "error.invalidExpectedUpdatedAt")
	require.NoError(t, json.Unmarshal(send(http.MethodGet, "", "", http.StatusOK), &current))
	require.Equal(t, "Saved", current.Name)
	require.Equal(t, edited.UpdatedAt, current.UpdatedAt)
	send(http.MethodPut, "", `{"name":"Legacy"}`, http.StatusOK)
}

func TestRuleVersionHTTP(t *testing.T) {
	created, send := featureVersionRequests(t)
	const fields = `"enabled":true,"expression":"user.active == true","value":true`
	add := func(priority int) dto.RuleResponse {
		t.Helper()
		var rule dto.RuleResponse
		body := fmt.Sprintf(`{"name":"Rule","priority":%d,%s}`, priority, fields)
		require.NoError(t, json.Unmarshal(send(http.MethodPost, "/rules", body, http.StatusCreated), &rule))
		return rule
	}
	first, second := add(1), add(2)
	path := "/rules/" + first.ID
	edit := func(version string, status int) []byte {
		t.Helper()
		payload := fmt.Sprintf(`{"name":"Edited","priority":1,"expectedUpdatedAt":%q,%s}`, version, fields)
		return send(http.MethodPut, path, payload, status)
	}
	var saved dto.RuleResponse
	require.NoError(t, json.Unmarshal(edit(first.UpdatedAt, http.StatusOK), &saved))
	require.NotEqual(t, first.UpdatedAt, saved.UpdatedAt)
	require.Contains(t, string(edit(first.UpdatedAt, http.StatusConflict)), "error.ruleConflict")
	require.Contains(t, string(edit("invalid", http.StatusBadRequest)), "error.invalidExpectedUpdatedAt")
	edit("0001-01-01T00:00:00Z", http.StatusBadRequest)
	reorder := fmt.Sprintf(`{"ruleIds":[%q,%q]}`, second.ID, first.ID)
	send(http.MethodPut, "/rules/reorder", reorder, http.StatusOK)
	require.Contains(t, string(edit(saved.UpdatedAt, http.StatusConflict)), "error.ruleConflict")
	stale := fmt.Sprintf(`{"name":"Stale","expectedUpdatedAt":%q}`, created.UpdatedAt)
	require.Contains(t, string(send(http.MethodPut, "", stale, http.StatusConflict)), "error.featureConflict")

	var current dto.FeatureDetailResponse
	require.NoError(t, json.Unmarshal(send(http.MethodGet, "", "", http.StatusOK), &current))
	require.Len(t, current.Rules, 2)
	require.Equal(t, first.ID, current.Rules[1].ID)
	require.Equal(t, 2, current.Rules[1].Priority)
	require.NotEqual(t, saved.UpdatedAt, current.Rules[1].UpdatedAt)
	send(http.MethodPut, path, `{"name":"Legacy","priority":2,`+fields+`}`, http.StatusOK)
}

func TestDeleteRuleVersionHTTP(t *testing.T) {
	_, send := featureVersionRequests(t)
	const body = `{"name":"Rule","priority":1,"enabled":true,"expression":"user.active == true","value":true}`
	add := func() dto.RuleResponse {
		t.Helper()
		var rule dto.RuleResponse
		require.NoError(t, json.Unmarshal(send(http.MethodPost, "/rules", body, http.StatusCreated), &rule))
		return rule
	}
	first := add()
	path := "/rules/" + first.ID
	var current dto.RuleResponse
	require.NoError(t, json.Unmarshal(send(http.MethodPut, path, body, http.StatusOK), &current))
	require.NotEqual(t, first.UpdatedAt, current.UpdatedAt)
	remove := func(version string, status int) string {
		t.Helper()
		return string(send(http.MethodDelete, path+"?expectedUpdatedAt="+url.QueryEscape(version), "", status))
	}
	require.Contains(t, remove(first.UpdatedAt, http.StatusConflict), "error.ruleConflict")
	require.Contains(t, remove("", http.StatusBadRequest), "error.invalidExpectedUpdatedAt")
	require.Contains(t, remove("invalid", http.StatusBadRequest), "error.invalidExpectedUpdatedAt")
	require.Contains(t, string(send(http.MethodGet, "", "", http.StatusOK)), current.ID)
	remove(current.UpdatedAt, http.StatusOK)
	require.NotContains(t, string(send(http.MethodGet, "", "", http.StatusOK)), current.ID)
	remove(current.UpdatedAt, http.StatusConflict)
	send(http.MethodDelete, path, "", http.StatusNotFound)
	second := add()
	send(http.MethodDelete, "/rules/"+second.ID, "", http.StatusOK)
}

func TestRulePriorityHTTP(t *testing.T) {
	_, send := featureVersionRequests(t)
	body := func(priority int) string {
		return fmt.Sprintf(`{"name":"Rule","priority":%d,"enabled":true,"expression":"user.active == true","value":true}`, priority)
	}
	var rule dto.RuleResponse
	require.NoError(t, json.Unmarshal(send(http.MethodPost, "/rules", body(0), http.StatusCreated), &rule))
	send(http.MethodPut, "/rules/"+rule.ID, body(10000), http.StatusOK)
	for _, p := range []int{-1, 10001} {
		require.Contains(t, string(send(http.MethodPost, "/rules", body(p), http.StatusBadRequest)), "error.invalidPriority")
		require.Contains(t, string(send(http.MethodPut, "/rules/"+rule.ID, body(p), http.StatusBadRequest)), "error.invalidPriority")
	}
}
