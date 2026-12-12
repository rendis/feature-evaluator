package postgres

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/rendis/feature-evaluator/internal/domain/changelog"
	"github.com/rendis/feature-evaluator/internal/domain/feature"
	"github.com/rendis/feature-evaluator/internal/domain/pack"
	"github.com/rendis/feature-evaluator/internal/domain/workspace"
	"github.com/rendis/feature-evaluator/internal/dto"
	"github.com/rendis/feature-evaluator/internal/handler"
	"github.com/rendis/feature-evaluator/internal/server/middleware"
	"github.com/rendis/feature-evaluator/pkg/apierror"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestPackConcurrentReciprocalInheritance(t *testing.T) {
	client, ctx := newIntegrationClient(t)
	svc := pack.NewService(NewPackRepo(client), NewPackActivationRepo(client))
	a, b := &pack.Pack{Key: "alpha", Name: "Alpha"}, &pack.Pack{Key: "beta", Name: "Beta"}
	require.NoError(t, svc.Create(ctx, a))
	require.NoError(t, svc.Create(ctx, b))
	a.InheritsFrom, b.InheritsFrom = []string{b.Key}, []string{a.Key}
	done := make(chan error, 1)
	err := client.WithinTx(ctx, func(txCtx context.Context) error {
		if err := svc.Update(txCtx, a, &a.UpdatedAt); err != nil {
			return err
		}
		// Hold beta's row so the second update must overlap the first transaction.
		if _, err := client.db(txCtx).Exec(txCtx, `SELECT id FROM packs WHERE id = $1 FOR UPDATE`, b.ID); err != nil {
			return err
		}
		go func() { done <- svc.Update(ctx, b, &b.UpdatedAt) }()
		assert.Eventually(t, func() bool {
			var waiting bool
			err := client.db(txCtx).QueryRow(txCtx, `
				SELECT EXISTS(SELECT FROM pg_locks WHERE NOT granted
				              AND pg_backend_pid() = ANY(pg_blocking_pids(pid)))`).Scan(&waiting)
			return err == nil && waiting
		}, 5*time.Second, 10*time.Millisecond)
		return nil
	})
	require.NoError(t, err)
	var conflict *apierror.APIError
	require.ErrorAs(t, <-done, &conflict)
	require.Equal(t, "error.packInheritanceCycle", conflict.MessageKey)
	stored, err := svc.GetByKey(ctx, b.Key)
	require.NoError(t, err)
	require.Empty(t, stored.InheritsFrom)
}

func packAdminRouter(t *testing.T) (*Client, *gin.Engine) {
	t.Helper()
	client, ctx := newIntegrationClient(t)
	_, err := client.pool.Exec(ctx, `
		INSERT INTO features (id,workspace_key,key,name,value_type,default_value,created_at,updated_at)
		SELECT gen_random_uuid(), 'default', k, k, 'boolean', 'false', NOW(), NOW()
		FROM unnest(ARRAY['one','two','three','hidden']) k
	`)
	require.NoError(t, err)
	h := handler.NewPackHandler(pack.NewService(NewPackRepo(client), NewPackActivationRepo(client)), changelog.NewService(NewChangelogRepo(client)))
	router := gin.New()
	router.Use(middleware.WorkspaceResolver())
	router.POST("/packs", h.Create)
	router.GET("/packs", h.List)
	router.GET("/packs/:key", h.Get)
	router.PUT("/packs/:key", h.Update)
	router.PATCH("/packs/:key/toggle", h.Toggle)
	router.POST("/packs/:key/activate", h.Activate)
	router.DELETE("/packs/:key/activate", h.Deactivate)
	router.GET("/packs/:key/activations", h.ListActivations)
	return client, router
}

func requestPack(router *gin.Engine, method, path, body string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(method, "/packs"+path, strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, req)
	return rec
}

func readPack(t *testing.T, rec *httptest.ResponseRecorder, status int) dto.PackResponse {
	t.Helper()
	require.Equal(t, status, rec.Code, rec.Body.String())
	var p dto.PackResponse
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &p))
	return p
}

