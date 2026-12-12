package handler

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/rendis/feature-evaluator/internal/domain/evaluation"
	"github.com/rendis/feature-evaluator/internal/domain/feature"
	"github.com/rendis/feature-evaluator/pkg/apierror"
)

type evalReadRepo struct {
	feature.Repository
	flag *feature.Feature
	err  error
}

func (r evalReadRepo) GetByKey(context.Context, string) (*feature.Feature, error) {
	return r.flag, r.err
}

func (r evalReadRepo) ListEnabled(context.Context) ([]feature.Feature, error) {
	if r.err != nil {
		return nil, r.err
	}
	return []feature.Feature{*r.flag}, nil
}

func evalRoutes(repo evalReadRepo) *gin.Engine {
	return evalRoutesWithService(evaluation.NewService(repo, nil, nil, nil))
}

func evalRoutesWithService(svc *evaluation.Service) *gin.Engine {
	native := NewEvalHandler(svc)
	ofrep := NewOFREPHandler(svc)
	router := gin.New()
	router.POST("/eval", native.Evaluate)
	router.POST("/eval/bulk", native.BulkEvaluate)
	router.POST("/eval/active", native.EvaluateAll)
	router.POST("/flags/:key", ofrep.EvaluateSingle)
	router.POST("/flags", ofrep.EvaluateBulk)
	return router
}

func postEval(r http.Handler, path, body, env string) *httptest.ResponseRecorder {
	w := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodPost, path, strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Environment", env)
	r.ServeHTTP(w, req)
	return w
}

func TestEvalRejectsAmbiguousIdentifiers(t *testing.T) {
	t.Parallel()
	r := evalRoutes(evalReadRepo{})
	for _, id := range []string{"9007199254740993", "-9007199254740992", "true", `{"key":"A"}`, `["A"]`} {
		native := `{"featureKey":"flag","context":{"tenant":{"id":` + id + `}}}`
		ofrep := `{"context":{"targetingKey":"user","tenantId":` + id + `}}`
		for path, body := range map[string]string{
			"/eval": native, "/eval/bulk": `{"features":[{"featureKey":"valid"},` + native + `]}`, "/eval/active": `{"context":{"program":{"id":` + id + `}}}`,
			"/flags": ofrep, "/flags/flag": ofrep,
		} {
			res := postEval(r, path, body, "")
			code := "error.invalidContextId"
			if strings.HasPrefix(path, "/flags") {
				code = "INVALID_CONTEXT"
			}
			if res.Code != http.StatusBadRequest || !strings.Contains(res.Body.String(), code) {
				t.Errorf("%s with %s returned %d %s", path, id, res.Code, res.Body.String())
			}
		}
	}
}

func TestEvalBulkEmpty(t *testing.T) {
	t.Parallel()
	r := evalRoutes(evalReadRepo{})
	if w := postEval(r, "/eval", `{}`, ""); w.Code != http.StatusBadRequest {
		t.Errorf("empty eval returned %d, want 400", w.Code)
	}
	for _, body := range []string{`{}`, `{"features":[]}`, `{"features":null}`, `{"features":[{}]}`, `{"features":[{"featureKey":" "}]}`} {
		if w := postEval(r, "/eval/bulk", body, ""); w.Code != http.StatusBadRequest {
			t.Errorf("%s returned %d, want 400", body, w.Code)
		}
	}
}

func TestEvalBulkPerItemEnvironment(t *testing.T) {
	t.Parallel()
	r := evalRoutes(evalReadRepo{flag: &feature.Feature{
		Key: "flag", Enabled: true, ValueType: feature.ValueTypeBoolean, DefaultValue: false, AccessPolicy: feature.AccessPolicyPublic, Environments: []string{"prod"},
	}})
	const body = `{"features":[{"featureKey":"flag","environment":"prod"},{"featureKey":"flag","environment":"dev"},{"featureKey":"flag"}]}`
	for _, header := range []string{"", "prod"} {
		w := postEval(r, "/eval/bulk", body, header)
		var batch evaluation.BulkResult
		if err := json.Unmarshal(w.Body.Bytes(), &batch); err != nil || w.Code != http.StatusOK || len(batch.Results) != 3 {
			t.Fatalf("bulk response %d: %s", w.Code, w.Body.String())
		}
		for i, env := range []string{"prod", "dev", ""} {
			if header != "" {
				env = header
			}
			want := evaluation.ReasonEnvironmentMismatch
			if env == "prod" {
				want = evaluation.ReasonDefaultValue
			}
			if got := batch.Results[i]; got.Environment != env || got.Reason != want {
				t.Errorf("item %d, header %q returned %+v, want %q %q", i, header, got, env, want)
			}
		}
	}
}

func TestEvalBulkUnauthorizedHidesFlagData(t *testing.T) {
	t.Parallel()
	r := evalRoutes(evalReadRepo{flag: &feature.Feature{
		Key: "restricted", Enabled: true, AccessPolicy: feature.AccessPolicyRequired,
		DefaultValue: "private-default", Metadata: map[string]any{"private-metadata": true},
	}})
	w := postEval(r, "/eval/bulk", `{"features":[{"featureKey":"restricted"}]}`, "")
	body := w.Body.String()
	if w.Code != http.StatusOK || !strings.Contains(body, "UNAUTHORIZED") || strings.Contains(body, "private-") {
		t.Fatalf("unexpected unauthorized batch response %d: %s", w.Code, body)
	}
}

