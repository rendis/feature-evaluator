package handler

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"

	featuredomain "github.com/rendis/feature-evaluator/internal/domain/feature"
	"github.com/rendis/feature-evaluator/internal/domain/segment"
	"github.com/rendis/feature-evaluator/internal/dto"
	"github.com/rendis/feature-evaluator/internal/engine"
	"github.com/rendis/feature-evaluator/internal/server/middleware"
)

type mockRuleHandlerRepo struct {
	authProfileKey string
	valueType      featuredomain.ValueType
	addedRule      *featuredomain.Rule
	updatedRule    *featuredomain.Rule
}

func (m *mockRuleHandlerRepo) Create(_ context.Context, _ *featuredomain.Feature) error { return nil }
func (m *mockRuleHandlerRepo) GetByKey(_ context.Context, _ string) (*featuredomain.Feature, error) {
	return &featuredomain.Feature{
		Key:            "feature-a",
		ValueType:      m.valueType,
		AuthProfileKey: m.authProfileKey,
		Rules: []featuredomain.Rule{
			{
				ID:   "rule-123",
				Name: "Existing",
			},
		},
	}, nil
}
func (m *mockRuleHandlerRepo) Update(_ context.Context, _ *featuredomain.Feature) error { return nil }
func (m *mockRuleHandlerRepo) Delete(_ context.Context, _ string) error                 { return nil }
func (m *mockRuleHandlerRepo) List(_ context.Context, _ featuredomain.ListParams) (*featuredomain.ListResult, error) {
	return nil, nil
}
func (m *mockRuleHandlerRepo) ListEnabled(_ context.Context) ([]featuredomain.Feature, error) {
	return nil, nil
}
func (m *mockRuleHandlerRepo) Toggle(_ context.Context, _ string, _ bool, _ string) error { return nil }

func (m *mockRuleHandlerRepo) AddRule(_ context.Context, _ string, rule *featuredomain.Rule) error {
	cloned := *rule
	m.addedRule = &cloned
	return nil
}

func (m *mockRuleHandlerRepo) UpdateRule(_ context.Context, _ string, rule *featuredomain.Rule) error {
	cloned := *rule
	m.updatedRule = &cloned
	return nil
}

func (m *mockRuleHandlerRepo) DeleteRule(_ context.Context, _, _ string, _ *time.Time) error {
	return nil
}
func (m *mockRuleHandlerRepo) ReorderRules(_ context.Context, _ string, _ []string, _ *time.Time) error {
	return nil
}

func TestRuleHandlerCreate_WithoutScope(t *testing.T) {
	t.Parallel()

	gin.SetMode(gin.TestMode)

	eng, err := engine.New()
	if err != nil {
		t.Fatalf("engine.New() error = %v", err)
	}

	repo := &mockRuleHandlerRepo{valueType: featuredomain.ValueTypeBoolean}
	handler := NewRuleHandler(featuredomain.NewService(repo), nil, nil, nil, nil, eng, nil)
	router := gin.New()
	router.POST("/features/:key/rules", handler.Create)

	req := httptest.NewRequest(
		http.MethodPost,
		"/features/feature-a/rules",
		strings.NewReader(`{"name":"Rule A","priority":1,"enabled":true,"expression":"authenticated == true","value":true}`),
	)
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()

	router.ServeHTTP(rec, req)

	if rec.Code != http.StatusCreated {
		t.Fatalf("status = %d, want %d, body = %s", rec.Code, http.StatusCreated, rec.Body.String())
	}
	if repo.addedRule == nil {
		t.Fatal("expected repo.AddRule to be called")
	}
	if repo.addedRule.Name != "Rule A" {
		t.Fatalf("added rule name = %q, want %q", repo.addedRule.Name, "Rule A")
	}
	if strings.Contains(rec.Body.String(), `"scope"`) {
		t.Fatalf("response body should not include scope: %s", rec.Body.String())
	}
}

