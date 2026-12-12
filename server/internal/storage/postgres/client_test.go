package postgres

import (
	"context"
	"net"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

func TestStartupConnectionPoolMinimumOverridesDSN(t *testing.T) {
	for _, minimum := range []int32{0, 1} {
		cfg := Config{
			DatabaseURL: "postgres://localhost/db?pool_min_conns=4",
			MinConns:    minimum,
			MaxConns:    2,
		}
		pool, err := cfg.poolConfig()
		require.NoError(t, err)
		require.Equal(t, minimum, pool.MinConns)
		require.Equal(t, cfg.MaxConns, pool.MaxConns)
	}
}

func TestStartupConnectionErrorsDoNotExposeCredentials(t *testing.T) {
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	require.NoError(t, err)
	addr := listener.Addr().String()
	require.NoError(t, listener.Close())
	for _, tc := range []struct{ host, want string }{
		{"localhost:invalid", "invalid DATABASE_URL"},
		{addr, "cannot reach PostgreSQL"},
	} {
		_, err := NewClient(t.Context(), Config{
			DatabaseURL:       "postgres://user:never-log-this@" + tc.host + "/db?sslmode=disable",
			ConnectionTimeout: time.Second,
		})
		require.ErrorContains(t, err, tc.want)
		require.NotContains(t, err.Error(), "never-log-this")
	}
}

func TestStartupConnectionBoundsUnresponsivePostgres(t *testing.T) {
	// TCP is reachable, but no PostgreSQL handshake will be returned.
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	require.NoError(t, err)
	defer func() { _ = listener.Close() }()
	started := time.Now()
	_, err = NewClient(t.Context(), Config{
		DatabaseURL:       "postgres://postgres@" + listener.Addr().String() + "/db?sslmode=disable",
		ConnectionTimeout: 100 * time.Millisecond,
	})
	require.ErrorIs(t, err, context.DeadlineExceeded)
	require.Less(t, time.Since(started), 2*time.Second)
}