func TestPackAdminVersionAndRollback(t *testing.T) {
	client, router := packAdminRouter(t)
	p := readPack(t, requestPack(router, "POST", "", `{"key":"starter","name":"Starter","enabled":true,"featureKeys":["one"]}`), http.StatusCreated)
	current := readPack(t, requestPack(router, "GET", "/starter", ""), http.StatusOK)
	require.Equal(t, p.UpdatedAt, current.UpdatedAt)
	req := func(version string) string {
		return fmt.Sprintf(`{"name":"Edited","enabled":true,"featureKeys":["two","one"],"expectedUpdatedAt":%q}`, version)
	}
	updated := readPack(t, requestPack(router, "PUT", "/starter", req(p.UpdatedAt)), http.StatusOK)
	require.NotEqual(t, p.UpdatedAt, updated.UpdatedAt)
	require.Equal(t, http.StatusConflict, requestPack(router, "PUT", "/starter", req(p.UpdatedAt)).Code)
	require.Equal(t, http.StatusBadRequest, requestPack(router, "PUT", "/starter", req("invalid")).Code)

	bad := requestPack(router, "PUT", "/starter", `{"name":"Should roll back","featureKeys":["one","missing"]}`)
	require.Equal(t, http.StatusBadRequest, bad.Code)
	require.Contains(t, bad.Body.String(), "error.featureNotFound")
	got := readPack(t, requestPack(router, "GET", "/starter", ""), http.StatusOK)
	require.Equal(t, updated.UpdatedAt, got.UpdatedAt)
	require.Equal(t, []string{"two", "one"}, got.FeatureKeys)
	require.Equal(t, "Edited", got.Name)

	// Freeze the stored version in the future to force the monotonic increment branch.
	_, err := client.pool.Exec(t.Context(), `UPDATE packs SET updated_at='2200-01-01T00:00:00.123456Z' WHERE key='starter'`)
	require.NoError(t, err)
	got = readPack(t, requestPack(router, "GET", "/starter", ""), http.StatusOK)
	require.Equal(t, "2200-01-01T00:00:00.123456Z", got.UpdatedAt)
	require.Equal(t, http.StatusOK, requestPack(router, "PATCH", "/starter/toggle", `{"enabled":false}`).Code)
	stale := requestPack(router, "PUT", "/starter", req(got.UpdatedAt))
	require.Equal(t, http.StatusConflict, stale.Code)
	require.Contains(t, stale.Body.String(), "error.packVersionConflict")
	got = readPack(t, requestPack(router, "GET", "/starter", ""), http.StatusOK)
	require.False(t, got.Enabled)
	require.Equal(t, "2200-01-01T00:00:00.123457Z", got.UpdatedAt)
	legacy := readPack(t, requestPack(router, "PUT", "/starter", `{"name":"Legacy","enabled":true}`), http.StatusOK)
	require.True(t, legacy.Enabled)
	require.Empty(t, legacy.FeatureKeys)
}

func TestPackConcurrentAssociationUpdates(t *testing.T) {
	_, router := packAdminRouter(t)
	p := readPack(t, requestPack(router, "POST", "", `{"key":"starter","name":"Starter"}`), http.StatusCreated)
	start := make(chan struct{})
	results := make(chan *httptest.ResponseRecorder, 2)
	for _, key := range []string{"one", "two"} {
		go func() {
			body := fmt.Sprintf(`{"name":%q,"featureKeys":[%q],"expectedUpdatedAt":%q}`, key, key, p.UpdatedAt)
			<-start
			results <- requestPack(router, "PUT", "/starter", body)
		}()
	}
	close(start)
	a, b := <-results, <-results
	if a.Code == http.StatusConflict {
		a, b = b, a
	}
	winner := readPack(t, a, http.StatusOK)
	require.Equal(t, http.StatusConflict, b.Code)
	got := readPack(t, requestPack(router, "GET", "/starter", ""), http.StatusOK)
	require.Equal(t, winner.UpdatedAt, got.UpdatedAt)
	require.Equal(t, []string{winner.Name}, got.FeatureKeys)
}

