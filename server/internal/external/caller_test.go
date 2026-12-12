package external

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"net/http/httptrace"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/rendis/feature-evaluator/internal/domain/externalapi"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestApplyRenderedRequestHeadersInjectsDefaultUserAgent(t *testing.T) {
	req, err := http.NewRequest(http.MethodPost, "https://example.com/check", nil)
	if err != nil {
		t.Fatalf("http.NewRequest() error = %v, want nil", err)
	}

	applyRenderedRequestHeaders(req, map[string]string{
		"X-Tenant": "chile",
	}, true)

	if got := req.Header.Get("User-Agent"); got != defaultOutboundUserAgent {
		t.Fatalf("User-Agent = %q, want %q", got, defaultOutboundUserAgent)
	}
	if got := req.Header.Get("Content-Type"); got != "application/json" {
		t.Fatalf("Content-Type = %q, want %q", got, "application/json")
	}
	if got := req.Header.Get("X-Tenant"); got != "chile" {
		t.Fatalf("X-Tenant = %q, want %q", got, "chile")
	}
}

func TestExternalRequestDeadlineAndCancellation(t *testing.T) {
	t.Setenv("ALLOW_PRIVATE_URLS", "true")
	entered := make(chan struct{}, 2)
	server := httptest.NewServer(http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) {
		entered <- struct{}{}
		<-r.Context().Done()
	}))
	t.Cleanup(server.Close)
	caller := NewCaller(nil, nil)
	caller.SetHTTPClient(server.Client())
	rendered := &RenderedRequest{URL: server.URL, Method: http.MethodGet}

	t.Run("deadline", func(t *testing.T) {
		_, err := caller.executeRenderedRequest(t.Context(), rendered, 100*time.Millisecond, "")
		require.ErrorIs(t, err, context.DeadlineExceeded)
		require.NotContains(t, err.Error(), server.URL)
		select {
		case <-entered:
		default:
			t.Fatal("request never reached the test server")
		}
	})
	t.Run("cancellation", func(t *testing.T) {
		ctx, cancel := context.WithTimeout(t.Context(), time.Second)
		defer cancel()
		errs := make(chan error, 1)
		go func() {
			_, err := caller.executeRenderedRequest(ctx, rendered, time.Second, "")
			errs <- err
		}()
		select {
		case <-entered:
			cancel()
		case <-ctx.Done():
			t.Fatal(ctx.Err())
		}
		require.ErrorIs(t, <-errs, context.Canceled)
	})
}

func TestExternalRequestResponseLimitAndConnectionReuse(t *testing.T) {
	t.Setenv("ALLOW_PRIVATE_URLS", "true")
	exact := strings.Repeat("a", maxResponseBytes)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/oversize" {
			_, _ = io.WriteString(w, exact+"a")
			return
		}
		_, _ = io.WriteString(w, exact)
	}))
	t.Cleanup(server.Close)
	caller := NewCaller(nil, nil)
	caller.SetHTTPClient(server.Client())
	for i := range 2 {
		reused := false
		ctx := httptrace.WithClientTrace(t.Context(), &httptrace.ClientTrace{
			GotConn: func(info httptrace.GotConnInfo) { reused = info.Reused },
		})
		got, err := caller.executeRenderedRequest(ctx, &RenderedRequest{URL: server.URL, Method: http.MethodGet}, time.Second, "")
		require.NoError(t, err)
		require.Len(t, got.Body, maxResponseBytes)
		require.Equal(t, i > 0, reused)
	}
	_, err := caller.executeRenderedRequest(t.Context(), &RenderedRequest{URL: server.URL + "/oversize", Method: http.MethodGet}, time.Second, "")
	require.ErrorContains(t, err, "external response exceeds")
}

