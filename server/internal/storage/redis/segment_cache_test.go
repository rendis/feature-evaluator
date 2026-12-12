package redis

import (
	"os"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/redis/go-redis/v9"
	"github.com/rendis/feature-evaluator/internal/domain/segment"
	"github.com/rendis/feature-evaluator/internal/domain/workspace"
	"github.com/stretchr/testify/require"
)

func TestSegmentKeys(t *testing.T) {
	key := SegmentMemberKey("a", "beta", "v1", "u:1", "2")
	require.NotEqual(t, key, SegmentMemberKey("a", "beta", "v1", "u", "1:2"))
	require.NotEqual(t, key, SegmentMemberKey("b", "beta", "v1", "u:1", "2"))
	require.NotEqual(t, key, SegmentMemberKey("a", "beta", "v2", "u:1", "2"))
	record := SegmentRecordKey("a", "beta", "v1", "u")
	require.NotEqual(t, record, SegmentRecordKey("b", "beta", "v1", "u"))
	require.NotEqual(t, record, SegmentRecordKey("a", "beta", "v2", "u"))
	prefix := strings.TrimSuffix(SegmentPattern("a", "beta"), "*")
	require.True(t, strings.HasPrefix(key, prefix))
	require.True(t, strings.HasPrefix(record, prefix))
	require.False(t, strings.HasPrefix(SegmentRecordKey("a", "beta2", "v1", "u"), prefix))
}

func TestSegmentCacheIsolation(t *testing.T) {
	addr := os.Getenv("REDIS_TEST_ADDR")
	if addr == "" {
		t.Skip("set REDIS_TEST_ADDR to run against an isolated Redis instance")
	}
	client := &Client{rdb: redis.NewClient(&redis.Options{Addr: addr, DB: 7})}
	defer client.Close()
	cache := NewSegmentCache(client)
	key := "segment_" + uuid.NewString()
	a := workspace.WithKey(t.Context(), "a")
	b := workspace.WithKey(t.Context(), "b")
	defer cache.InvalidateSegment(a, key)
	defer cache.InvalidateSegment(b, key)
	require.NoError(t, client.Ping(a))
	cache.SetMembership(a, key, "v1", "user", "tenant", true, time.Minute)
	cache.SetRecord(a, key, "v1", "user", &segment.Record{WorkspaceKey: "a"}, time.Minute)
	member, hit := cache.GetMembership(a, key, "v1", "user", "tenant")
	require.True(t, hit && member)
	_, hit = cache.GetMembership(a, key, "v2", "user", "tenant")
	require.False(t, hit)
	_, hit = cache.GetMembership(b, key, "v1", "user", "tenant")
	require.False(t, hit)
	_, hit = cache.GetRecord(b, key, "v1", "user")
	require.False(t, hit)
	cache.SetMembership(b, key, "v1", "user", "tenant", false, time.Minute)
	cache.SetRecord(b, key, "v1", "user", &segment.Record{WorkspaceKey: "b"}, time.Minute)
	cache.InvalidateSegment(a, key)
	_, hit = cache.GetMembership(a, key, "v1", "user", "tenant")
	require.False(t, hit)
	_, hit = cache.GetRecord(a, key, "v1", "user")
	require.False(t, hit)
	member, hit = cache.GetMembership(b, key, "v1", "user", "tenant")
	require.True(t, hit)
	require.False(t, member)
	record, hit := cache.GetRecord(b, key, "v1", "user")
	require.True(t, hit)
	require.Equal(t, "b", record.WorkspaceKey)
}
