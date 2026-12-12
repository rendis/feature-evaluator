package external

import (
	"net/http"
	"strings"
	"testing"

	"github.com/rendis/feature-evaluator/internal/domain/externalapi"
	"github.com/rendis/feature-evaluator/internal/engine"
)

func TestResponseValidationIsolatesRequests(t *testing.T) {
	validation := externalapi.ResponseValidation{
		Mode: externalapi.ValidationModeResponseBody,
		Body: externalapi.BodyValidation{
			Expression: `response.body == vars.value && response.header["x-id"] == vars.id && http.status == vars.status`,
		},
	}
	if err := ValidateResponseExpression(validation.Body.Expression); err != nil {
		t.Fatal(err)
	}

	for _, tc := range []struct {
		name, body string
		value      any
		status     int
		header     string
		want       bool
	}{
		{"text", "alpha", "alpha", 200, "text", true},
		{"number", "13", 13, 202, "number", true},
		{"bool", "true", true, 403, "bool", true},
		{"different type", "13", "13", 200, "different type", false},
		{"different header", "true", true, 200, "other", false},
		{"null", "null", nil, 201, "null", true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			vars := map[string]any{"value": tc.value, "status": tc.status, "id": tc.name}
			headers := http.Header{"X-Id": {tc.header}}
			got, err := EvaluateExternalAPIResponse(validation, []byte(tc.body), tc.status, headers, vars)
			if err != nil || got != tc.want {
				t.Fatalf("response passed = %v, %v, want %v", got, err, tc.want)
			}
		})
	}
}

func TestResponseValidationOnlyResolvesDebugValues(t *testing.T) {
	validation := externalapi.ResponseValidation{
		Mode: externalapi.ValidationModeResponseBody,
		Body: externalapi.BodyValidation{Expression: "response.body == vars.expected"},
	}
	details, err := evaluateExternalAPIResponseDetailed(
		validation, []byte("41"), http.StatusOK, nil, map[string]any{"expected": 41}, false,
	)
	if err != nil || !details.Final.Passed || details.Expression.ResolvedExpression != "" {
		t.Fatalf("unexpected request details: %+v, %v", details, err)
	}
	debug, err := EvaluateExternalAPIResponseDetailed(
		validation, []byte("42"), http.StatusOK, nil, map[string]any{"expected": 43},
	)
	if err != nil || debug.Final.Passed || debug.Expression.ResolvedExpression != "42 == 43" {
		t.Fatalf("unexpected debug details: %+v, %v", debug, err)
	}
}

func TestResponseValidationChecksAliasesAndLimits(t *testing.T) {
	helpers := `contains(response.body, "b") && startsWith(response.body, "a") && endsWith(response.body, "c")`
	if passed, err := EvaluateResponse(helpers, []byte("abc"), http.StatusOK, nil); !passed || err != nil {
		t.Fatalf("expected helpers to pass, got %v, %v", passed, err)
	}
	for _, invalid := range []string{
		`contains(response.body, "constructor")`,
		`contains(response.body, "` + strings.Repeat("x", engine.MaxStringLitLength+1) + `")`,
		`response.body == "contains` + strings.Repeat(" ", engine.MaxStringLitLength) + `("`,
		`dateBefore(response.body)`,
		`responseText + 1`,
		`response.body ==`,
	} {
		if err := ValidateResponseExpression(invalid); err == nil {
			t.Errorf("unexpectedly accepted %q", invalid)
		}
		if responsePrograms.Contains(invalid) {
			t.Errorf("cached invalid expression %q", invalid)
		}
	}
}

func TestResponseValidationPreservesOperatorsAndLiteralText(t *testing.T) {
	expression := `response.body contains ("ñ") && contains (response.body, "contains(") && endsWith(response.body, "(")`
	if passed, err := EvaluateResponse(expression, []byte("ñcontains("), http.StatusOK, nil); err != nil || !passed {
		t.Fatalf("expected infix operator, literal text and helpers to pass, got %v, %v", passed, err)
	}
}

func TestResponseValidationReusesProgramsAfterRuntimeErrors(t *testing.T) {
	const expression = `response.body.results[0].id == 1`
	program, err := responseProgram(expression)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := EvaluateResponse(expression, []byte(`{"results":[]}`), http.StatusOK, nil); err == nil {
		t.Fatal("expected an out-of-bounds error")
	}
	if passed, err := EvaluateResponse(expression, []byte(`{"results":[{"id":1}]}`), http.StatusOK, nil); err != nil || !passed {
		t.Fatalf("expected the next response to pass, got %v, %v", passed, err)
	}
	if cached, ok := responsePrograms.Peek(expression); !ok || cached != program {
		t.Fatal("expected to reuse the same validated program")
	}

	large := strings.Repeat(" ", maxCachedResponseSource) + "true"
	if passed, err := EvaluateResponse(large, nil, http.StatusOK, nil); err != nil || !passed || responsePrograms.Contains(large) {
		t.Fatalf("expected large source to pass without caching, got %v, %v", passed, err)
	}
}

func BenchmarkExternalResponseValidation(b *testing.B) {
	validation := externalapi.ResponseValidation{
		Mode: externalapi.ValidationModeBoth,
		HTTP: externalapi.HTTPValidation{Mode: externalapi.HTTPValidationModeAny2xx},
		Body: externalapi.BodyValidation{
			Expression: `response.body.allowed && response.header["x-region"] == vars.region && response.body.plan == vars.plan`,
		},
	}
	body := []byte(`{"allowed":true,"plan":"starter"}`)
	headers := http.Header{"X-Region": {"east"}}
	vars := map[string]any{"region": "east", "plan": "starter"}

	b.ReportAllocs()
	for b.Loop() {
		passed, err := EvaluateExternalAPIResponse(validation, body, http.StatusOK, headers, vars)
		if err != nil || !passed {
			b.Fatalf("expected response to pass, got %v, %v", passed, err)
		}
	}
}