func TestExternalAPIDiagnosticsMaskConfiguredValues(t *testing.T) {
	t.Setenv("ALLOW_PRIVATE_URLS", "true")
	const fixture = "fixture-value:+/&<"
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		assert.Equal(t, fixture, r.URL.Query().Get("key"))
		assert.Equal(t, "alpha beta+suffix", r.URL.Query().Get("label"))
		assert.Equal(t, "Bearer "+fixture, r.Header.Get("Authorization"))
		assert.Equal(t, "sample", r.Header.Get("X-Label"))
		var request map[string]any
		assert.NoError(t, json.NewDecoder(r.Body).Decode(&request))
		assert.Equal(t, fixture, request["example"])
		assert.Equal(t, true, request["enabled"])
		w.Header().Set("X-Echo", fixture)
		_ = json.NewEncoder(w).Encode(map[string]any{"accepted": true, "echo": fixture})
	}))
	t.Cleanup(server.Close)
	caller := NewCaller(nil, nil)
	caller.SetHTTPClient(server.Client())
	api := &externalapi.ExternalAPI{
		Request: externalapi.RequestConfig{
			Method: http.MethodPost, URLTemplate: server.URL + "?key={{secret.fixture}}&label=alpha%20beta{{label_suffix}}",
			Headers: []externalapi.HeaderTemplate{
				{KeyTemplate: "Authorization", ValueTemplate: "Bearer {{secret.fixture}}"},
				{KeyTemplate: "x-label", ValueTemplate: "overridden"},
				{KeyTemplate: "X-Label", ValueTemplate: "sample"},
			},
			BodyTemplate: map[string]any{"example": "{{secret.fixture}}", "enabled": "{{enabled}}"},
		},
		Params: []externalapi.Param{
			{Name: "enabled", Type: externalapi.ParamTypeBool, Required: true},
			{Name: "label_suffix", Type: externalapi.ParamTypeString, Required: true},
		},
		ExpressionVariables: []externalapi.ExpressionVariable{{Name: "expected", Type: externalapi.ParamTypeBool, Required: true}},
		ResponseValidation: externalapi.ResponseValidation{
			Mode: externalapi.ValidationModeBoth,
			HTTP: externalapi.HTTPValidation{Mode: externalapi.HTTPValidationModeAny2xx},
			Body: externalapi.BodyValidation{Expression: "response.body.accepted && vars.expected"},
		},
	}
	values := map[string]any{"enabled": true, "expected": true, "label_suffix": "+suffix"}
	result, details, err := caller.TestExternalAPI(t.Context(), api, values, map[string]string{"fixture": fixture})
	require.NoError(t, err)
	require.True(t, result.Passed)
	require.Equal(t, redacted, details.Request.Headers["Authorization"])
	require.Equal(t, "sample", details.Request.Headers["X-Label"])
	require.Equal(t, redacted, details.ResponseHeaders["X-Echo"])
	require.Contains(t, details.Request.URL, redacted)
	require.NotContains(t, details.Request.URL, url.QueryEscape(fixture))
	require.Equal(t, map[string]any{"example": redacted, "enabled": true}, details.Request.Body)
	require.Equal(t, map[string]any{"accepted": true, "echo": redacted}, details.ResponseBody)

	// Once the loopback listener is closed the transport should not expose the URL.
	server.Close()
	_, _, err = caller.TestExternalAPI(t.Context(), api, values, map[string]string{"fixture": fixture})
	require.ErrorContains(t, err, "executing external call")
	var transportError *url.Error
	require.True(t, errors.As(err, &transportError))
	require.NotContains(t, err.Error(), server.URL)
}

func TestApplyRenderedRequestHeadersPreservesExplicitUserAgent(t *testing.T) {
	req, err := http.NewRequest(http.MethodGet, "https://example.com/check", nil)
	if err != nil {
		t.Fatalf("http.NewRequest() error = %v, want nil", err)
	}

	applyRenderedRequestHeaders(req, map[string]string{
		"User-Agent": "custom-client/2.0",
	}, false)

	if got := req.Header.Get("User-Agent"); got != "custom-client/2.0" {
		t.Fatalf("User-Agent = %q, want %q", got, "custom-client/2.0")
	}
}