func TestPackAdminFilteredCountsAndPagination(t *testing.T) {
	_, router := packAdminRouter(t)
	for _, body := range []string{
		`{"key":"base","name":"Base","enabled":true,"featureKeys":["one","two"]}`,
		`{"key":"left","name":"First","enabled":true,"inheritsFrom":["base"]}`,
		`{"key":"right","name":"Second","enabled":true,"inheritsFrom":["base"]}`,
		`{"key":"off","name":"Off","enabled":false,"featureKeys":["hidden"]}`,
		`{"key":"bundle","name":"Special","featureKeys":["one","three"],"inheritsFrom":["right","left","off"]}`,
	} {
		readPack(t, requestPack(router, "POST", "", body), http.StatusCreated)
	}
	list := func(query string) dto.ListResponse[dto.PackResponse] {
		t.Helper()
		rec := requestPack(router, "GET", query, "")
		require.Equal(t, http.StatusOK, rec.Code)
		var response dto.ListResponse[dto.PackResponse]
		require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &response))
		return response
	}
	detail := readPack(t, requestPack(router, "GET", "/bundle", ""), http.StatusOK)
	require.Equal(t, []string{"two"}, detail.InheritedFeatureKeys)
	require.ElementsMatch(t, []string{"one", "three"}, detail.FeatureKeys)
	require.Equal(t, 3, detail.ResolvedFeatureCount)
	all := list("")
	require.Len(t, all.Data, 5)
	for _, query := range []string{"?search=sPeCiAl&pageSize=1", "?search=BUN"} {
		filtered := list(query)
		require.Len(t, filtered.Data, 1)
		require.EqualValues(t, 1, filtered.Pagination.Total)
		require.Equal(t, []string{"right", "left", "off"}, filtered.Data[0].InheritsFrom)
		require.Equal(t, 3, filtered.Data[0].ResolvedFeatureCount)
	}
	page := list("?page=2&pageSize=2")
	require.Equal(t, all.Data[2:4], page.Data)
	require.Equal(t, dto.PaginationResponse{Page: 2, PageSize: 2, Total: 5, TotalPages: 3}, page.Pagination)
	require.Empty(t, list("?page=4&pageSize=2").Data)
}

func TestPackActivationRejectsInvalidExpiry(t *testing.T) {
	_, router := packAdminRouter(t)
	readPack(t, requestPack(router, "POST", "", `{"key":"starter","name":"Starter"}`), http.StatusCreated)
	for _, expires := range []string{"", "invalid", time.Now().UTC().Add(-time.Hour).Format(time.RFC3339)} {
		body := fmt.Sprintf(`{"targetType":"tenant","targetId":"demo","expiresAt":%q}`, expires)
		rec := requestPack(router, "POST", "/starter/activate", body)
		require.Equal(t, http.StatusBadRequest, rec.Code)
		require.Contains(t, rec.Body.String(), "error.invalidExpiresAt")
	}
	require.Equal(t, http.StatusCreated, requestPack(router, "POST", "/starter/activate", `{"targetType":"tenant","targetId":"demo"}`).Code)
}

func TestPackActivationHistory(t *testing.T) {
	client, router := packAdminRouter(t)
	readPack(t, requestPack(router, "POST", "", `{"key":"starter","name":"Starter"}`), http.StatusCreated)
	const path = "/starter/activate"
	const body = `{"targetType":"tenant","targetId":"org-01","metadata":{"private":"not in history"}}`
	require.Equal(t, http.StatusNotFound, requestPack(router, "POST", "/absent/activate", body).Code)
	require.Equal(t, http.StatusBadRequest, requestPack(router, "POST", path, `{"targetType":"tenant","targetId":"   "}`).Code)
	require.Equal(t, http.StatusBadRequest, requestPack(router, "DELETE", path, `{"targetType":"unknown","targetId":"org-01"}`).Code)
	responses := make(chan *httptest.ResponseRecorder, 2)
	for range 2 {
		go func() { responses <- requestPack(router, "POST", path, body) }()
	}
	created, duplicate := <-responses, <-responses
	if created.Code == http.StatusConflict {
		created, duplicate = duplicate, created
	}
	require.Equal(t, http.StatusCreated, created.Code, created.Body.String())
	require.Equal(t, http.StatusConflict, duplicate.Code, duplicate.Body.String())
	var result dto.ActivationResponse
	require.NoError(t, json.Unmarshal(created.Body.Bytes(), &result))
	require.NotEmpty(t, result.ID)
	require.Equal(t, http.StatusOK, requestPack(router, "DELETE", path, body).Code)
	require.Equal(t, http.StatusNotFound, requestPack(router, "DELETE", path, body).Code)
	history := changelog.NewService(NewChangelogRepo(client))
	params := changelog.ListParams{Action: "update"}
	other, err := history.ListByEntity(workspace.WithKey(t.Context(), "other"), "pack", "starter", params)
	require.NoError(t, err)
	require.Empty(t, other.Data)
	entries, err := history.ListByEntity(workspace.WithKey(t.Context(), "default"), "pack", "starter", params)
	require.NoError(t, err)
	require.Len(t, entries.Data, 2)
	var changes []changelog.FieldChange
	for _, entry := range entries.Data {
		require.Empty(t, entry.Metadata)
		changes = append(changes, entry.FieldChanges...)
	}
	require.ElementsMatch(t, []changelog.FieldChange{
		{Field: "activation", NewValue: result.ID},
		{Field: "activation", OldValue: result.ID},
	}, changes)
}

