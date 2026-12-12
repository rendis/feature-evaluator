package postgres

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"time"

	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
)

// Client wraps the PostgreSQL connection pool.
type Client struct {
	pool *pgxpool.Pool
}

// Config configures the PostgreSQL client.
type Config struct {
	DatabaseURL       string
	MaxConns          int32
	MinConns          int32
	MaxConnLifetime   time.Duration
	HealthcheckPeriod time.Duration
	MaxConnIdleTime   time.Duration
	ConnectionTimeout time.Duration
}

func (cfg Config) poolConfig() (*pgxpool.Config, error) {
	if cfg.DatabaseURL == "" {
		return nil, fmt.Errorf("DATABASE_URL is required")
	}

	poolCfg, err := pgxpool.ParseConfig(cfg.DatabaseURL)
	if err != nil {
		// The parser may include the original DSN or a query parameter in err.
		return nil, fmt.Errorf("invalid DATABASE_URL")
	}

	if cfg.MaxConns > 0 {
		poolCfg.MaxConns = cfg.MaxConns
	}
	// Zero is a valid configured minimum, including when the DSN sets a floor.
	poolCfg.MinConns = cfg.MinConns
	if cfg.MaxConnLifetime > 0 {
		poolCfg.MaxConnLifetime = cfg.MaxConnLifetime
	}
	if cfg.MaxConnIdleTime > 0 {
		poolCfg.MaxConnIdleTime = cfg.MaxConnIdleTime
	}
	if cfg.HealthcheckPeriod > 0 {
		poolCfg.HealthCheckPeriod = cfg.HealthcheckPeriod
	}
	if cfg.ConnectionTimeout > 0 {
		poolCfg.ConnConfig.ConnectTimeout = cfg.ConnectionTimeout
	}
	if poolCfg.ConnConfig.ConnectTimeout <= 0 {
		poolCfg.ConnConfig.ConnectTimeout = 10 * time.Second
	}
	return poolCfg, nil
}

// NewClient creates and validates a PostgreSQL pool.
func NewClient(ctx context.Context, cfg Config) (*Client, error) {
	poolCfg, err := cfg.poolConfig()
	if err != nil {
		return nil, err
	}
	pool, err := pgxpool.NewWithConfig(ctx, poolCfg)
	if err != nil {
		return nil, fmt.Errorf("creating PostgreSQL pool: %w", err)
	}

	pingCtx, cancel := context.WithTimeout(ctx, poolCfg.ConnConfig.ConnectTimeout)
	defer cancel()

	if err := pool.Ping(pingCtx); err != nil {
		pool.Close()
		return nil, startupConnectionError(err)
	}

	slog.Info("connected to PostgreSQL")

	return &Client{pool: pool}, nil
}

// Avoid including credentials, connection parameters or server-provided text
// in startup logs. Keep cancellation and timeout errors identifiable.
func startupConnectionError(err error) error {
	var pgErr *pgconn.PgError
	switch {
	case errors.Is(err, context.Canceled):
		return context.Canceled
	case errors.As(err, &pgErr):
		return fmt.Errorf("PostgreSQL rejected the connection (SQLSTATE %s)", pgErr.Code)
	case errors.Is(err, context.DeadlineExceeded) || pgconn.Timeout(err):
		return fmt.Errorf("cannot reach PostgreSQL within the connection timeout: %w", context.DeadlineExceeded)
	default:
		return fmt.Errorf("cannot reach PostgreSQL, check DATABASE_URL and database availability")
	}
}

// Close shuts down the PostgreSQL pool.
func (c *Client) Close() {
	if c == nil || c.pool == nil {
		return
	}

	slog.Info("closing PostgreSQL pool")
	c.pool.Close()
}

// Ping checks if PostgreSQL is reachable.
func (c *Client) Ping(ctx context.Context) error {
	return c.pool.Ping(ctx)
}