func TestRuleHandlerUpdate_WithoutScope(t *testing.T) {
	t.Parallel()

	gin.SetMode(gin.TestMode)

	eng, err := engine.New()
	if err != nil {
		t.Fatalf("engine.New() error = %v", err)
	}

	repo := &mockRuleHandlerRepo{valueType: featuredomain.ValueTypeString}
	handler := NewRuleHandler(featuredomain.NewService(repo), nil, nil, nil, nil, eng, nil)
	router := gin.New()
	router.PUT("/features/:key/rules/:ruleId", handler.Update)

	req := httptest.NewRequest(
		http.MethodPut,
		"/features/feature-a/rules/rule-123",
		strings.NewReader(`{"name":"Rule B","priority":2,"enabled":true,"expression":"authenticated == true","value":"on"}`),
	)
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()

	router.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want %d, body = %s", rec.Code, http.StatusOK, rec.Body.String())
	}
	if repo.updatedRule == nil {
		t.Fatal("expected repo.UpdateRule to be called")
	}
	if repo.updatedRule.ID != "rule-123" {
		t.Fatalf("updated rule id = %q, want %q", repo.updatedRule.ID, "rule-123")
	}
	if strings.Contains(rec.Body.String(), `"scope"`) {
		t.Fatalf("response body should not include scope: %s", rec.Body.String())
	}
}

func TestRuleHandlerCreate_PersistsServerOwnedBuilderMetadata(t *testing.T) {
	t.Parallel()

	gin.SetMode(gin.TestMode)

	eng, err := engine.New()
	if err != nil {
		t.Fatalf("engine.New() error = %v", err)
	}

	repo := &mockRuleHandlerRepo{valueType: featuredomain.ValueTypeBoolean}
	handler := NewRuleHandler(featuredomain.NewService(repo), nil, nil, nil, nil, eng, nil)
	router := gin.New()
	router.POST("/features/:key/rules", handler.Create)

	req := httptest.NewRequest(
		http.MethodPost,
		"/features/feature-a/rules",
		strings.NewReader(`{"name":"Rule A","priority":1,"enabled":true,"expression":"authenticated == true","value":true,"metadata":{"source":"mcp","conditionsBuilder":{"version":999}}}`),
	)
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()

	router.ServeHTTP(rec, req)

	if rec.Code != http.StatusCreated {
		t.Fatalf("status = %d, want %d, body = %s", rec.Code, http.StatusCreated, rec.Body.String())
	}
	if repo.addedRule == nil {
		t.Fatal("expected repo.AddRule to be called")
	}
	if got := repo.addedRule.Metadata["source"]; got != "mcp" {
		t.Fatalf("metadata[source] = %v, want mcp", got)
	}
	builderMetadata, ok := repo.addedRule.Metadata[engine.ConditionsBuilderMetadataKey].(map[string]any)
	if !ok {
		t.Fatalf("expected %s metadata to be persisted", engine.ConditionsBuilderMetadataKey)
	}
	if got := builderMetadata["version"]; got != 2 {
		t.Fatalf("builder version = %v, want 2", got)
	}
}

func TestRuleHandlerUpdate_PersistsServerOwnedBuilderMetadata(t *testing.T) {
	t.Parallel()

	gin.SetMode(gin.TestMode)

	eng, err := engine.New()
	if err != nil {
		t.Fatalf("engine.New() error = %v", err)
	}

	repo := &mockRuleHandlerRepo{valueType: featuredomain.ValueTypeString}
	handler := NewRuleHandler(featuredomain.NewService(repo), nil, nil, nil, nil, eng, nil)
	router := gin.New()
	router.PUT("/features/:key/rules/:ruleId", handler.Update)

	req := httptest.NewRequest(
		http.MethodPut,
		"/features/feature-a/rules/rule-123",
		strings.NewReader(`{"name":"Rule B","priority":2,"enabled":true,"expression":"authenticated == true","value":"on","metadata":{"source":"mcp","conditionsBuilder":{"version":999}}}`),
	)
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()

	router.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want %d, body = %s", rec.Code, http.StatusOK, rec.Body.String())
	}
	if repo.updatedRule == nil {
		t.Fatal("expected repo.UpdateRule to be called")
	}
	if got := repo.updatedRule.Metadata["source"]; got != "mcp" {
		t.Fatalf("metadata[source] = %v, want mcp", got)
	}
	builderMetadata, ok := repo.updatedRule.Metadata[engine.ConditionsBuilderMetadataKey].(map[string]any)
	if !ok {
		t.Fatalf("expected %s metadata to be persisted", engine.ConditionsBuilderMetadataKey)
	}
	if got := builderMetadata["version"]; got != 2 {
		t.Fatalf("builder version = %v, want 2", got)
	}
}

