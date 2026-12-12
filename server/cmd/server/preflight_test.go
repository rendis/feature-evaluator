package main

import (
	"context"
	"encoding/base64"
	"fmt"
	"net"
	"strings"
	"testing"
	"time"

	"github.com/rendis/feature-evaluator/internal/config"
	redisclient "github.com/rendis/feature-evaluator/internal/storage/redis"
)

func TestRunStartupPreflightRequiresDependencyEnv(t *testing.T) {
	t.Parallel()

	_, err := runStartupPreflight(context.Background(), &config.Config{})
	if err == nil {
		t.Fatal("expected missing env error")
	}
	if !strings.Contains(err.Error(), "DATABASE_URL is required") {
		t.Fatalf("unexpected error: %v", err)
	}
}

func TestRunStartupPreflightSucceedsWhenDependenciesAreReachable(t *testing.T) {
	t.Parallel()

	pgListener := mustListen(t)
	defer pgListener.Close()
	redisListener := mustListen(t)
	defer redisListener.Close()

	cfg := &config.Config{
		Auth: config.AuthConfig{SecretsMasterKey: base64.StdEncoding.EncodeToString(make([]byte, 32))},
		Postgres: config.PostgresConfig{
			DatabaseURL:     fmt.Sprintf("postgres://postgres:postgres@%s/postgres?sslmode=disable", pgListener.Addr().String()),
			ConnectTimeout:  time.Second,
			MaxConnLifetime: time.Minute,
		},
		Redis: config.RedisConfig{
			URI: redisListener.Addr().String(),
		},
	}

	if _, err := runStartupPreflight(context.Background(), cfg); err != nil {
		t.Fatalf("preflight returned error: %v", err)
	}
}

func TestRunStartupPreflightReportsUnreachableRedis(t *testing.T) {
	t.Parallel()

	pgListener := mustListen(t)
	defer pgListener.Close()
	redisListener := mustListen(t)
	redisAddress := redisListener.Addr().String()
	redisListener.Close()

	cfg := &config.Config{
		Auth: config.AuthConfig{SecretsMasterKey: base64.StdEncoding.EncodeToString(make([]byte, 32))},
		Postgres: config.PostgresConfig{
			DatabaseURL:    fmt.Sprintf("postgres://postgres:postgres@%s/postgres?sslmode=disable", pgListener.Addr().String()),
			ConnectTimeout: time.Second,
		},
		Redis: config.RedisConfig{
			URI: redisAddress,
		},
	}

	if _, err := runStartupPreflight(t.Context(), cfg); err != nil {
		t.Fatalf("preflight blocked degraded startup: %v", err)
	}
	client, err := redisclient.NewClient(t.Context(), cfg.Redis.URI, "")
	if err != nil {
		t.Fatal(err)
	}
	defer client.Close()
	if client.Available() {
		t.Fatal("expected Redis to report degraded mode")
	}
}

func TestPreflightRejectsInvalidMasterKeyBeforeConnecting(t *testing.T) {
	t.Parallel()
	cfg := &config.Config{
		Postgres: config.PostgresConfig{DatabaseURL: "invalid"},
		Redis:    config.RedisConfig{URI: "localhost:6379"},
	}
	for _, value := range []string{"", "not_valid_base64", base64.StdEncoding.EncodeToString(make([]byte, 16))} {
		cfg.Auth.SecretsMasterKey = value
		if _, err := runStartupPreflight(t.Context(), cfg); err == nil || !strings.Contains(err.Error(), "AUTH_SECRETS_MASTER_KEY") {
			t.Fatalf("expected master key error, got %v", err)
		}
	}
}

func TestPreflightLeavesPostgresHostSelectionToPool(t *testing.T) {
	first := mustListen(t)
	firstAddr := first.Addr().String()
	if err := first.Close(); err != nil {
		t.Fatal(err)
	}
	for _, dsn := range []string{
		"postgres://postgres@" + firstAddr + ",127.0.0.1:5432/test?sslmode=disable",
		"host=/tmp port=5432 user=postgres dbname=test",
	} {
		cfg := &config.Config{
			Auth:     config.AuthConfig{SecretsMasterKey: base64.StdEncoding.EncodeToString(make([]byte, 32))},
			Postgres: config.PostgresConfig{DatabaseURL: dsn},
			Redis:    config.RedisConfig{URI: "localhost:6379"},
		}
		if _, err := runStartupPreflight(t.Context(), cfg); err != nil {
			t.Fatalf("unexpected PostgreSQL preflight error: %v", err)
		}
	}
}

func TestRedisAddress(t *testing.T) {
	t.Parallel()
	for raw, want := range map[string]string{
		"redis": "redis:6379", "cache.internal:6380": "cache.internal:6380",
		"[::1]:6379": "[::1]:6379", " 127.0.0.1:6379 ": "127.0.0.1:6379",
	} {
		if got, err := redisAddress(raw); err != nil || got != want {
			t.Errorf("expected %s, got %s, %v", want, got, err)
		}
	}
	for _, raw := range []string{"", ":6379", "host:", "host:abc", "host:0", "host:65536", "bad host:1", "redis://fake@host:1", "fake@host:1", "host:fake"} {
		if _, err := redisAddress(raw); err == nil || !strings.Contains(err.Error(), "REDIS_URI") || strings.Contains(err.Error(), "fake") {
			t.Errorf("expected sanitized REDIS_URI error, got %v", err)
		}
	}
}

func mustListen(t *testing.T) net.Listener {
	t.Helper()

	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen: %v", err)
	}

	go func() {
		for {
			conn, err := listener.Accept()
			if err != nil {
				return
			}
			_ = conn.Close()
		}
	}()

	return listener
}
