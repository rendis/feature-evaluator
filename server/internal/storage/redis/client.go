package redis

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"strings"
	"sync"
	"time"

	"github.com/redis/go-redis/v9"
)

// Client wraps the Redis client with circuit breaker for fail-open behavior.
type Client struct {
	rdb *redis.Client

	mu          sync.RWMutex
	circuitOpen bool
	recovering  bool
	errorCount  int
	lastError   time.Time
	openUntil   time.Time

	// OnCacheAccess is an optional hook called on cache Get for feature keys.
	// hit is true when a value was found.
	OnCacheAccess func(ctx context.Context, hit bool)
}

// CircuitState exposes the current circuit breaker status.
type CircuitState struct {
	Open      bool
	OpenUntil time.Time
}

const (
	maxErrors      = 3
	cooldownPeriod = 30 * time.Second
	errorWindow    = 10 * time.Second
)

var errCircuitBreakerOpen = errors.New("redis circuit breaker open")

// NewClient creates a new Redis client and verifies the connection.
func NewClient(ctx context.Context, addr, password string) (*Client, error) {
	rdb := redis.NewClient(&redis.Options{
		Addr:     addr,
		Password: password,
		// Cache reads can fall back to PostgreSQL. Replaying a metrics or
		// rate-limit command after a lost reply can also count it twice.
		MaxRetries:            -1,
		DialerRetries:         1,
		DialerRetryTimeout:    time.Millisecond,
		DialTimeout:           500 * time.Millisecond,
		PoolTimeout:           250 * time.Millisecond,
		ReadTimeout:           time.Second,
		WriteTimeout:          time.Second,
		PoolSize:              20,
		ContextTimeoutEnabled: true,
	})

	if err := rdb.Ping(ctx).Err(); err != nil {
		slog.Warn("Redis unavailable, operating in degraded mode", "error", err)
		return &Client{rdb: rdb, circuitOpen: true, openUntil: time.Now().Add(cooldownPeriod)}, nil
	}

	slog.Info("connected to Redis", "addr", addr)
	return &Client{rdb: rdb}, nil
}

// Available returns true if Redis circuit is closed and available.
func (c *Client) Available() bool {
	c.mu.RLock()
	defer c.mu.RUnlock()

	return !c.circuitOpen
}

// recordError tracks errors and opens circuit if threshold reached.
func (c *Client) recordError(ctx context.Context) {
	if ctx.Err() != nil {
		return
	}
	c.mu.Lock()
	defer c.mu.Unlock()

	now := time.Now()
	if now.Sub(c.lastError) > errorWindow {
		c.errorCount = 0
	}
	c.errorCount++
	c.lastError = now

	if c.errorCount >= maxErrors {
		c.circuitOpen = true
		c.openUntil = now.Add(cooldownPeriod)
		slog.Warn("Redis circuit breaker opened", "cooldown", cooldownPeriod)
	}
}

// recordSuccess resets error tracking.
func (c *Client) recordSuccess() {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.errorCount = 0
	c.circuitOpen = false
	c.openUntil = time.Time{}
}

// CanUse checks availability for a pending operation. Only one caller probes
// Redis after cooldown, using the operation's existing deadline.
func (c *Client) CanUse(ctx context.Context) bool {
	return ctx.Err() == nil && (c.Available() || c.tryRecover(ctx))
}

// Only one caller probes Redis after a cooldown. Other requests can use the
// backing store immediately instead of queuing behind a network operation.
func (c *Client) tryRecover(ctx context.Context) bool {
	c.mu.Lock()
	if !c.circuitOpen || c.recovering || time.Now().Before(c.openUntil) {
		available := !c.circuitOpen
		c.mu.Unlock()
		return available
	}
	c.recovering = true
	c.mu.Unlock()

	err := c.rdb.Ping(ctx).Err()
	c.mu.Lock()
	c.recovering = false
	if err == nil {
		c.circuitOpen = false
		c.openUntil = time.Time{}
		c.errorCount = 0
	} else if ctx.Err() == nil && c.circuitOpen {
		c.openUntil = time.Now().Add(cooldownPeriod)
	}
	c.mu.Unlock()
	if err != nil {
		return false
	}
	slog.Info("Redis circuit breaker recovered")
	return true
}

// Get retrieves a value from Redis. Returns empty string if unavailable.
func (c *Client) Get(ctx context.Context, key string) (string, error) {
	if !c.CanUse(ctx) {
		return "", nil
	}

	val, err := c.rdb.Get(ctx, key).Result()
	if err == redis.Nil {
		c.recordSuccess()
		if c.OnCacheAccess != nil && strings.HasPrefix(key, featureKeyPrefix) {
			c.OnCacheAccess(ctx, false)
		}
		return "", nil
	}
	if err != nil {
		c.recordError(ctx)
		return "", nil // fail-open
	}
	c.recordSuccess()
	if c.OnCacheAccess != nil && strings.HasPrefix(key, featureKeyPrefix) {
		c.OnCacheAccess(ctx, true)
	}
	return val, nil
}

// Set stores a value in Redis with TTL. Silently fails if unavailable.
func (c *Client) Set(ctx context.Context, key string, value any, ttl time.Duration) error {
	if !c.CanUse(ctx) {
		return nil
	}

	if err := c.rdb.Set(ctx, key, value, ttl).Err(); err != nil {
		c.recordError(ctx)
		return nil // fail-open
	}
	c.recordSuccess()
	return nil
}