func TestPackActivationPages(t *testing.T) {
	client, router := packAdminRouter(t)
	list := func(query string) dto.ListResponse[dto.ActivationResponse] {
		t.Helper()
		rec := requestPack(router, "GET", "/starter/activations"+query, "")
		require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
		var result dto.ListResponse[dto.ActivationResponse]
		require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &result))
		require.NotNil(t, result.Data)
		return result
	}
	require.Equal(t, http.StatusNotFound, requestPack(router, "GET", "/starter/activations", "").Code)
	p := readPack(t, requestPack(router, "POST", "", `{"key":"starter","name":"Starter"}`), http.StatusCreated)
	require.Empty(t, list("").Data)
	_, err := client.pool.Exec(t.Context(), `
		INSERT INTO pack_activations(id, workspace_key, pack_id, target_type, target_id, activated_at, expires_at)
		SELECT gen_random_uuid(), 'default', $1, 'tenant',
		       CASE WHEN n < 4 THEN 'Team_%' ELSE 'Teams' END || n, NOW(), NOW() - interval '1 day'
		FROM generate_series(1, 105) n`, p.ID)
	require.NoError(t, err)
	all := list("")
	require.Len(t, all.Data, 105)
	require.NotNil(t, all.Data[0].ExpiresAt)
	for i := 1; i < len(all.Data); i++ {
		require.Greater(t, all.Data[i-1].ID, all.Data[i].ID)
	}
	require.Equal(t, all.Data[20:40], list("?page=2").Data)
	filtered := list("?search=EaM_%25")
	require.Len(t, filtered.Data, 3)
	require.Equal(t, filtered.Data[2:], list("?search=EaM_%25&pageSize=2&page=2").Data)
	empty := list("?search=EaM_%25&pageSize=2&page=3")
	require.Empty(t, empty.Data)
	require.Equal(t, dto.PaginationResponse{Page: 3, PageSize: 2, Total: 3, TotalPages: 2}, empty.Pagination)
	require.Empty(t, list("?search=no-match").Data)
	require.Empty(t, list("?page=9223372036854775807&pageSize=100").Data)
}

func TestPackActivationPageSnapshot(t *testing.T) {
	client, ctx := newIntegrationClient(t)
	writer := pack.NewService(NewPackRepo(client), NewPackActivationRepo(client))
	require.NoError(t, writer.Create(ctx, &pack.Pack{Key: "starter", Name: "Starter"}))
	a := &pack.Activation{PackKey: "starter", TargetType: pack.TargetTenant, TargetID: "demo"}
	require.NoError(t, writer.Activate(ctx, a))
	trace := &featureReadTrace{afterFirst: func() {
		removed, err := writer.Deactivate(ctx, a.PackKey, a.TargetType, a.TargetID, &a.ID)
		require.NoError(t, err)
		require.Equal(t, a.ID, removed)
	}}
	cfg := client.pool.Config()
	cfg.ConnConfig.Tracer = trace
	pool, err := pgxpool.NewWithConfig(ctx, cfg)
	require.NoError(t, err)
	defer pool.Close()
	reader := NewPackActivationRepo(&Client{pool: pool})
	got, err := reader.ListByPack(ctx, a.PackKey, "demo", 1, 20)
	require.NoError(t, err)
	require.EqualValues(t, 1, got.Total)
	require.Len(t, got.Data, 1)
	require.Equal(t, a.ID, got.Data[0].ID)
	require.Equal(t, 1, trace.reads)
	fresh, err := reader.ListByPack(ctx, a.PackKey, "demo", 1, 20)
	require.NoError(t, err)
	require.Zero(t, fresh.Total)
	require.Empty(t, fresh.Data)
}

