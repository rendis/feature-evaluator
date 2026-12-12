package incomingauth

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"

	"github.com/rendis/feature-evaluator/internal/domain/authprofile"
)

func TestResolveSourceValueStripsPrefixFromHeader(t *testing.T) {
	t.Parallel()

	value, ok := resolveSourceValue(map[string]any{
		"headers": map[string]any{
			"authorization": "Bearer token-123",
		},
	}, mappingRow{
		SourceType:  "request_header",
		SourceName:  "Authorization",
		StripPrefix: "Bearer ",
	})
	if !ok {
		t.Fatalf("resolveSourceValue() ok = false, want true")
	}
	if got := value.(string); got != "token-123" {
		t.Fatalf("resolveSourceValue() = %q, want %q", got, "token-123")
	}
}

func TestResolveSourceValueKeepsHeaderWhenPrefixDoesNotMatch(t *testing.T) {
	t.Parallel()

	value, ok := resolveSourceValue(map[string]any{
		"headers": map[string]any{
			"authorization": "Token token-123",
		},
	}, mappingRow{
		SourceType:  "request_header",
		SourceName:  "Authorization",
		StripPrefix: "Bearer ",
	})
	if !ok {
		t.Fatalf("resolveSourceValue() ok = false, want true")
	}
	if got := value.(string); got != "Token token-123" {
		t.Fatalf("resolveSourceValue() = %q, want %q", got, "Token token-123")
	}
}

func TestMappingRowsAcceptsNormalizedMappings(t *testing.T) {
	t.Parallel()

	rows := mappingRows([]map[string]any{
		{
			"source": map[string]any{
				"type":        "request_header",
				"name":        "Authorization",
				"stripPrefix": "Bearer",
			},
			"target": map[string]any{
				"type": "header",
				"name": "key",
			},
		},
	})
	if len(rows) != 1 {
		t.Fatalf("mappingRows() len = %d, want 1", len(rows))
	}
	if rows[0].SourceName != "Authorization" || rows[0].TargetName != "key" || rows[0].StripPrefix != "Bearer" {
		t.Fatalf("mappingRows() = %#v, want normalized row", rows[0])
	}
}

func TestValidateDraftCustomSkipsRedisWhenCacheDisabled(t *testing.T) {
	t.Parallel()
	original := os.Getenv("ALLOW_PRIVATE_URLS")
	if err := os.Setenv("ALLOW_PRIVATE_URLS", "true"); err != nil {
		t.Fatalf("Setenv() error = %v", err)
	}
	t.Cleanup(func() {
		if original == "" {
			_ = os.Unsetenv("ALLOW_PRIVATE_URLS")
			return
		}
		_ = os.Setenv("ALLOW_PRIVATE_URLS", original)
	})

	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(`{"ok":true}`))
	}))
	t.Cleanup(server.Close)

	validator := NewValidator(nil, nil)
	profile := &authprofile.Profile{
		Type:            authprofile.TypeCustom,
		CacheEnabled:    false,
		CacheTTLSeconds: 999,
		Config: map[string]any{
			"url":    server.URL,
			"method": http.MethodPost,
			"headers": []any{
				map[string]any{
					"source": map[string]any{
						"type": "request_header",
						"name": "X-Test",
					},
					"target": map[string]any{
						"type": "header",
						"name": "X-Forwarded-Test",
					},
				},
			},
			"body":           []any{},
			"requestHeaders": []any{},
			"successRule": map[string]any{
				"type": "any_2xx",
			},
		},
	}

	result, err := validator.ValidateDraft(context.Background(), profile, nil, map[string]any{
		"headers": map[string]any{
			"x-test": "abc",
		},
	})
	if err != nil {
		t.Fatalf("ValidateDraft() error = %v", err)
	}
	if result == nil || !result.Authenticated || !result.Attempted {
		t.Fatalf("ValidateDraft() = %+v, want authenticated attempted result", result)
	}
	if profile.CacheEnabled {
		t.Fatal("expected cache to remain disabled after normalization")
	}
}

func TestCustomProfilesDoNotModifySharedRequestBody(t *testing.T) {
	t.Setenv("ALLOW_PRIVATE_URLS", "true")
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Proof struct {
				Identity struct {
					ID string
				}
			}
		}
		id := r.Header.Get("X-Synthetic-Profile")
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil || body.Proof.Identity.ID != id {
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		w.WriteHeader(http.StatusOK)
	}))
	t.Cleanup(server.Close)

	identity := map[string]any{"id": "original"}
	input := map[string]any{"body": map[string]any{
		"proof": map[string]any{"identity": identity},
		"first": "first", "second": "second",
	}}
	validator := NewValidator(nil, nil)
	bothReady := make(chan struct{})
	results := make(chan error, 2)
	for _, id := range []string{"first", "second"} {
		go func() {
			<-bothReady
			secrets := map[string]string{"outboundApiKey": id}
			result, err := validator.ValidateDraft(t.Context(), customBodyProfile(server.URL, id), secrets, input)
			if err == nil && !result.Authenticated {
				err = fmt.Errorf("custom auth profile did not receive its mapped payload (HTTP %d)", result.HTTPStatus)
			}
			results <- err
		}()
	}
	close(bothReady)
	for range 2 {
		if err := <-results; err != nil {
			t.Error(err)
		}
	}
	if identity["id"] != "original" {
		t.Fatal("auth profile modified the original request body")
	}
}

func customBodyProfile(endpoint, source string) *authprofile.Profile {
	mapping := func(input, output string) map[string]any {
		return map[string]any{
			"source": map[string]any{"type": "request_body", "path": input},
			"target": map[string]any{"type": "body", "path": output},
		}
	}
	return &authprofile.Profile{
		Type: authprofile.TypeCustom,
		Config: map[string]any{
			"url":                    endpoint,
			"outboundAuthHeaderName": "X-Synthetic-Profile",
			"body":                   []any{mapping("proof", "proof"), mapping(source, "proof.identity.id")},
		},
	}
}

func TestAuthResponseSize(t *testing.T) {
	const data = `{"ok":true}`
	body := data + strings.Repeat(" ", maxAuthResponseBytes-len(data))
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(body))
		if r.URL.Path == "/extra" {
			_, _ = w.Write([]byte(" "))
		}
	}))
	t.Cleanup(server.Close)
	v := NewValidator(nil, nil)
	for _, path := range []string{"/", "/extra"} {
		req, err := http.NewRequestWithContext(t.Context(), http.MethodGet, server.URL+path, nil)
		if err != nil {
			t.Fatal(err)
		}
		res, err := v.doRequest(req)
		if path == "/" && (err != nil || res == nil || string(res.body) != body) {
			t.Fatalf("expected complete auth response at limit, err = %v", err)
		}
		if path == "/extra" && (res != nil || err == nil || !strings.Contains(err.Error(), "exceeds")) {
			t.Fatalf("expected oversized response to fail before evaluating the success rule, err = %v", err)
		}
	}
}
