package external

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strconv"
	"sync/atomic"
	"testing"
	"time"

	"github.com/rendis/feature-evaluator/internal/domain/externalapi"
	"github.com/rendis/feature-evaluator/internal/domain/feature"
	"github.com/rendis/feature-evaluator/internal/domain/workspace"
	redisclient "github.com/rendis/feature-evaluator/internal/storage/redis"
	"github.com/sony/gobreaker/v2"
	"github.com/stretchr/testify/require"
)

func TestExternalCallCacheIsolation(t *testing.T) {
	caller := NewCaller(&redisclient.Client{}, nil)
	ctx := workspace.WithKey(t.Context(), "one")
	api := &externalapi.ExternalAPI{ID: "api", Version: 1}
	binding := feature.ExternalAPIBinding{CacheEnabled: true, CacheTTL: 3600}
	params := map[string]any{"user": "alice"}
	key := caller.externalCallCacheKey(ctx, api, binding, params)
	require.NotEmpty(t, key)
	require.Equal(t, key, caller.externalCallCacheKey(ctx, api, binding, params))
	require.NotEqual(t, key, caller.externalCallCacheKey(workspace.WithKey(ctx, "two"), api, binding, params))
	require.NotEqual(t, key, caller.externalCallCacheKey(ctx, api, binding, map[string]any{"user": "bob"}))
	binding.CacheTTL = 30
	short := caller.externalCallCacheKey(ctx, api, binding, params)
	require.NotEmpty(t, short)
	require.NotEqual(t, key, short, "a shorter TTL must not reuse the one-hour result")
	api.Version++
	require.NotEqual(t, short, caller.externalCallCacheKey(ctx, api, binding, params))
	binding.CacheEnabled = false
	require.Empty(t, caller.externalCallCacheKey(ctx, api, binding, params))
}

func TestExternalCircuitIsolatesInFlightRevisions(t *testing.T) {
	t.Setenv("ALLOW_PRIVATE_URLS", "true")
	started, release := make(chan struct{}), make(chan struct{})
	var healthy atomic.Bool
	server := httptest.NewServer(http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/old" {
			close(started)
			select {
			case <-release:
			case <-r.Context().Done():
			}
		} else if !healthy.Load() {
			panic(http.ErrAbortHandler) // Simulate a dropped connection before headers.
		}
	}))
	t.Cleanup(server.Close)
	ctx, cancel := context.WithTimeout(workspace.WithKey(t.Context(), "one"), 5*time.Second)
	defer cancel()
	caller := NewCaller(nil, nil)
	call := func(ctx context.Context, version int, path string) error {
		api := &externalapi.ExternalAPI{
			ID: "api", Key: "lookup", Version: version,
			Request: externalapi.RequestConfig{URLTemplate: server.URL + path, Method: http.MethodGet},
			ResponseValidation: externalapi.ResponseValidation{
				Mode: externalapi.ValidationModeHTTPCode,
				HTTP: externalapi.HTTPValidation{Mode: externalapi.HTTPValidationModeAny2xx},
			},
		}
		_, err := caller.CallExternalAPI(ctx, api, feature.ExternalAPIBinding{}, nil, nil)
		return err
	}
	done := make(chan error, 1)
	go func() { done <- call(ctx, 1, "/old") }()
	select {
	case <-started:
	case err := <-done:
		t.Fatalf("old revision returned before reaching server: %v", err)
	}
	for range 2 {
		require.Error(t, call(ctx, 2, "/new"))
	}
	close(release)
	require.NoError(t, <-done)
	// Completing the old call must not reset revision 2's failure count.
	require.Error(t, call(ctx, 2, "/new"))
	healthy.Store(true)
	require.ErrorIs(t, call(ctx, 2, "/new"), gobreaker.ErrOpenState)
	require.NoError(t, call(workspace.WithKey(ctx, "two"), 2, "/new"))
	require.NoError(t, call(ctx, 3, "/new"))
	require.ErrorIs(t, call(ctx, 2, "/new"), gobreaker.ErrOpenState)
}

func TestExternalCircuitCountsOnlyUpstreamTimeouts(t *testing.T) {
	t.Setenv("ALLOW_PRIVATE_URLS", "true")
	server := httptest.NewServer(http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) {
		<-r.Context().Done()
	}))
	t.Cleanup(server.Close)
	caller := NewCaller(nil, nil)
	req := &RenderedRequest{URL: server.URL, Method: http.MethodGet}
	for range 3 {
		ctx, cancel := context.WithTimeout(t.Context(), 50*time.Millisecond)
		_, err := caller.executeRenderedRequest(ctx, req, time.Second, "api")
		cancel()
		require.ErrorIs(t, err, context.DeadlineExceeded)
	}
	for range 3 {
		_, err := caller.executeRenderedRequest(t.Context(), req, 50*time.Millisecond, "api")
		require.ErrorIs(t, err, context.DeadlineExceeded)
	}
	_, err := caller.executeRenderedRequest(t.Context(), req, time.Second, "api")
	require.ErrorIs(t, err, gobreaker.ErrOpenState)
}

func TestExternalCircuitRetention(t *testing.T) {
	manager := NewCircuitBreakerManager()
	oldest := manager.get("one", "old")
	active := manager.get("one", "active")
	for i := range maxCircuitBreakers - 1 {
		manager.get("one", strconv.Itoa(i))
	}
	require.Equal(t, maxCircuitBreakers, manager.breakers.Len())
	require.Same(t, active, manager.get("one", "active"))
	require.NotSame(t, oldest, manager.get("one", "old"))
}