func TestTestExternalAPIIncludesEvaluationDetails(t *testing.T) {
	t.Setenv("ALLOW_PRIVATE_URLS", "true")
	caller := NewCaller(nil, nil)
	caller.httpClient.Transport = roundTripFunc(func(req *http.Request) (*http.Response, error) {
		return &http.Response{
			StatusCode: http.StatusOK,
			Header: http.Header{
				"Content-Type": []string{"application/json"},
			},
			Body:    io.NopCloser(strings.NewReader(`{"approved":true}`)),
			Request: req,
		}, nil
	})

	result, details, err := caller.TestExternalAPI(
		context.Background(),
		&externalapi.ExternalAPI{
			Request: externalapi.RequestConfig{
				Method:      http.MethodPost,
				URLTemplate: "http://127.0.0.1/check",
				BodyTemplate: map[string]any{
					"user_id": "{{user_id}}",
				},
			},
			Params: []externalapi.Param{
				{Name: "user_id", Type: externalapi.ParamTypeString, Required: true, Locations: []externalapi.Location{externalapi.LocationBody}},
			},
			ResponseValidation: externalapi.ResponseValidation{
				Mode: externalapi.ValidationModeBoth,
				HTTP: externalapi.HTTPValidation{Mode: externalapi.HTTPValidationModeAny2xx},
				Body: externalapi.BodyValidation{Expression: `response.body.approved == true`},
			},
		},
		map[string]any{"user_id": "123"},
		nil,
	)
	if err != nil {
		t.Fatalf("TestExternalAPI() error = %v, want nil", err)
	}

	if !result.Passed {
		t.Fatal("result.Passed = false, want true")
	}
	if details == nil {
		t.Fatal("details = nil, want payload")
	}
	if details.Request.Method != http.MethodPost {
		t.Fatalf("details.Request.Method = %q, want %q", details.Request.Method, http.MethodPost)
	}
	if details.Evaluations.Final.Mode != externalapi.ValidationModeBoth {
		t.Fatalf("details.Evaluations.Final.Mode = %q, want %q", details.Evaluations.Final.Mode, externalapi.ValidationModeBoth)
	}
	if !details.Evaluations.HTTP.Applied || !details.Evaluations.Expression.Applied {
		t.Fatalf("details.Evaluations = %#v, want both checks applied", details.Evaluations)
	}
	if details.Evaluations.Expression.Error != nil {
		t.Fatalf("details.Evaluations.Expression.Error = %v, want nil", *details.Evaluations.Expression.Error)
	}
}

func TestTestExternalAPIRejectsPrivateRenderedHost(t *testing.T) {
	t.Setenv("ALLOW_PRIVATE_URLS", "false")

	caller := NewCaller(nil, nil)

	_, _, err := caller.TestExternalAPI(
		context.Background(),
		&externalapi.ExternalAPI{
			Request: externalapi.RequestConfig{
				Method:      http.MethodGet,
				URLTemplate: "http://127.0.0.1/check",
			},
			ResponseValidation: externalapi.ResponseValidation{
				Mode: externalapi.ValidationModeHTTPCode,
				HTTP: externalapi.HTTPValidation{Mode: externalapi.HTTPValidationModeAny2xx},
			},
		},
		nil,
		nil,
	)
	if err == nil {
		t.Fatal("TestExternalAPI() error = nil, want non-nil")
	}
	if !strings.Contains(err.Error(), "SSRF protection: blocked: URL resolves to private/internal IP 127.0.0.1") {
		t.Fatalf("TestExternalAPI() error = %q, want SSRF rejection", err)
	}
}

type roundTripFunc func(*http.Request) (*http.Response, error)

func (fn roundTripFunc) RoundTrip(req *http.Request) (*http.Response, error) {
	return fn(req)
}
