package main

import (
	"context"
	"flag"
	"fmt"
	"io"
	"log/slog"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/rendis/feature-evaluator/internal/config"
	"github.com/rendis/feature-evaluator/internal/server"
	"github.com/rendis/feature-evaluator/internal/storage/postgres"
	redisclient "github.com/rendis/feature-evaluator/internal/storage/redis"
)

// @title Feature Evaluator API
// @version 1.0
// @description Feature flag system with rule-based evaluation, segment targeting, pack-based feature bundling, and A/B experiments.
// @BasePath /features

// @securityDefinitions.apikey BearerAuth
// @in header
// @name Authorization
// @description Type "Bearer" followed by a space and JWT token

// @securityDefinitions.apikey ApiKeyAuth
// @in header
// @name X-Api-Key
// @description API key for evaluation or admin access

func main() {
	envFile := flag.String("env-file", "", "optional path to a dotenv configuration file")
	flag.Parse()
	cfg, err := config.Load(*envFile)
	if err != nil {
		slog.Error("loading config", "error", err)
		os.Exit(1)
	}
	setupLogging(cfg, os.Stdout)

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	err = supervise(ctx, cfg.Server.ShutdownTimeout, func() error { return run(ctx, cfg) })
	stop()
	if err != nil {
		slog.Error("server stopped with an error", "error", err)
		os.Exit(1)
	}
	slog.Info("server stopped")
}

// One deadline covers the HTTP drain, background writes and client shutdown.
// Only the serving goroutine closes resources, never a concurrent timeout path.
func supervise(ctx context.Context, timeout time.Duration, serve func() error) error {
	done := make(chan error, 1)
	go func() { done <- serve() }()
	select {
	case err := <-done:
		return err
	case <-ctx.Done():
	}
	select {
	case err := <-done:
		return err
	case <-time.After(timeout):
		return fmt.Errorf("graceful shutdown exceeded %s: %w", timeout, context.DeadlineExceeded)
	}
}

func run(ctx context.Context, cfg *config.Config) error {
	secretCipher, err := runStartupPreflight(ctx, cfg)
	if err != nil {
		return fmt.Errorf("startup preflight failed: %w", err)
	}

	// Connect to PostgreSQL
	postgresDB, err := postgres.NewClient(ctx, postgres.Config{
		DatabaseURL:       cfg.Postgres.DatabaseURL,
		MaxConns:          cfg.Postgres.MaxConns,
		MinConns:          cfg.Postgres.MinConns,
		MaxConnLifetime:   cfg.Postgres.MaxConnLifetime,
		MaxConnIdleTime:   cfg.Postgres.MaxConnIdleTime,
		HealthcheckPeriod: cfg.Postgres.HealthcheckPeriod,
		ConnectionTimeout: cfg.Postgres.ConnectTimeout,
	})
	if err != nil {
		return fmt.Errorf("connecting to PostgreSQL: %w", err)
	}
	defer postgresDB.Close()

	if err := postgres.RunMigrations(ctx, postgresDB); err != nil {
		return fmt.Errorf("running migrations: %w", err)
	}

	redisCtx, cancel := context.WithTimeout(ctx, defaultStartupPreflightTimeout)
	redis, err := redisclient.NewClient(redisCtx, cfg.Redis.URI, cfg.Redis.RedisPassword)
	cancel()
	if err != nil {
		return fmt.Errorf("connecting to Redis: %w", err)
	}
	defer func() {
		if err := redis.Close(); err != nil {
			slog.Error("Redis disconnect error", "error", err)
		}
	}()

	srv, err := server.New(ctx, cfg, postgresDB, redis, secretCipher)
	if err != nil {
		return fmt.Errorf("creating server: %w", err)
	}
	return srv.Run(ctx)
}

func setupLogging(cfg *config.Config, output io.Writer) {
	var level slog.Level
	switch cfg.Log.Level {
	case "debug":
		level = slog.LevelDebug
	case "warn":
		level = slog.LevelWarn
	case "error":
		level = slog.LevelError
	default:
		level = slog.LevelInfo
	}

	opts := &slog.HandlerOptions{Level: level}

	var h slog.Handler
	if cfg.Log.Format == "json" {
		h = slog.NewJSONHandler(output, opts)
	} else {
		h = slog.NewTextHandler(output, opts)
	}

	slog.SetDefault(slog.New(h))
	slog.Info("configuration loaded",
		"server.port", cfg.Server.Port,
		"postgres.maxConns", cfg.Postgres.MaxConns,
		"auth.disabled", cfg.Auth.Disabled,
		"cors.originCount", len(cfg.CORS.AllowOrigins),
	)
	if !cfg.Auth.Disabled && cfg.OIDC.Issuer == "" {
		slog.Warn("admin OIDC is not configured, bearer access is unavailable")
	}
}