func TestPackActivationStaleRevocation(t *testing.T) {
	client, router := packAdminRouter(t)
	readPack(t, requestPack(router, "POST", "", `{"key":"starter","name":"Starter"}`), http.StatusCreated)
	const path = "/starter/activate"
	const target = `{"targetType":"tenant","targetId":"demo"}`
	activate := func() string {
		t.Helper()
		rec := requestPack(router, "POST", path, target)
		require.Equal(t, http.StatusCreated, rec.Code, rec.Body.String())
		var data dto.ActivationResponse
		require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &data))
		return data.ID
	}
	revoke := func(id string) *httptest.ResponseRecorder {
		body := fmt.Sprintf(`{"targetType":"tenant","targetId":"demo","expectedId":%q}`, id)
		return requestPack(router, "DELETE", path, body)
	}
	old := activate()
	_, err := client.pool.Exec(t.Context(), `UPDATE pack_activations SET expires_at = NOW() - interval '1 day' WHERE id = $1`, old)
	require.NoError(t, err)
	fresh := activate()
	require.NotEqual(t, old, fresh)
	require.Equal(t, http.StatusBadRequest, revoke("malformed").Code)
	conflict := revoke(old)
	require.Equal(t, http.StatusConflict, conflict.Code, conflict.Body.String())
	require.Contains(t, conflict.Body.String(), "error.packActivationConflict")
	require.Equal(t, http.StatusOK, revoke(fresh).Code)
	require.Equal(t, http.StatusNotFound, requestPack(router, "DELETE", path, target).Code)
	activate()
	require.Equal(t, http.StatusOK, requestPack(router, "DELETE", path, target).Code)
}

func TestPackRefsLoadOnceForEachAdminPage(t *testing.T) {
	client, router := packAdminRouter(t)
	ctx := workspace.WithKey(t.Context(), "default")
	svc := pack.NewService(NewPackRepo(client), NewPackActivationRepo(client))
	pro := "pro"
	for _, p := range []pack.Pack{
		{Key: "old", Name: "Old", FeatureKeys: []string{"one"}, TierKey: &pro},
		{Key: "new", Name: "New", Enabled: true, FeatureKeys: []string{"one", "two"}, TierKey: &pro},
		{Key: "unrelated", Name: "Other", Enabled: true, FeatureKeys: []string{"three"}, InheritsFrom: []string{"new"}},
	} {
		require.NoError(t, svc.Create(ctx, &p))
	}
	trace := &featureReadTrace{afterFirst: func() {}}
	cfg := client.pool.Config()
	cfg.ConnConfig.Tracer = trace
	pool, err := pgxpool.NewWithConfig(ctx, cfg)
	require.NoError(t, err)
	defer pool.Close()
	reader := &Client{pool: pool}
	h := handler.NewFeatureHandler(feature.NewService(NewFeatureRepo(reader)), nil, pack.NewService(NewPackRepo(reader), nil), nil)
	router.GET("/flags", h.List)
	router.GET("/flags/:key", h.Get)

	get := func(path string, reads int) []byte {
		trace.reads = 0
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, httptest.NewRequestWithContext(ctx, http.MethodGet, path, nil))
		require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
		require.Equal(t, reads, trace.reads, path)
		return rec.Body.Bytes()
	}
	var detail dto.FeatureDetailResponse
	require.NoError(t, json.Unmarshal(get("/flags/one", 2), &detail))
	require.Equal(t, []dto.PackRef{{Key: "new", Name: "New"}, {Key: "old", Name: "Old"}}, detail.Packs)
	require.Len(t, detail.Tiers, 1)
	require.Equal(t, pro, detail.Tiers[0].Key)
	var page dto.ListResponse[dto.FeatureResponse]
	require.NoError(t, json.Unmarshal(get("/flags?search=one&pageSize=1", 2), &page))
	require.Len(t, page.Data, 1)
	require.Equal(t, detail.Packs, page.Data[0].Packs)
	require.Equal(t, detail.Tiers, page.Data[0].Tiers)
	var summary dto.ListResponse[dto.FeatureSummaryResponse]
	require.NoError(t, json.Unmarshal(get("/flags?search=one&view=summary", 1), &summary))
	require.Len(t, summary.Data, 1)
	require.Equal(t, detail.Tiers, summary.Data[0].Tiers)
	require.Equal(t, len(detail.Packs), summary.Data[0].PackCount)
	require.NoError(t, json.Unmarshal(get("/flags?search=one&page=3", 1), &page))
	require.Empty(t, page.Data)
}