func TestRuleHandlerCreate_RejectsBuilderIncompatibleExpression(t *testing.T) {
	t.Parallel()

	gin.SetMode(gin.TestMode)

	eng, err := engine.New()
	if err != nil {
		t.Fatalf("engine.New() error = %v", err)
	}

	repo := &mockRuleHandlerRepo{valueType: featuredomain.ValueTypeBoolean}
	handler := NewRuleHandler(featuredomain.NewService(repo), nil, nil, nil, nil, eng, nil)
	router := gin.New()
	router.POST("/features/:key/rules", handler.Create)

	req := httptest.NewRequest(
		http.MethodPost,
		"/features/feature-a/rules",
		strings.NewReader(`{"name":"Rule A","priority":1,"enabled":true,"expression":"user.age == tenant.maxAge","value":true}`),
	)
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()

	router.ServeHTTP(rec, req)

	if rec.Code != http.StatusBadRequest {
		t.Fatalf("status = %d, want %d, body = %s", rec.Code, http.StatusBadRequest, rec.Body.String())
	}
	if repo.addedRule != nil {
		t.Fatal("did not expect repo.AddRule to be called")
	}

	var resp dto.ErrorResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
		t.Fatalf("unmarshal error response: %v", err)
	}
	if resp.Error.MessageKey != ruleExpressionBuilderIncompatibleMessageKey {
		t.Fatalf("messageKey = %q, want %q", resp.Error.MessageKey, ruleExpressionBuilderIncompatibleMessageKey)
	}
}

func TestRuleHandlerUpdate_RejectsBuilderIncompatibleExpression(t *testing.T) {
	t.Parallel()

	gin.SetMode(gin.TestMode)

	eng, err := engine.New()
	if err != nil {
		t.Fatalf("engine.New() error = %v", err)
	}

	repo := &mockRuleHandlerRepo{valueType: featuredomain.ValueTypeString}
	handler := NewRuleHandler(featuredomain.NewService(repo), nil, nil, nil, nil, eng, nil)
	router := gin.New()
	router.PUT("/features/:key/rules/:ruleId", handler.Update)

	req := httptest.NewRequest(
		http.MethodPut,
		"/features/feature-a/rules/rule-123",
		strings.NewReader(`{"name":"Rule B","priority":2,"enabled":true,"expression":"user.age == tenant.maxAge","value":"on"}`),
	)
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()

	router.ServeHTTP(rec, req)

	if rec.Code != http.StatusBadRequest {
		t.Fatalf("status = %d, want %d, body = %s", rec.Code, http.StatusBadRequest, rec.Body.String())
	}
	if repo.updatedRule != nil {
		t.Fatal("did not expect repo.UpdateRule to be called")
	}

	var resp dto.ErrorResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
		t.Fatalf("unmarshal error response: %v", err)
	}
	if resp.Error.MessageKey != ruleExpressionBuilderIncompatibleMessageKey {
		t.Fatalf("messageKey = %q, want %q", resp.Error.MessageKey, ruleExpressionBuilderIncompatibleMessageKey)
	}
}