// Del deletes one or more keys. Silently fails if unavailable.
func (c *Client) Del(ctx context.Context, keys ...string) error {
	if !c.CanUse(ctx) {
		return nil
	}

	if err := c.rdb.Del(ctx, keys...).Err(); err != nil {
		c.recordError(ctx)
		return nil // fail-open
	}
	c.recordSuccess()
	return nil
}

// DelPattern deletes keys matching a pattern. Silently fails if unavailable.
func (c *Client) DelPattern(ctx context.Context, pattern string) error {
	if !c.CanUse(ctx) {
		return nil
	}

	const batchSize = 128
	iter := c.rdb.Scan(ctx, 0, pattern, batchSize).Iterator()
	keys := make([]string, 0, batchSize)
	for iter.Next(ctx) {
		keys = append(keys, iter.Val())
		if len(keys) == batchSize {
			if err := c.rdb.Del(ctx, keys...).Err(); err != nil {
				c.recordError(ctx)
				return nil
			}
			keys = keys[:0]
		}
	}
	if err := iter.Err(); err != nil {
		c.recordError(ctx)
		return nil
	}
	if len(keys) > 0 {
		return c.Del(ctx, keys...)
	}
	c.recordSuccess()
	return nil
}

// Underlying returns the raw redis.Client for libraries that need it (e.g. redis_rate).
func (c *Client) Underlying() *redis.Client {
	return c.rdb
}

// CircuitState returns the current circuit breaker state.
func (c *Client) CircuitState() CircuitState {
	c.mu.RLock()
	defer c.mu.RUnlock()

	return CircuitState{
		Open:      c.circuitOpen,
		OpenUntil: c.openUntil,
	}
}

// Ping checks if Redis is reachable.
func (c *Client) Ping(ctx context.Context) error {
	if c.CircuitState().Open {
		if !c.tryRecover(ctx) {
			return errCircuitBreakerOpen
		}
		return nil
	}

	if err := c.rdb.Ping(ctx).Err(); err != nil {
		c.recordError(ctx)
		return err
	}
	c.recordSuccess()
	return nil
}

// Close disconnects the Redis client.
func (c *Client) Close() error {
	slog.Info("disconnecting from Redis")
	return c.rdb.Close()
}

// Keys for the cache.
const (
	// FeatureKey returns the Redis key for a feature config cache.
	featureKeyPrefix = "fe:feature:"
	// MemberKey returns the Redis key for a member cache.
	memberKeyPrefix = "fe:member:"
	// ExternalCallKey prefix for external call result cache.
	externalCallPrefix = "fe:ext:"
	// AuthProfileValidationKey prefix for auth profile validation cache.
	authProfileValidationPrefix = "fe:authv:"
	// AuthProfileTokenKey prefix for auth profile token/header cache.
	//nolint:gosec // Redis key prefix, not a token or credential.
	authProfileTokenPrefix = "fe:authtok:"
)

// FeatureKey returns the Redis key for caching a feature.
func FeatureKey(key string) string {
	return fmt.Sprintf("%s%s", featureKeyPrefix, key)
}

// FeatureWorkspaceKey returns the Redis key for caching a feature within a workspace.
func FeatureWorkspaceKey(workspaceKey, key string) string {
	return fmt.Sprintf("%s%s:%s", featureKeyPrefix, workspaceKey, key)
}

// MemberKey returns the Redis key for caching a member.
func MemberKey(email string) string {
	return fmt.Sprintf("%s%s", memberKeyPrefix, email)
}

// Hex-encode key components so separators and Redis glob characters are literal.
func segmentPrefix(workspaceKey, segmentKey string) string {
	return fmt.Sprintf("fe:segment:%x:%x:", workspaceKey, segmentKey)
}

// SegmentMemberKey returns the Redis key for caching segment membership.
func SegmentMemberKey(workspaceKey, segmentKey, datasetVersion, userID, tenantID string) string {
	return fmt.Sprintf("%sm:%x:%x:%x", segmentPrefix(workspaceKey, segmentKey), datasetVersion, userID, tenantID)
}

// SegmentRecordKey returns the Redis key for caching a segment record lookup.
func SegmentRecordKey(workspaceKey, segmentKey, datasetVersion, recordKey string) string {
	return fmt.Sprintf("%sr:%x:%x", segmentPrefix(workspaceKey, segmentKey), datasetVersion, recordKey)
}

// ExternalCallKey returns the Redis key for caching external call results.
func ExternalCallKey(hash string) string {
	return fmt.Sprintf("%s%s", externalCallPrefix, hash)
}

// AuthProfileValidationKey returns the Redis key for auth profile validation cache.
func AuthProfileValidationKey(workspaceKey, profileKey string, version int, fingerprint string) string {
	return fmt.Sprintf("%s%s:%s:%d:%s", authProfileValidationPrefix, workspaceKey, profileKey, version, fingerprint)
}

// AuthProfileTokenKey returns the Redis key for auth profile token/header cache.
func AuthProfileTokenKey(workspaceKey, profileKey string, version int) string {
	return fmt.Sprintf("%s%s:%s:%d", authProfileTokenPrefix, workspaceKey, profileKey, version)
}

// SegmentPattern matches all dataset versions of one segment in one workspace.
func SegmentPattern(workspaceKey, segmentKey string) string {
	return segmentPrefix(workspaceKey, segmentKey) + "*"
}
