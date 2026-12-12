package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"testing"
	"time"

	"github.com/rendis/feature-evaluator/internal/config"
	"github.com/stretchr/testify/require"
)

func TestStartupLogsRespectConfiguration(t *testing.T) {
	previous := slog.Default()
	t.Cleanup(func() { slog.SetDefault(previous) })
	t.Setenv("AUTH_DISABLED", "false")
	t.Setenv("OIDC_ISSUER", "")
	t.Setenv("OIDC_AUDIENCE", "")
	t.Setenv("LOG_FORMAT", "JSON")
	t.Setenv("DATABASE_URL", "postgres://user:never-log-this@localhost/db")
	t.Setenv("AUTH_SECRETS_MASTER_KEY", "never-log-this")
	t.Setenv("REDIS_PASSWORD", "never-log-this")

	for _, tc := range []struct {
		level string
		want  []string
	}{
		{"info", []string{"INFO", "WARN"}},
		{"warn", []string{"WARN"}},
		{"error", nil},
	} {
		t.Setenv("LOG_LEVEL", tc.level)
		var logs bytes.Buffer
		slog.SetDefault(slog.New(slog.NewTextHandler(&logs, nil)))
		cfg, err := config.Load("")
		require.NoError(t, err)
		require.Empty(t, logs.String())
		setupLogging(cfg, &logs)
		require.NotContains(t, logs.String(), "never-log-this")
		decoder := json.NewDecoder(&logs)
		for _, level := range tc.want {
			var record struct{ Level string }
			require.NoError(t, decoder.Decode(&record))
			require.Equal(t, level, record.Level)
		}
		require.False(t, decoder.More())
	}
}

func TestSuperviseReturnsStartupFailure(t *testing.T) {
	failure := errors.New("listener unavailable")
	require.ErrorIs(t, supervise(t.Context(), time.Second, func() error { return failure }), failure)
}

func TestSuperviseBoundsShutdown(t *testing.T) {
	ctx, stop := context.WithCancel(t.Context())
	release, exited := make(chan struct{}), make(chan struct{})
	err := supervise(ctx, 25*time.Millisecond, func() error {
		defer close(exited)
		stop()
		<-release
		return nil
	})
	close(release)
	<-exited
	require.ErrorIs(t, err, context.DeadlineExceeded)
}