func TestRuleWritesRejectInvalidExpressions(t *testing.T) {
	t.Parallel()
	eng, err := engine.New()
	if err != nil {
		t.Fatal(err)
	}
	repo := &mockRuleHandlerRepo{valueType: featuredomain.ValueTypeBoolean}
	handler := NewRuleHandler(featuredomain.NewService(repo), nil, nil, nil, nil, eng, nil)
	router := gin.New()
	router.POST("/features/:key/rules", handler.Create)
	router.PUT("/features/:key/rules/:ruleId", handler.Update)

	for method, path := range map[string]string{
		http.MethodPost: "/features/feature-a/rules",
		http.MethodPut:  "/features/feature-a/rules/rule-123",
	} {
		for _, expression := range []string{"user.plan ==", "dateBefore('private-literal')", "user", "externalApi(123)", "inSegment(user.id)"} {
			body := `{"name":"plan","value":true,"expression":"` + expression + `"}`
			req := httptest.NewRequest(method, path, strings.NewReader(body))
			req.Header.Set("Content-Type", "application/json")
			rec := httptest.NewRecorder()
			router.ServeHTTP(rec, req)
			var resp dto.ErrorResponse
			if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil || resp.Error == nil {
				t.Fatalf("%s: expected a structured error, got status %d", method, rec.Code)
			}
			if rec.Code != http.StatusBadRequest || resp.Error.Code != "BAD_REQUEST" || resp.Error.MessageKey != "error.invalidExpression" {
				t.Errorf("%s: got %d %s %s", method, rec.Code, resp.Error.Code, resp.Error.MessageKey)
			}
			if strings.Contains(rec.Body.String(), "user.plan") || strings.Contains(rec.Body.String(), "private-literal") {
				t.Errorf("%s: expression contents appeared in the error", method)
			}
		}
	}
	if repo.addedRule != nil || repo.updatedRule != nil {
		t.Fatal("invalid expressions must not reach the repository")
	}
}

func TestRuleExpressionToolsReturnDiagnostics(t *testing.T) {
	t.Parallel()
	eng, err := engine.New()
	if err != nil {
		t.Fatal(err)
	}
	handler := NewRuleHandler(featuredomain.NewService(&mockRuleHandlerRepo{}), nil, nil, nil, nil, eng, nil)
	router := gin.New()
	router.POST("/expression/validate", handler.ValidateExpression)
	router.POST("/expression/test", handler.TestExpression)
	router.POST("/features/:key/expression/test", handler.FeatureTestExpression)

	for path, field := range map[string]string{
		"/expression/validate":                "valid",
		"/expression/test":                    "matched",
		"/features/feature-a/expression/test": "matched",
	} {
		const body = `{"expression":"user.plan ==","context":{},"scenario":{"requestBody":{}}}`
		req := httptest.NewRequest(http.MethodPost, path, strings.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, req)
		var resp map[string]any
		if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
			t.Fatal(err)
		}
		diagnostic, _ := resp["error"].(string)
		if rec.Code != http.StatusOK || resp[field] != false || diagnostic == "" {
			t.Errorf("%s: expected 200 with %s=false and a diagnostic, got status %d", path, field, rec.Code)
		}
	}
}

