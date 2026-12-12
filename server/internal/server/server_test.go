package server

import (
	"context"
	"net"
	"net/http"
	"os"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/rendis/feature-evaluator/internal/config"
	"github.com/rendis/feature-evaluator/internal/domain/background"
	evalmetrics "github.com/rendis/feature-evaluator/internal/domain/metrics"
	"github.com/rendis/feature-evaluator/internal/domain/workspace"
	redisclient "github.com/rendis/feature-evaluator/internal/storage/redis"
	"github.com/stretchr/testify/require"
)

func loopback(t *testing.T) net.Listener {
	t.Helper()
	var lc net.ListenConfig
	l, err := lc.Listen(t.Context(), "tcp", "127.0.0.1:0")
	require.NoError(t, err)
	return l
}

func TestRunDoesNotStartWorkersOnBindFailure(t *testing.T) {
	l := loopback(t)
	defer l.Close()
	s := &Server{httpServer: &http.Server{Addr: l.Addr().String(), ReadHeaderTimeout: time.Second}}
	require.ErrorContains(t, s.Run(t.Context()), "listening for HTTP")
}

func TestServeDrainsAcceptedRequest(t *testing.T) {
	addr := os.Getenv("REDIS_TEST_ADDR")
	online := addr != ""
	if !online {
		unavailable := loopback(t)
		addr = unavailable.Addr().String()
		require.NoError(t, unavailable.Close())
	}
	cache, err := redisclient.NewClient(t.Context(), addr, "")
	require.NoError(t, err)
	defer cache.Close()
	require.Equal(t, online, cache.Available())

	key := uuid.NewString()
	wsCtx := workspace.WithKey(t.Context(), key)
	metrics := evalmetrics.NewCollector(cache)
	s := &Server{
		cfg:              &config.Config{Server: config.ServerConfig{ShutdownTimeout: 5 * time.Second}},
		httpServer:       &http.Server{ReadHeaderTimeout: time.Second},
		metricsCollector: metrics,
		observability:    evalmetrics.NewObservabilityService(cache, nil, nil),
	}
	ctx, stop := context.WithCancel(t.Context())
	defer stop()
	draining, release := make(chan struct{}), make(chan struct{})
	wrote := make(chan string, 1)
	s.httpServer.RegisterOnShutdown(func() { close(draining) })
	s.httpServer.Handler = http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		stop() // Simulate SIGTERM while a request is already running.
		<-draining
		requestCtx := workspace.WithKey(r.Context(), key)
		metrics.RecordCacheAccess(requestCtx, true)
		background.Go(requestCtx, func(task context.Context) {
			select {
			case <-release:
				wrote <- workspace.KeyFromContext(task)
			case <-task.Done():
				wrote <- "expired"
			}
		})
		if requestCtx.Err() == nil {
			w.WriteHeader(http.StatusAccepted)
		}
	})
	l := loopback(t)
	done := make(chan error, 1)
	go func() { done <- s.serve(ctx, l) }()
	client := http.Client{Timeout: 5 * time.Second}
	resp, err := client.Get("http://" + l.Addr().String())
	close(release)
	require.NoError(t, err)
	require.NoError(t, resp.Body.Close())
	require.Equal(t, http.StatusAccepted, resp.StatusCode)
	require.NoError(t, <-done)
	require.Len(t, wrote, 1, "server returned before completing the accepted write")
	require.Equal(t, key, <-wrote)
	if online {
		day := time.Now().UTC().Format(time.DateOnly)
		require.EqualValues(t, 1, metrics.CacheHits(wsCtx, day))
		require.NoError(t, cache.Del(wsCtx, "fe:m:ws:"+key+":cache:hit:{"+day+"}"))
	}
}
