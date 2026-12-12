package postgres

import (
	"context"
	"os"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/rendis/feature-evaluator/internal/domain/segment"
	"github.com/rendis/feature-evaluator/internal/storage/redis"
	"github.com/rendis/feature-evaluator/pkg/apierror"
	"github.com/stretchr/testify/require"
)

func TestSegmentLookupSnapshot(t *testing.T) {
	client, ctx := newIntegrationClient(t)
	var cache segment.Cache
	if addr := os.Getenv("REDIS_TEST_ADDR"); addr != "" {
		conn, err := redis.NewClient(ctx, addr, "")
		require.NoError(t, err)
		t.Cleanup(func() { require.NoError(t, conn.Close()) })
		cache = redis.NewSegmentCache(conn)
	}
	writer := segment.NewService(NewSegmentRepo(client), NewSegmentRecordRepo(client), cache)
	writer.SetTxManager(client)
	for _, lookup := range []string{"membership", "attributes", "removed"} {
		t.Run(lookup, func(t *testing.T) {
			key := segment.NormalizeKey("lookup-" + uuid.NewString())
			require.NoError(t, writer.Create(ctx, &segment.Segment{
				Key: key, Name: "Lookup", MembershipCacheEnabled: true, RecordCacheEnabled: true,
			}))
			if cache != nil {
				t.Cleanup(func() { cache.InvalidateSegment(ctx, key) })
			}
			old := replaceLookupRecord(ctx, t, writer, key, "alice", "old")
			var current string
			// Commit a replacement on a second connection after the cache settings
			// were read, before loading the record on a cache miss.
			trace := &featureReadTrace{afterFirst: func() {
				id := "alice"
				if lookup == "removed" {
					id = "bob"
				}
				current = replaceLookupRecord(ctx, t, writer, key, id, "new")
			}}
			cfg := client.pool.Config()
			cfg.ConnConfig.Tracer = trace
			pool, err := pgxpool.NewWithConfig(ctx, cfg)
			require.NoError(t, err)
			defer pool.Close()
			reader := &Client{pool: pool}
			svc := segment.NewService(NewSegmentRepo(reader), NewSegmentRecordRepo(reader), cache)
			if lookup == "attributes" {
				record, err := svc.GetRecordByKey(ctx, key, "alice")
				require.NoError(t, err)
				require.Equal(t, current, record.DatasetVersion)
				require.Equal(t, "new", record.Attributes["label"])
			} else {
				member, err := svc.IsMember(ctx, key, "alice", "tenant")
				require.NoError(t, err)
				require.Equal(t, lookup != "removed", member)
			}
			require.NotEmpty(t, current)
			require.NotEqual(t, old, current)
			require.Equal(t, 2, trace.reads)
			if cache != nil {
				checkLookupCache(ctx, t, cache, key, old, current, lookup)
			}
		})
	}
}

func replaceLookupRecord(ctx context.Context, t *testing.T, svc *segment.Service, key, id, label string) string {
	t.Helper()
	_, err := svc.ReplaceRecords(ctx, key, segment.ReplaceInput{
		SourceType: segment.SourceTypeJSON, RecordKeyPath: "id",
		Schema: map[string]any{"type": "array", "items": map[string]any{
			"type": "object", "properties": map[string]any{
				"id": map[string]any{"type": "string"}, "label": map[string]any{"type": "string"},
			},
		}},
		Records: []map[string]any{{"id": id, "label": label}},
	})
	require.NoError(t, err)
	seg, err := svc.GetByKey(ctx, key)
	require.NoError(t, err)
	return seg.ActiveDatasetVersion
}

func checkLookupCache(ctx context.Context, t *testing.T, cache segment.Cache, key, old, current, lookup string) {
	t.Helper()
	if lookup == "attributes" {
		_, found := cache.GetRecord(ctx, key, old, "alice")
		require.False(t, found)
		record, found := cache.GetRecord(ctx, key, current, "alice")
		require.True(t, found)
		require.Equal(t, current, record.DatasetVersion)
		require.Equal(t, "new", record.Attributes["label"])
		return
	}
	_, found := cache.GetMembership(ctx, key, old, "alice", "tenant")
	require.False(t, found)
	member, found := cache.GetMembership(ctx, key, current, "alice", "tenant")
	require.True(t, found)
	require.Equal(t, lookup != "removed", member)
}

func TestSegmentLookupMissing(t *testing.T) {
	client, ctx := newIntegrationClient(t)
	records := NewSegmentRecordRepo(client)
	svc := segment.NewService(NewSegmentRepo(client), records, nil)
	var apiErr *apierror.APIError
	// The segment may have been deleted after the service read its settings.
	_, _, err := records.ExistsRecordKey(ctx, "missing", "alice")
	require.ErrorAs(t, err, &apiErr)
	require.Equal(t, "error.segmentNotFound", apiErr.MessageKey)
	_, err = records.GetRecordByKey(ctx, "missing", "alice")
	require.ErrorAs(t, err, &apiErr)
	require.Equal(t, "error.segmentNotFound", apiErr.MessageKey)
	require.NoError(t, svc.Create(ctx, &segment.Segment{Key: "empty", Name: "Empty"}))
	member, err := svc.IsMember(ctx, "empty", "alice", "")
	require.NoError(t, err)
	require.False(t, member)
	_, err = svc.GetRecordByKey(ctx, "empty", "alice")
	require.ErrorAs(t, err, &apiErr)
	require.Equal(t, "error.segmentRecordNotFound", apiErr.MessageKey)
}
