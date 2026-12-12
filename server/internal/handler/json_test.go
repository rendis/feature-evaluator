package handler

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/rendis/feature-evaluator/internal/engine"
	"github.com/rendis/feature-evaluator/internal/server/middleware"
	"github.com/rendis/feature-evaluator/pkg/apierror"
)

func TestJSONRequestLimits(t *testing.T) {
	const limit = 128
	const obj = `{"expression":"true"}`
	atLimit := obj + strings.Repeat(" ", limit-len(obj))
	eng, err := engine.New()
	if err != nil {
		t.Fatal(err)
	}
	router := gin.New()
	router.Use(middleware.RequestID(), middleware.BodySizeLimit(limit))
	router.POST("/", (&RuleHandler{engine: eng}).ValidateExpression)
	for _, test := range []struct {
		name, body, key string
	}{
		{"at limit", atLimit, ""},
		{"multiline", "\n " + obj + "\r\n", ""},
		{"above limit", atLimit + " ", "error.bodyTooLarge"},
		{"large field", `{"expression":"` + strings.Repeat("s", limit) + `"}`, "error.bodyTooLarge"},
		{"trailing object", obj + "{}", "error.badRequest"},
		{"malformed", obj[:len(obj)-1], "error.badRequest"},
		{"missing", "{}", "error.badRequest"},
		{"wrong type", `{"expression":4}`, "error.badRequest"},
		{"not an object", "null", "error.badRequest"},
		{"empty", "", "error.badRequest"},
		{"invalid utf8", `{"expression":"` + "\xff" + `"}`, "error.badRequest"},
	} {
		t.Run(test.name, func(t *testing.T) {
			req := httptest.NewRequest(http.MethodPost, "/", strings.NewReader(test.body))
			req.ContentLength = -1
			req.TransferEncoding = []string{"chunked"}
			rec := httptest.NewRecorder()
			router.ServeHTTP(rec, req)
			if test.key == "" {
				if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"valid":true`) {
					t.Fatalf("unexpected result %d %s", rec.Code, rec.Body)
				}
				return
			}
			var payload apierror.ErrorResponse
			if rec.Code != http.StatusBadRequest || json.Unmarshal(rec.Body.Bytes(), &payload) != nil || payload.Error == nil ||
				payload.Error.MessageKey != test.key || payload.Error.RequestID == "" || payload.Error.RequestID != rec.Header().Get("X-Request-ID") {
				t.Fatalf("expected one structured 400 response with %s, got %d %s", test.key, rec.Code, rec.Body)
			}
		})
	}
}

func TestEvalRejectsExtraJSONBeforeEvaluation(t *testing.T) {
	router := gin.New()
	native := NewEvalHandler(nil)
	ofrep := NewOFREPHandler(nil)
	router.POST("/eval", native.Evaluate)
	router.POST("/eval/bulk", native.BulkEvaluate)
	router.POST("/eval/active", native.EvaluateAll)
	router.POST("/flags/:key", ofrep.EvaluateSingle)
	router.POST("/flags", ofrep.EvaluateBulk)

	for _, path := range []string{"/eval", "/eval/bulk", "/eval/active", "/flags/chat", "/flags"} {
		body := `{"featureKey":"chat","features":[{"featureKey":"chat"}],"context":{"targetingKey":"a"}} {}`
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, path, strings.NewReader(body)))
		code := "BAD_REQUEST"
		if strings.HasPrefix(path, "/flags") {
			code = "PARSE_ERROR"
		}
		if rec.Code != http.StatusBadRequest || !strings.Contains(rec.Body.String(), code) {
			t.Errorf("%s expected %s, got %d %s", path, code, rec.Code, rec.Body)
		}
	}
}
