package postgres

import (
	"fmt"
	"net/http"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/rendis/feature-evaluator/internal/domain/segment"
	"github.com/rendis/feature-evaluator/internal/dto"
	"github.com/rendis/feature-evaluator/internal/handler"
	"github.com/stretchr/testify/require"
)

func TestSegmentEditPreservesImportedRecords(t *testing.T) {
	client, ctx := newIntegrationClient(t)
	svc := segment.NewService(NewSegmentRepo(client), NewSegmentRecordRepo(client), nil)
	svc.SetTxManager(client)
	require.NoError(t, svc.Create(ctx, &segment.Segment{
		Key: "beta", Name: "Beta", Metadata: map[string]any{"source": "crm"},
	}))
	h := handler.NewSegmentHandler(svc, nil)
	router := gin.New()
	router.POST("/segments/:key/data/import", h.ImportData)
	router.PUT("/segments/:key", h.Update)
	send := func(method, path, payload string) {
		t.Helper()
		integrationRequest(ctx, t, router, method, path, payload, http.StatusOK)
	}
	send(http.MethodPost, "/segments/beta/data/import", `{
		"mode":"replace", "sourceType":"json", "recordKeyPath":"id",
		"schema":{"type":"array","items":{"type":"object","properties":{"id":{"type":"string"}}}},
		"records":[{"id":"user-1"}]
	}`)
	before, err := svc.GetByKey(ctx, "beta")
	require.NoError(t, err)
	require.NotEmpty(t, before.ActiveDatasetVersion)
	send(http.MethodPut, "/segments/beta", `{"name":"Renamed","membershipCacheEnabled":true}`)
	after, err := svc.GetByKey(ctx, "beta")
	require.NoError(t, err)
	require.Equal(t, "Renamed", after.Name)
	require.Equal(t, map[string]any{"source": "crm"}, after.Metadata)
	require.True(t, after.MembershipCacheEnabled)
	require.Equal(t, before.ActiveDatasetVersion, after.ActiveDatasetVersion)
	require.Equal(t, before.LastImportAt, after.LastImportAt)
	require.Equal(t, before.Schema, after.Schema)
	require.Equal(t, before.RecordKeyPath, after.RecordKeyPath)
	require.Equal(t, before.PreviewFields, after.PreviewFields)
	require.Equal(t, before.SourceType, after.SourceType)
	require.EqualValues(t, 1, after.RecordCount)
	records, err := svc.ListRecords(ctx, segment.RecordListParams{SegmentKey: "beta"})
	require.NoError(t, err)
	require.Len(t, records.Data, 1)
	member, err := svc.IsMember(ctx, "beta", "user-1", "")
	require.NoError(t, err)
	require.True(t, member)

	// Completing an import started before the edit must not revert the new settings.
	require.NoError(t, NewSegmentRepo(client).UpdateDataset(ctx, before, nil))
	current, err := svc.GetByKey(ctx, "beta")
	require.NoError(t, err)
	require.Equal(t, "Renamed", current.Name)
	require.True(t, current.MembershipCacheEnabled)

	send(http.MethodPut, "/segments/beta", `{"name":"Renamed","metadata":{}}`)
	cleared, err := svc.GetByKey(ctx, "beta")
	require.NoError(t, err)
	require.Empty(t, cleared.Metadata)

	require.NoError(t, svc.Delete(ctx, "beta", nil))
	var count int
	err = client.db(ctx).QueryRow(ctx, "SELECT COUNT(*) FROM segment_records WHERE segment_id = $1", before.ID).Scan(&count)
	require.NoError(t, err)
	require.Zero(t, count)
}

func TestSegmentRevisionProtectsReplacement(t *testing.T) {
	client, ctx := newIntegrationClient(t)
	svc := segment.NewService(NewSegmentRepo(client), NewSegmentRecordRepo(client), nil)
	svc.SetTxManager(client)
	require.NoError(t, svc.Create(ctx, &segment.Segment{Key: "beta", Name: "Beta"}))
	h := handler.NewSegmentHandler(svc, nil)
	router := gin.New()
	router.POST("/segments/:key/data/import", h.ImportData)
	router.PUT("/segments/:key", h.Update)
	router.DELETE("/segments/:key", h.Delete)
	const path = "/segments/beta"
	revision := func() string {
		seg, err := svc.GetByKey(ctx, "beta")
		require.NoError(t, err)
		return dto.ToSegmentResponse(seg).UpdatedAt
	}
	replace := func(version, records string, status int) {
		t.Helper()
		body := fmt.Sprintf(`{"mode":"replace","sourceType":"json","recordKeyPath":"id","expectedUpdatedAt":%q,
		"schema":{"type":"array","items":{"type":"object"}},"records":%s}`, version, records)
		integrationRequest(ctx, t, router, http.MethodPost, path+"/data/import", body, status)
	}
	old := revision()
	replace(old, `[{"id":"current"}]`, http.StatusOK)
	current := revision()
	require.NotEqual(t, old, current)
	replace(old, `[{"id":"stale"}]`, http.StatusConflict)
	replace(current, `[{"id":"same"},{"id":"same"}]`, http.StatusBadRequest)
	replace("", `[{"id":"bad-version"}]`, http.StatusBadRequest)
	update := func(version string, status int) {
		body := fmt.Sprintf(`{"name":"Edited","expectedUpdatedAt":%q}`, version)
		integrationRequest(ctx, t, router, http.MethodPut, path, body, status)
	}
	update(old, http.StatusConflict)
	integrationRequest(ctx, t, router, http.MethodDelete, path+"?expectedUpdatedAt="+old, "", http.StatusConflict)
	require.Equal(t, current, revision())
	var stored int
	require.NoError(t, client.db(ctx).QueryRow(ctx, "SELECT COUNT(*) FROM segment_records WHERE workspace_key=$1", wsKey(ctx)).Scan(&stored))
	require.Equal(t, 1, stored)
	member, err := svc.IsMember(ctx, "beta", "current", "")
	require.NoError(t, err)
	require.True(t, member)
	update(current, http.StatusOK)
	replace(revision(), `[{"id":"last"}]`, http.StatusOK)
	integrationRequest(ctx, t, router, http.MethodDelete, path+"?expectedUpdatedAt="+revision(), "", http.StatusOK)
}