func TestRuleWritesRequireMatchingValue(t *testing.T) {
	t.Parallel()
	eng, err := engine.New()
	if err != nil {
		t.Fatal(err)
	}
	repo := &mockRuleHandlerRepo{valueType: featuredomain.ValueTypeBoolean}
	handler := NewRuleHandler(featuredomain.NewService(repo), nil, nil, nil, nil, eng, nil)
	r := gin.New()
	r.POST("/features/:key/rules", handler.Create)
	r.PUT("/features/:key/rules/:ruleId", handler.Update)
	for _, tc := range []struct {
		method string
		path   string
		value  string
		status int
	}{
		{http.MethodPost, "/features/checkout/rules", `"false"`, http.StatusBadRequest},
		{http.MethodPut, "/features/checkout/rules/rule-123", `"false"`, http.StatusBadRequest},
		{http.MethodPost, "/features/checkout/rules", "false", http.StatusCreated},
		{http.MethodPut, "/features/checkout/rules/rule-123", "true", http.StatusOK},
	} {
		body := `{"name":"membership","expression":"inSegment('beta_users') == false","value":` + tc.value + "}"
		req := httptest.NewRequest(tc.method, tc.path, strings.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		if w.Code != tc.status {
			t.Fatalf("%s: got %d %s", tc.method, w.Code, w.Body.String())
		}
		if tc.status == http.StatusBadRequest && (repo.addedRule != nil || repo.updatedRule != nil || !strings.Contains(w.Body.String(), "error.invalidValueType")) {
			t.Fatalf("invalid write: %s", w.Body.String())
		}
	}
}

type scenarioSegments struct{ segment.Repository }

func (scenarioSegments) GetByKey(_ context.Context, key string) (*segment.Segment, error) {
	return &segment.Segment{Key: key, ActiveDatasetVersion: "current"}, nil
}

type scenarioRecords struct{ segment.RecordRepository }

func (scenarioRecords) ExistsRecordKey(_ context.Context, key, record string) (bool, string, error) {
	return key == "beta_users" && record == "alice", "current", nil
}

func TestFeatureTestExpressionSimulatesProfileAndMembership(t *testing.T) {
	t.Parallel()
	eng, err := engine.New()
	if err != nil {
		t.Fatal(err)
	}
	repo := &mockRuleHandlerRepo{valueType: featuredomain.ValueTypeBoolean}
	segments := segment.NewService(scenarioSegments{}, scenarioRecords{}, nil)
	handler := NewRuleHandler(featuredomain.NewService(repo), segments, nil, nil, nil, eng, nil)
	r := gin.New()
	r.POST("/features/:key/test", handler.FeatureTestExpression)
	for _, sample := range []string{`{"targetingKey":""}`, `{"targetingKey":"A","tenantId":9007199254740993}`, `{"user":{"id":[]}}`} {
		w := postEval(r, "/features/checkout/test", `{"expression":"true","scenario":{"requestBody":{"context":`+sample+`}}}`, "")
		if w.Code != http.StatusBadRequest {
			t.Errorf("%s returned %d %s", sample, w.Code, w.Body.String())
		}
	}
	for _, tc := range []struct {
		profile, expression, scenario string
		want                          bool
	}{
		{"oidc", "authenticated", `{"headers":{"Authorization":"Bearer unvalidated"}}`, false},
		{"oidc", "authenticated && derived.authenticated", `{"authenticated":true}`, true},
		{"", "authenticated", `{"authenticated":true}`, false},
		{"", "derived.apiKeyPresent", `{"headers":{"X-API-Key":"example"}}`, true},
		{"", "derived.bearerTokenPresent", `{"headers":{"AUTHORIZATION":"Bearer example"}}`, true},
		{"", `tenant.id == "A" && tenant.plan == "pro"`, `{"headers":{"x-TENANT-id":"A"},"requestBody":{"context":{"tenant":{"plan":"pro"}}}}`, true},
		{"", "derived.bearerTokenPresent", `{"headers":{"Authorization":"Bearer unvalidated"}}`, true},
		{"", `user.id == "alice" && tenant.id == "A"`, `{"headers":{"X-Tenant-ID":"B"},"requestBody":{"context":{"targetingKey":"alice","tenantId":"A"}}}`, true},
		{"", `tenant.id == "A" && requestBody.context.tenant.id == nil`, `{"headers":{"X-Tenant-ID":"A"},"requestBody":{"context":{"tenant":{"plan":"pro"}}}}`, true},
		{"", `inSegment("beta_users") == true`, `{"requestBody":{"context":{"user":{"id":"alice"}}}}`, true},
		{"", `inSegment("beta_users") == true`, `{"requestBody":{"context":{"user":{"id":"bob"}}}}`, false},
		{"", `inSegment("beta_users") == false`, `{"requestBody":{"context":{"user":{"id":"bob"}}}}`, true},
	} {
		repo.authProfileKey = tc.profile
		body, err := json.Marshal(map[string]any{"expression": tc.expression, "scenario": json.RawMessage(tc.scenario)})
		if err != nil {
			t.Fatal(err)
		}
		w := postEval(r, "/features/checkout/test", string(body), "")
		var resp dto.FeatureExpressionTestResponse
		if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil || w.Code != http.StatusOK || resp.Error != nil || resp.Matched != tc.want {
			t.Errorf("%s returned %d %s", body, w.Code, w.Body.String())
		}
	}
}

func TestFeatureTestExpressionRejectsUnavailableBindings(t *testing.T) {
	t.Parallel()
	eng, err := engine.New()
	if err != nil {
		t.Fatal(err)
	}
	repo := &mockRuleHandlerRepo{valueType: featuredomain.ValueTypeBoolean}
	handler := NewRuleHandler(featuredomain.NewService(repo), nil, nil, nil, nil, eng, nil)
	r := gin.New()
	r.POST("/features/:key/test", handler.FeatureTestExpression)
	w := postEval(r, "/features/checkout/test", `{"expression":"authenticated == false","scenario":{},"externalApiBindings":[{"externalApiKey":"missing"}]}`, "")
	if w.Code != http.StatusBadRequest || !strings.Contains(w.Body.String(), "error.externalApiUnavailable") {
		t.Fatalf("simulator ignored the binding: %d %s", w.Code, w.Body.String())
	}
}

func TestAdvancedRulesStillRequireValidBindings(t *testing.T) {
	t.Parallel()
	eng, err := engine.New()
	if err != nil {
		t.Fatal(err)
	}
	repo := &mockRuleHandlerRepo{valueType: featuredomain.ValueTypeBoolean}
	handler := NewRuleHandler(featuredomain.NewService(repo), nil, nil, nil, nil, eng, nil)
	r := gin.New()
	r.POST("/features/:key/rules", handler.Create)
	r.POST("/features/:key/test", handler.FeatureTestExpression)
	for _, path := range []string{"/features/checkout/rules", "/features/checkout/test"} {
		body := `{"name":"test","expressionMode":"advanced","value":true,"expression":"!externalApi(\"unknown\")","scenario":{}}`
		w := postEval(r, path, body, "")
		if w.Code != http.StatusBadRequest || !strings.Contains(w.Body.String(), "error.externalApiBindingMismatch") {
			t.Errorf("unbound call accepted: %s %d %s", path, w.Code, w.Body.String())
		}
		body = `{"name":"test","expressionMode":"advanced","expression":"accounts.score > 5","value":true,"scenario":{},"sourceBindings":{"segments":[{"segmentKey":"accounts","lookupPath":"derived.userId"},{"segmentKey":"accounts","lookupPath":"headers.id"}]}}`
		w = postEval(r, path, body, "")
		if w.Code != http.StatusBadRequest || !strings.Contains(w.Body.String(), "error.invalidRuleSourceBindings") {
			t.Errorf("duplicate segment lookup: %s %d %s", path, w.Code, w.Body.String())
		}
	}
	if repo.addedRule != nil {
		t.Fatal("invalid rule reached repository")
	}
	body := `{"name":"test","expressionMode":"advanced","expression":"user.age == tenant.maxAge","value":true,"metadata":{"owner":"team","conditionsBuilder":{"version":2}}}`
	w := postEval(r, "/features/checkout/rules", body, "")
	if w.Code != http.StatusCreated || repo.addedRule == nil {
		t.Fatalf("advanced expression: %d %s", w.Code, w.Body.String())
	}
	if metadata := repo.addedRule.Metadata; metadata[engine.ConditionsBuilderMetadataKey] != nil || metadata["owner"] != "team" {
		t.Errorf("incorrect advanced metadata: %+v", metadata)
	}
}

func TestGenericExpressionMembershipRequiresSegmentRead(t *testing.T) {
	t.Parallel()
	eng, err := engine.New()
	if err != nil {
		t.Fatal(err)
	}
	segments := segment.NewService(scenarioSegments{}, scenarioRecords{}, nil)
	handler := NewRuleHandler(nil, segments, nil, nil, nil, eng, nil)
	for _, allow := range []bool{false, true} {
		r := gin.New()
		r.POST("/test", func(c *gin.Context) {
			c.Set(middleware.CtxAuthMethod, middleware.AuthMethodAPIKey)
			perms := []string{"features.read"}
			if allow {
				perms = append(perms, "segments.read")
			}
			c.Set(middleware.CtxAPIKeyPermissions, perms)
		}, handler.TestExpression)
		w := postEval(r, "/test", `{"expression":"inSegment(\"beta_users\")","context":{"user":{"id":"alice"}}}`, "")
		if allow && (w.Code != 200 || !strings.Contains(w.Body.String(), `"matched":true`)) || !allow && w.Code != 403 {
			t.Errorf("allow=%t: %d %s", allow, w.Code, w.Body.String())
		}
		w = postEval(r, "/test", `{"expression":"authenticated","context":{"authenticated":true}}`, "")
		if w.Code != 200 || !strings.Contains(w.Body.String(), `"matched":true`) {
			t.Errorf("regular expression failed: %d %s", w.Code, w.Body.String())
		}
	}
}
