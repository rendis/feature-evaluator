package postgres

import (
	"context"
	"math"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/rendis/feature-evaluator/internal/domain/segment"
	"github.com/rendis/feature-evaluator/internal/domain/tag"
	"github.com/rendis/feature-evaluator/internal/domain/workspace"
	"github.com/rendis/feature-evaluator/pkg/apierror"
	"github.com/stretchr/testify/require"
)

func TestSegmentListFilters(t *testing.T) {
	client, ctx := newIntegrationClient(t)
	segments, tags := NewSegmentRepo(client), NewTagRepo(client)
	require.NoError(t, workspace.NewService(NewWorkspaceRepo(client)).Create(ctx, &workspace.Workspace{Key: "other", Name: "Other"}))
	other := workspace.WithKey(ctx, "other")
	now := time.Now().UTC()
	for _, item := range []struct{ key, name string }{{"beta", "South"}, {"alpha_team", `North\50%`}} {
		key, name := item.key, item.name
		seg := &segment.Segment{Key: key, Name: name, CreatedAt: now}
		label := &tag.Tag{Key: key, Name: name, CreatedAt: now}
		require.NoError(t, segments.Create(ctx, seg))
		require.NoError(t, tags.Create(ctx, label))
		require.NoError(t, segments.Create(other, &segment.Segment{Key: key, Name: name, CreatedAt: now}))
		require.NoError(t, tags.Create(other, &tag.Tag{Key: key, Name: name, CreatedAt: now}))
	}
	for _, search := range []string{"  OrTH ", "TEAM", "%", "_", `\`} {
		got, err := segments.List(ctx, segment.ListParams{Search: search, Page: 1, PageSize: 5})
		require.NoError(t, err, "search %q", search)
		require.EqualValues(t, 1, got.Total, "search %q", search)
		require.Len(t, got.Data, 1)
		require.Equal(t, "alpha_team", got.Data[0].Key)
		labels, err := tags.List(ctx, search)
		require.NoError(t, err)
		require.Len(t, labels, 1, "search %q", search)
		require.Equal(t, "alpha_team", labels[0].Key)
	}
	for i, key := range []string{"alpha_team", "beta"} {
		page, err := segments.List(ctx, segment.ListParams{Page: i + 1, PageSize: 1})
		require.NoError(t, err)
		require.EqualValues(t, 2, page.Total)
		require.Equal(t, 2, page.TotalPages)
		require.Len(t, page.Data, 1)
		require.Equal(t, key, page.Data[0].Key)
	}
	empty, err := segments.List(ctx, segment.ListParams{Page: math.MaxInt, PageSize: 2})
	require.NoError(t, err)
	require.EqualValues(t, 2, empty.Total)
	require.Equal(t, 1, empty.TotalPages)
	require.Equal(t, []segment.Segment{}, empty.Data)
}

func TestSegmentRecordListFilters(t *testing.T) {
	client, ctx := newIntegrationClient(t)
	records := NewSegmentRecordRepo(client)
	require.NoError(t, NewSegmentRepo(client).Create(ctx, &segment.Segment{Key: "beta", Name: "Beta", ActiveDatasetVersion: "v2"}))
	now := time.Now().UTC()
	require.NoError(t, records.InsertMany(ctx, []segment.Record{
		{SegmentKey: "beta", DatasetVersion: "v2", RecordKey: "zulu", CreatedAt: now},
		{SegmentKey: "beta", DatasetVersion: "v2", RecordKey: `alice_\50%`, CreatedAt: now},
		{SegmentKey: "beta", DatasetVersion: "v1", RecordKey: `alice_\50%`, CreatedAt: now},
	}))
	params := segment.RecordListParams{SegmentKey: "beta", Page: 1, PageSize: 1}
	for _, query := range []string{" LIC ", "_", "%", `\`} {
		params.Query = query
		got, err := records.ListRecords(ctx, params)
		require.NoError(t, err)
		require.EqualValues(t, 1, got.Total, "search %q", query)
		require.Len(t, got.Data, 1)
		require.Equal(t, `alice_\50%`, got.Data[0].RecordKey)
		require.Equal(t, "beta", got.Data[0].SegmentKey)
		require.Equal(t, "v2", got.Data[0].DatasetVersion)
	}
	params.Query = ""
	for i, key := range []string{`alice_\50%`, "zulu"} {
		params.Page = i + 1
		got, err := records.ListRecords(ctx, params)
		require.NoError(t, err)
		require.Len(t, got.Data, 1)
		require.Equal(t, key, got.Data[0].RecordKey)
	}
	params.Page, params.PageSize = math.MaxInt, 2
	empty, err := records.ListRecords(ctx, params)
	require.NoError(t, err)
	require.Equal(t, []segment.Record{}, empty.Data)
	require.EqualValues(t, 2, empty.Total)
	params.Page, params.Query = 1, "absent"
	empty, err = records.ListRecords(ctx, params)
	require.NoError(t, err)
	require.Zero(t, empty.Total)
	require.Zero(t, empty.TotalPages)
	params.SegmentKey = "missing"
	svc := segment.NewService(NewSegmentRepo(client), records, nil)
	_, err = svc.ListRecords(ctx, params)
	var apiErr *apierror.APIError
	require.ErrorAs(t, err, &apiErr)
	require.Equal(t, "error.segmentNotFound", apiErr.MessageKey)
}

func segmentReader(ctx context.Context, t *testing.T, client *Client, afterFirst func()) *segment.Service {
	t.Helper()
	trace := &featureReadTrace{afterFirst: afterFirst}
	cfg := client.pool.Config()
	cfg.ConnConfig.Tracer = trace
	pool, err := pgxpool.NewWithConfig(ctx, cfg)
	require.NoError(t, err)
	t.Cleanup(pool.Close)
	t.Cleanup(func() { require.Equal(t, 1, trace.reads) })
	reader := &Client{pool: pool}
	return segment.NewService(NewSegmentRepo(reader), NewSegmentRecordRepo(reader), nil)
}

func TestSegmentListSnapshot(t *testing.T) {
	client, ctx := newIntegrationClient(t)
	writer := NewSegmentRepo(client)
	require.NoError(t, writer.Create(ctx, &segment.Segment{Key: "beta", Name: "Beta"}))
	reader := segmentReader(ctx, t, client, func() { require.NoError(t, writer.Delete(ctx, "beta", nil)) })
	got, err := reader.List(ctx, segment.ListParams{})
	require.NoError(t, err)
	require.EqualValues(t, 1, got.Total)
	require.Len(t, got.Data, 1)
}

func TestSegmentRecordListSnapshot(t *testing.T) {
	client, ctx := newIntegrationClient(t)
	writer := segment.NewService(NewSegmentRepo(client), NewSegmentRecordRepo(client), nil)
	writer.SetTxManager(client)
	require.NoError(t, writer.Create(ctx, &segment.Segment{Key: "beta", Name: "Beta"}))
	replace := func(id string) {
		t.Helper()
		_, err := writer.ReplaceRecords(ctx, "beta", segment.ReplaceInput{
			SourceType: segment.SourceTypeJSON, RecordKeyPath: "id",
			Schema: map[string]any{"type": "array", "items": map[string]any{
				"type": "object", "properties": map[string]any{"id": map[string]any{"type": "string"}},
			}},
			Records: []map[string]any{{"id": id}},
		})
		require.NoError(t, err)
	}
	replace("old")
	reader := segmentReader(ctx, t, client, func() { replace("new") })
	params := segment.RecordListParams{SegmentKey: "beta"}
	page, err := reader.ListRecords(ctx, params)
	require.NoError(t, err)
	require.EqualValues(t, 1, page.Total)
	require.Len(t, page.Data, 1)
	require.Equal(t, "old", page.Data[0].RecordKey)
	current, err := writer.ListRecords(ctx, params)
	require.NoError(t, err)
	require.Len(t, current.Data, 1)
	require.Equal(t, "new", current.Data[0].RecordKey)
}
