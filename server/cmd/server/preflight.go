package main

import (
	"context"
	"fmt"
	"net"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/rendis/feature-evaluator/internal/config"
	"github.com/rendis/feature-evaluator/internal/secrets"
)

const defaultStartupPreflightTimeout = 3 * time.Second

func runStartupPreflight(ctx context.Context, cfg *config.Config) (*secrets.Cipher, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	if strings.TrimSpace(cfg.Postgres.DatabaseURL) == "" {
		return nil, fmt.Errorf("DATABASE_URL is required")
	}
	address, err := redisAddress(cfg.Redis.URI)
	if err != nil {
		return nil, err
	}
	cfg.Redis.URI = address

	// The pool validates the DSN and probes PostgreSQL, including any fallback
	// hosts or Unix sockets. A separate TCP dial would bypass pgx's selection.
	return secrets.NewCipher(cfg.Auth.SecretsMasterKey)
}

var redisHostname = regexp.MustCompile(`^[a-zA-Z0-9_][a-zA-Z0-9_-]*(\.[a-zA-Z0-9_][a-zA-Z0-9_-]*)*\.?$`)

// Validate configuration here. The Redis client's ping decides whether to start degraded.
func redisAddress(raw string) (string, error) {
	address := strings.TrimSpace(raw)
	if address == "" {
		return "", fmt.Errorf("REDIS_URI is required")
	}
	if !strings.Contains(address, ":") {
		address = net.JoinHostPort(address, "6379")
	}
	host, port, err := net.SplitHostPort(address)
	if err != nil || (!redisHostname.MatchString(host) && net.ParseIP(host) == nil) {
		return "", fmt.Errorf("invalid REDIS_URI: expected host:port")
	}
	n, err := strconv.ParseUint(port, 10, 16)
	if err != nil || n == 0 {
		return "", fmt.Errorf("invalid REDIS_URI: expected port between 1 and 65535")
	}
	return address, nil
}
