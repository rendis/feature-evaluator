package redis

import (
	"os"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/redis/go-redis/v9"
	"github.com/rendis/feature-evaluator/internal/domain/experiment"
	"github.com/rendis/feature-evaluator/internal/domain/workspace"
	"github.com/stretchr/testify/require"
)

func TestExperimentCacheFollowsFeatureLifecycle(t *testing.T) {
	addr := os.Getenv("REDIS_TEST_ADDR")
	if addr == "" {
		t.Skip("set REDIS_TEST_ADDR to run the Redis integration test")
	}
	ctx := workspace.WithKey(t.Context(), "alpha")
	client := &Client{rdb: redis.NewClient(&redis.Options{Addr: addr, DB: 9})}
	defer client.Close()
	cache := NewExperimentCache(client)
	key := uuid.NewString()
	for _, ws := range []string{"alpha", "beta"} {
		cache.SetRunning(ctx, ws, key, &experiment.Experiment{
			ID: ws, FeatureKey: key, WorkspaceKey: ws, Status: experiment.StatusRunning,
		}, time.Minute)
		defer cache.Invalidate(ctx, ws, key)
		exp, found := cache.GetRunning(ctx, ws, key)
		require.True(t, found)
		require.Equal(t, ws, exp.ID)
	}

	// Deleting a feature cascades to its experiments in PostgreSQL.
	NewCachedFeatureRepo(nil, client).invalidate(ctx, key)
	_, found := cache.GetRunning(ctx, "alpha", key)
	require.False(t, found)
	exp, found := cache.GetRunning(ctx, "beta", key)
	require.True(t, found)
	require.Equal(t, "beta", exp.ID)

	cache.SetRunning(ctx, "beta", key, exp, 100*time.Millisecond)
	require.Eventually(t, func() bool {
		_, found := cache.GetRunning(ctx, "beta", key)
		return !found
	}, time.Second, 10*time.Millisecond)
}
