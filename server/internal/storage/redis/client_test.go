package redis

import (
	"context"
	"os"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/redis/go-redis/v9"
	"github.com/stretchr/testify/require"
)

func TestConcurrentCircuitRecovery(t *testing.T) {
	c := &Client{circuitOpen: true, openUntil: time.Now().Add(time.Hour)}
	ctx := t.Context()
	var wg sync.WaitGroup
	wg.Go(func() {
		for range 1000 {
			c.tryRecover(ctx)
		}
	})
	for range 1000 {
		c.recordSuccess()
	}
	wg.Wait()
	if !c.tryRecover(ctx) {
		t.Fatal("circuit should stay closed after success")
	}
}

type redisCommandCounts struct {
	pings         atomic.Int32
	largestDelete atomic.Int64
}

func (*redisCommandCounts) DialHook(next redis.DialHook) redis.DialHook { return next }
func (*redisCommandCounts) ProcessPipelineHook(next redis.ProcessPipelineHook) redis.ProcessPipelineHook {
	return next
}
func (c *redisCommandCounts) ProcessHook(next redis.ProcessHook) redis.ProcessHook {
	return func(ctx context.Context, cmd redis.Cmder) error {
		switch cmd.Name() {
		case "ping":
			c.pings.Add(1)
		case "del":
			c.largestDelete.Store(max(c.largestDelete.Load(), int64(len(cmd.Args())-1)))
		}
		return next(ctx, cmd)
	}
}

func integrationRedis(t *testing.T) (*Client, *redisCommandCounts) {
	t.Helper()
	addr := os.Getenv("REDIS_TEST_ADDR")
	if addr == "" {
		t.Skip("set REDIS_TEST_ADDR to run the Redis integration test")
	}
	client, err := NewClient(t.Context(), addr, "")
	require.NoError(t, err)
	t.Cleanup(func() { require.NoError(t, client.Close()) })
	require.True(t, client.Available())
	counts := &redisCommandCounts{}
	client.rdb.AddHook(counts)
	return client, counts
}

// RecoverableTestClient gives consumer tests a real Redis connection with an
// expired circuit cooldown, without delaying the suite or stopping Redis.
func RecoverableTestClient(t *testing.T) (*Client, func() int32) {
	t.Helper()
	client, counts := integrationRedis(t)
	client.circuitOpen = true
	client.openUntil = time.Now().Add(-time.Second)
	return client, counts.pings.Load
}

func TestCacheReadRecoversWithOnePing(t *testing.T) {
	client, counts := integrationRedis(t)
	ctx := t.Context()
	key := "fe:test:" + uuid.NewString()
	require.NoError(t, client.Set(ctx, key, "found", time.Minute))
	defer func() { require.NoError(t, client.Del(ctx, key)) }()
	cancelled, cancel := context.WithCancel(ctx)
	cancel()
	for range maxErrors {
		client.recordError(cancelled)
	}
	require.True(t, client.Available())
	for range maxErrors {
		client.recordError(ctx)
	}
	value, err := client.Get(ctx, key)
	require.NoError(t, err)
	require.Empty(t, value)
	require.False(t, client.Available())
	require.Zero(t, counts.pings.Load())
	client.openUntil = time.Now().Add(-time.Second)
	var wg sync.WaitGroup
	for range 20 {
		wg.Go(func() { _, _ = client.Get(ctx, key) })
	}
	wg.Wait()
	require.True(t, client.Available())
	require.EqualValues(t, 1, counts.pings.Load())
	require.Equal(t, CircuitState{}, client.CircuitState())
	value, err = client.Get(ctx, key)
	require.NoError(t, err)
	require.Equal(t, "found", value)
}

func TestCachePatternInvalidationUsesBoundedBatches(t *testing.T) {
	client, counts := integrationRedis(t)
	ctx := t.Context()
	prefix := "fe:test:" + uuid.NewString() + ":"
	keys := make([]string, 513)
	pipe := client.rdb.Pipeline()
	for i := range keys {
		keys[i] = prefix + uuid.NewString()
		pipe.Set(ctx, keys[i], "1", time.Minute)
	}
	_, err := pipe.Exec(ctx)
	require.NoError(t, err)
	require.NoError(t, client.DelPattern(ctx, prefix+"*"))
	count, err := client.rdb.Exists(ctx, keys...).Result()
	require.NoError(t, err)
	require.Zero(t, count)
	require.EqualValues(t, 128, counts.largestDelete.Load())
}