func TestEvalStorageFailures(t *testing.T) {
	t.Parallel()
	r := evalRoutes(evalReadRepo{err: errors.New("storage error details")})
	const body = `{"featureKey":"flag","context":{"targetingKey":"alice"}}`
	for _, path := range []string{"/eval", "/eval/active", "/flags/flag", "/flags"} {
		w := postEval(r, path, body, "")
		if w.Code != http.StatusInternalServerError || w.Header().Get("ETag") != "" || strings.Contains(w.Body.String(), "storage error details") {
			t.Errorf("%s returned %d: %s", path, w.Code, w.Body.String())
		}
	}
	w := postEval(r, "/eval/bulk", `{"features":[{"featureKey":"flag"}]}`, "")
	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), "FEATURE_LOOKUP_FAILED") {
		t.Errorf("bulk returned %d: %s", w.Code, w.Body.String())
	}
	r = evalRoutes(evalReadRepo{err: fmt.Errorf("loading: %w", apierror.NewNotFound("feature missing", "error.featureNotFound"))})
	w = postEval(r, "/flags/flag", body, "")
	if w.Code != http.StatusNotFound || !strings.Contains(w.Body.String(), "FLAG_NOT_FOUND") {
		t.Errorf("missing flag returned %d: %s", w.Code, w.Body.String())
	}
}

func TestOFREPPreservesPerFlagErrors(t *testing.T) {
	t.Parallel()
	repo := evalReadRepo{flag: &feature.Feature{Key: "invalid", ValueType: feature.ValueTypeBoolean, DefaultValue: "false", Enabled: true, AccessPolicy: feature.AccessPolicyPublic}}
	router := evalRoutes(repo)
	const body = `{"featureKey":"invalid","context":{"targetingKey":"user"}}`
	for _, path := range []string{"/eval", "/flags/invalid"} {
		w := postEval(router, path, body, "")
		if w.Code != http.StatusInternalServerError || strings.Contains(w.Body.String(), `"value"`) {
			t.Fatalf("unexpected %s response %d: %s", path, w.Code, w.Body.String())
		}
	}
	w := postEval(router, "/flags", body, "")
	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"errorCode":"GENERAL"`) || w.Header().Get("ETag") != "" || w.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("unexpected bulk response %d: %s %v", w.Code, w.Body.String(), w.Header())
	}
	w = postEval(router, "/eval/active", body, "")
	if w.Code != http.StatusOK || strings.Contains(w.Body.String(), "invalid") {
		t.Fatalf("native active evaluations should omit errors: %s", w.Body.String())
	}
	repo.flag.AccessPolicy = feature.AccessPolicyRequired
	w = postEval(router, "/flags", body, "")
	if strings.Contains(w.Body.String(), "invalid") {
		t.Fatal("unauthorized flag disclosed")
	}
}

func TestOFREPInputAndConditionalRequest(t *testing.T) {
	t.Parallel()
	router := evalRoutes(evalReadRepo{flag: &feature.Feature{Key: "valid", ValueType: feature.ValueTypeBoolean, DefaultValue: false, Enabled: true, AccessPolicy: feature.AccessPolicyPublic}})
	for _, path := range []string{"/flags", "/flags/valid"} {
		for body, code := range map[string]string{`{invalid`: "PARSE_ERROR", `{"context":5}`: "INVALID_CONTEXT", `{"context":{"targetingKey":" "}}`: "TARGETING_KEY_MISSING", `{}`: "TARGETING_KEY_MISSING"} {
			w := postEval(router, path, body, "")
			if w.Code != http.StatusBadRequest || !strings.Contains(w.Body.String(), code) {
				t.Fatalf("%s: %d %s", path, w.Code, w.Body.String())
			}
		}
	}
	const body = `{"context":{"targetingKey":"alice"}}`
	resp := postEval(router, "/flags", body, "")
	etag := resp.Header().Get("ETag")
	if etag == "" || etag != computeETag(resp.Body.Bytes()) {
		t.Fatal("ETag must represent the response bytes")
	}
	for _, header := range []string{etag, `"stale", W/` + etag} {
		req := httptest.NewRequest(http.MethodPost, "/flags", strings.NewReader(body))
		req.Header.Set("If-None-Match", header)
		w := httptest.NewRecorder()
		router.ServeHTTP(w, req)
		if w.Code != http.StatusNotModified || w.Body.Len() != 0 || w.Header().Get("ETag") != etag {
			t.Fatalf("expected conditional 304, got %d %s", w.Code, w.Body.String())
		}
	}
}

func BenchmarkBulkRepeatedJSON(b *testing.B) {
	items := make([]any, 80)
	for i := range items {
		items[i] = map[string]any{"title": fmt.Sprintf("Public field %d", i), "value": float64(i)}
	}
	flag := &feature.Feature{
		Key: "limits", Enabled: true, AccessPolicy: feature.AccessPolicyPublic, ValueType: feature.ValueTypeJSON,
		DefaultValue: map[string]any{"fields": items},
	}
	router := evalRoutes(evalReadRepo{flag: flag})
	const item = `{"featureKey":"limits","context":{"tenant":{"id":"A"}}}`
	body := `{"features":[` + strings.Repeat(item+",", 119) + item + `]}`
	b.ReportAllocs()
	for b.Loop() {
		if res := postEval(router, "/eval/bulk", body, ""); res.Code != http.StatusOK {
			b.Fatal(res.Code)
		}
	}
}
