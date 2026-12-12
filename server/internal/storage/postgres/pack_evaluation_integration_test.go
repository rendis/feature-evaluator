package postgres

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/rendis/feature-evaluator/internal/domain/evaluation"
	"github.com/rendis/feature-evaluator/internal/domain/feature"
	"github.com/rendis/feature-evaluator/internal/domain/pack"
	"github.com/rendis/feature-evaluator/internal/domain/workspace"
	"github.com/rendis/feature-evaluator/internal/dto"
	"github.com/rendis/feature-evaluator/internal/engine"
	"github.com/rendis/feature-evaluator/internal/handler"
	"github.com/rendis/feature-evaluator/internal/server/middleware"
	"github.com/rendis/feature-evaluator/internal/storage/redis"
	"github.com/stretchr/testify/require"
)

const planFlagsPath = "/ofrep/v1/evaluate/flags"

type planFixture struct {
	router     *gin.Engine
	workspaces *workspace.Service
	features   *feature.Service
	packs      *pack.Service
	eval       *evaluation.Service
	cache      *redis.Client
	hits       atomic.Int64
}

func newPlanFixture(t *testing.T) *planFixture {
	t.Helper()
	client, ctx := newIntegrationClient(t)
	f := &planFixture{router: gin.New(), workspaces: workspace.NewService(NewWorkspaceRepo(client))}
	if addr := os.Getenv("REDIS_TEST_ADDR"); addr != "" {
		cache, err := redis.NewClient(ctx, addr, "")
		require.NoError(t, err)
		t.Cleanup(func() { require.NoError(t, cache.Close()) })
		require.NoError(t, cache.Ping(ctx))
		cache.OnCacheAccess = func(_ context.Context, hit bool) {
			if hit {
				f.hits.Add(1)
			}
		}
		f.cache = cache
	}

	repo := redis.NewCachedFeatureRepo(NewFeatureRepo(client), f.cache)
	f.features = feature.NewService(repo)
	f.packs = pack.NewService(NewPackRepo(client), NewPackActivationRepo(client))
	eng, err := engine.New()
	require.NoError(t, err)
	f.eval = evaluation.NewService(repo, nil, nil, eng)
	f.eval.SetPackService(f.packs)
	ofrep := handler.NewOFREPHandler(f.eval)
	rules := handler.NewRuleHandler(f.features, nil, f.packs, nil, nil, eng, nil)
	f.router.Use(middleware.WorkspaceResolver(), middleware.RequireActiveWorkspace(f.workspaces))
	f.router.POST("/features/admin/features/:key/rules", rules.Create)
	f.router.POST(planFlagsPath+"/:key", ofrep.EvaluateSingle)
	f.router.POST(planFlagsPath, ofrep.EvaluateBulk)
	return f
}

func (f *planFixture) post(ctx context.Context, t *testing.T, path string, body any, etag string) *httptest.ResponseRecorder {
	t.Helper()
	data, err := json.Marshal(body)
	require.NoError(t, err)
	req := httptest.NewRequestWithContext(ctx, http.MethodPost, path, bytes.NewReader(data))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Workspace", workspace.KeyFromContext(ctx))
	if etag != "" {
		req.Header.Set("If-None-Match", etag)
	}
	resp := httptest.NewRecorder()
	f.router.ServeHTTP(resp, req)
	return resp
}

func (f *planFixture) seed(t *testing.T) context.Context {
	t.Helper()
	ws := &workspace.Workspace{Key: "plans_" + uuid.NewString(), Name: "Plan evaluation"}
	require.NoError(t, f.workspaces.Create(t.Context(), ws))
	ctx := workspace.WithKey(t.Context(), ws.Key)
	for _, flag := range []feature.Feature{
		{Key: "chat", ValueType: feature.ValueTypeBoolean, DefaultValue: false},
		{Key: "llamadas", ValueType: feature.ValueTypeBoolean, DefaultValue: false},
		{Key: "compartida", ValueType: feature.ValueTypeBoolean, DefaultValue: false},
		{Key: "sitios", ValueType: feature.ValueTypeNumber, DefaultValue: 0},
		{Key: "prueba", ValueType: feature.ValueTypeBoolean, DefaultValue: false, TrialValue: true},
		{Key: "sin_regla", ValueType: feature.ValueTypeBoolean, DefaultValue: false},
		{Key: "bloqueada", ValueType: feature.ValueTypeBoolean, DefaultValue: true},
	} {
		if f.cache != nil {
			key := redis.FeatureWorkspaceKey(ws.Key, flag.Key)
			t.Cleanup(func() { require.NoError(t, f.cache.Del(context.Background(), key)) })
		}
		flag.Name, flag.Enabled, flag.AccessPolicy = flag.Key, true, feature.AccessPolicyPublic
		flag.EvalCacheEnabled, flag.EvalCacheTTLSeconds = true, 300
		require.NoError(t, f.features.Create(ctx, &flag))
	}
	for _, key := range []string{"chat", "llamadas", "compartida"} {
		f.addRule(ctx, t, key, "acceso", 1, "derived.packGranted == true", true)
	}
	f.addRule(ctx, t, "bloqueada", "bloqueo", 1, "user.blocked == true", false)
	// Insert the lower-priority rule first so that two simultaneous grants exercise ordering.
	f.addRule(ctx, t, "sitios", "inicial", 2, "derived.packs.inicial == true", 5)
	f.addRule(ctx, t, "sitios", "ampliado", 1, "derived.packs.ampliado == true", 10)

	require.NoError(t, f.packs.Create(ctx, &pack.Pack{
		Key: "inicial", Name: "Inicial", Enabled: true,
		FeatureKeys: []string{"chat", "compartida", "sitios", "sin_regla", "bloqueada"},
	}))
	trialEnd := time.Now().UTC().Add(time.Hour)
	require.NoError(t, f.packs.Create(ctx, &pack.Pack{
		Key: "ampliado", Name: "Ampliado", Enabled: true, InheritsFrom: []string{"inicial"},
		FeatureKeys: []string{"llamadas", "compartida", "sitios", "prueba"}, TrialUntil: &trialEnd,
	}))
	return ctx
}

func (f *planFixture) addRule(ctx context.Context, t *testing.T, key, name string, priority int, expression string, value any) {
	t.Helper()
	resp := f.post(ctx, t, "/features/admin/features/"+key+"/rules", dto.CreateRuleRequest{
		Name: name, Enabled: true, Priority: priority, Expression: expression, Value: value,
	}, "")
	require.Equal(t, http.StatusCreated, resp.Code, resp.Body.String())
	saved, err := f.features.GetByKey(ctx, key)
	require.NoError(t, err)
	for _, r := range saved.Rules {
		if r.Name == name {
			require.Equal(t, expression, r.Expression)
			require.NotEmpty(t, r.Metadata[engine.ConditionsBuilderMetadataKey])
			return
		}
	}
	t.Fatalf("rule %s missing on %s", name, key)
}

func (f *planFixture) activate(ctx context.Context, t *testing.T, tenant, key string, expires *time.Time) {
	t.Helper()
	require.NoError(t, f.packs.Activate(ctx, &pack.Activation{
		PackKey: key, TargetType: pack.TargetTenant, TargetID: tenant, ExpiresAt: expires,
	}))
}

type planExpectation struct {
	value   any
	reason  string
	variant string
}

func planExpectations(sites int) map[string]planExpectation {
	access := planExpectation{true, "TARGETING_MATCH", "acceso"}
	off := planExpectation{false, "STATIC", ""}
	want := map[string]planExpectation{
		"chat": off, "compartida": off, "llamadas": off, "sitios": {0.0, "STATIC", ""},
		"sin_regla": off, "bloqueada": {false, "TARGETING_MATCH", "bloqueo"}, "prueba": off,
	}
	if sites > 0 {
		want["chat"], want["compartida"] = access, access
		want["sitios"] = planExpectation{5.0, "TARGETING_MATCH", "inicial"}
	}
	if sites == 10 {
		want["llamadas"] = access
		want["sitios"] = planExpectation{10.0, "TARGETING_MATCH", "ampliado"}
		want["prueba"] = planExpectation{true, "TARGETING_MATCH", ""}
	}
	return want
}

func (f *planFixture) checkPlan(ctx context.Context, t *testing.T, tenant string, sites int, previousETag string) string {
	t.Helper()
	input := map[string]any{"targetingKey": "A", "blocked": true}
	if tenant != "" {
		input["tenantId"] = tenant
	}
	body := dto.OFREPEvalRequest{Context: input}
	resp := f.post(ctx, t, planFlagsPath, body, previousETag)
	require.Equal(t, http.StatusOK, resp.Code, resp.Body.String())
	etag := resp.Header().Get("ETag")
	require.NotEmpty(t, etag)
	require.NotEqual(t, previousETag, etag)

	var bulk struct {
		Flags []dto.OFREPEvalResponse `json:"flags"`
	}
	require.NoError(t, json.Unmarshal(resp.Body.Bytes(), &bulk))
	want := planExpectations(sites)
	require.Len(t, bulk.Flags, len(want))
	for _, flag := range bulk.Flags {
		expected, ok := want[flag.Key]
		require.True(t, ok, "unexpected or duplicate flag %s", flag.Key)
		delete(want, flag.Key)
		require.Equal(t, expected, planExpectation{flag.Value, flag.Reason, flag.Variant}, "tenant %q flag %s", tenant, flag.Key)
		single := f.post(ctx, t, planFlagsPath+"/"+flag.Key, body, "")
		require.Equal(t, http.StatusOK, single.Code, single.Body.String())
		var got dto.OFREPEvalResponse
		require.NoError(t, json.Unmarshal(single.Body.Bytes(), &got))
		require.Equal(t, flag, got, "tenant %q flag %s", tenant, flag.Key)
	}
	require.Equal(t, http.StatusNotModified, f.post(ctx, t, planFlagsPath, body, etag).Code)
	return etag
}

func TestPackExactTenantIdentifiers(t *testing.T) {
	f := newPlanFixture(t)
	ctx := f.seed(t)
	f.activate(ctx, t, "9007199254740992", "ampliado", nil)
	f.checkPlan(ctx, t, "9007199254740992", 10, "")
	f.checkPlan(ctx, t, "9007199254740993", 0, "")
	for _, path := range []string{planFlagsPath, planFlagsPath + "/chat"} {
		got := f.post(ctx, t, path, json.RawMessage(`{"context":{"targetingKey":"user","tenantId":9007199254740993}}`), "")
		require.Equal(t, http.StatusBadRequest, got.Code)
		require.Contains(t, got.Body.String(), "INVALID_CONTEXT")
	}
}

func TestPackEvaluationPlans(t *testing.T) {
	f := newPlanFixture(t)
	first, second := f.seed(t), f.seed(t)
	original := f.checkPlan(first, t, "A", 0, "")
	f.activate(first, t, "A", "ampliado", nil)
	f.activate(first, t, "B", "inicial", nil)
	upgraded := f.checkPlan(first, t, "A", 10, original)
	f.checkPlan(first, t, "B", 5, "")
	f.checkPlan(first, t, "", 0, "")

	// Identical tenant, feature and pack keys in a different workspace.
	f.checkPlan(second, t, "A", 0, "")
	f.activate(second, t, "A", "inicial", nil)
	f.checkPlan(second, t, "A", 5, "")
	f.checkPlan(first, t, "A", 10, "")
	f.checkMixedBatch(first, t)

	f.activate(first, t, "A", "inicial", nil)
	f.checkPlan(first, t, "A", 10, "")
	removed, err := f.packs.Deactivate(first, "ampliado", pack.TargetTenant, "A", nil)
	require.NoError(t, err)
	require.NotEmpty(t, removed)
	downgraded := f.checkPlan(first, t, "A", 5, upgraded)
	baseID, err := f.packs.Deactivate(first, "inicial", pack.TargetTenant, "A", nil)
	require.NoError(t, err)
	require.NotEmpty(t, baseID)
	require.NotEqual(t, removed, baseID)
	f.checkPlan(first, t, "A", 0, downgraded)
	f.checkPlan(second, t, "A", 5, "")
}

func (f *planFixture) checkMixedBatch(ctx context.Context, t *testing.T) {
	t.Helper()
	requests := make([]evaluation.Request, 0, 6)
	for _, tenant := range []string{"A", "B"} {
		for _, key := range []string{"prueba", "sitios", "chat"} {
			requests = append(requests, evaluation.Request{FeatureKey: key, Context: map[string]any{"tenant": map[string]any{"id": tenant}}})
		}
	}
	results := f.eval.BulkEvaluate(ctx, evaluation.BulkRequest{Features: requests}, evaluation.EvalContext{}).Results
	require.Len(t, results, 6)
	for i, want := range []any{true, 10.0, true, false, 5.0, true} {
		require.Equal(t, want, results[i].Value, requests[i].FeatureKey)
		require.Nil(t, results[i].Error)
	}
	require.Equal(t, evaluation.ReasonTrialActive, results[0].Reason)
	require.True(t, results[0].InTrial)
	require.NotNil(t, results[0].TrialEndsAt)
	require.Equal(t, evaluation.ReasonDefaultValue, results[3].Reason)
	require.False(t, results[3].InTrial)
	require.Equal(t, "ampliado", results[2].PackGrant)
	require.Equal(t, "inicial", results[5].PackGrant)
}

func TestPackEvaluationExpiryWithWarmCache(t *testing.T) {
	if os.Getenv("REDIS_TEST_ADDR") == "" {
		t.Skip("set REDIS_TEST_ADDR for the Redis integration test")
	}
	f := newPlanFixture(t)
	ctx := f.seed(t)
	f.checkPlan(ctx, t, "A", 0, "")
	expiry := time.Now().UTC().Add(2 * time.Second).Truncate(time.Microsecond)
	f.activate(ctx, t, "A", "ampliado", &expiry)
	active := f.checkPlan(ctx, t, "A", 10, "")
	trial := f.eval.Evaluate(ctx, evaluation.Request{FeatureKey: "prueba"}, evaluation.EvalContext{Context: map[string]any{"tenant": map[string]any{"id": "A"}}})
	require.Equal(t, evaluation.ReasonTrialActive, trial.Reason)
	require.NotNil(t, trial.TrialEndsAt)
	require.True(t, trial.TrialEndsAt.Equal(expiry))
	hits := f.hits.Load()
	require.Positive(t, hits)
	time.Sleep(time.Until(expiry) + 10*time.Millisecond)
	f.checkPlan(ctx, t, "A", 0, active)
	require.Greater(t, f.hits.Load(), hits, "the cached feature snapshots should survive activation expiry")
	f.activate(ctx, t, "A", "ampliado", nil)
	f.checkPlan(ctx, t, "A", 10, "")
}

func TestPackRolloutWithoutUser(t *testing.T) {
	f := newPlanFixture(t)
	ctx := f.seed(t)
	f.activate(ctx, t, "A", "inicial", nil)
	chat, err := f.features.GetByKey(ctx, "chat")
	require.NoError(t, err)
	require.Len(t, chat.Rules, 1)
	rule := &chat.Rules[0]
	tenant := map[string]any{"tenant": map[string]any{"id": "A"}}
	req := evaluation.Request{FeatureKey: "chat", Context: tenant}

	for _, percentage := range []int{0, 1, 99} {
		rule.RolloutPercentage = &percentage
		require.NoError(t, f.features.UpdateRule(ctx, "chat", rule))
		one := f.eval.Evaluate(ctx, req, evaluation.EvalContext{Context: tenant})
		bulk := f.eval.BulkEvaluate(ctx, evaluation.BulkRequest{Features: []evaluation.Request{req}}, evaluation.EvalContext{})
		require.Len(t, bulk.Results, 1)
		for _, result := range []evaluation.Result{one, bulk.Results[0]} {
			require.Nil(t, result.Error)
			require.Equal(t, "inicial", result.PackGrant)
			require.Equal(t, percentage > 0, result.Value)
			if percentage == 0 {
				require.Equal(t, evaluation.ReasonDefaultValue, result.Reason)
			} else {
				require.Equal(t, evaluation.ReasonMatchedRule, result.Reason)
			}
		}
	}
}

func TestPackExpiryAndRenewalUseApplicationTime(t *testing.T) {
	client, ctx := newIntegrationClient(t)
	repo := NewPackActivationRepo(client)
	svc := pack.NewService(NewPackRepo(client), repo)
	require.NoError(t, feature.NewService(NewFeatureRepo(client)).Create(ctx, &feature.Feature{
		Key: "chat", Name: "Chat", ValueType: feature.ValueTypeBoolean, DefaultValue: false, AccessPolicy: feature.AccessPolicyPublic,
	}))
	// Deliberately separate the supplied evaluation time from the database clock.
	deadline := time.Date(2099, 1, 1, 0, 0, 0, 123456000, time.UTC)
	before := deadline.Add(-time.Microsecond)
	trialEnd := deadline.Add(time.Hour)
	require.NoError(t, svc.Create(ctx, &pack.Pack{
		Key: "starter", Name: "Starter", Enabled: true, FeatureKeys: []string{"chat"}, TrialUntil: &trialEnd,
	}))
	first := &pack.Activation{PackKey: "starter", TargetType: pack.TargetTenant, TargetID: "A", ExpiresAt: &deadline}
	require.NoError(t, svc.Activate(ctx, first))
	resolve := func(at time.Time) pack.Match {
		t.Helper()
		matches, err := repo.resolveAt(ctx, []string{"chat"}, pack.Target{TenantID: "A"}, at)
		require.NoError(t, err)
		require.Len(t, matches["chat"].Packs, 1)
		return matches["chat"].Packs[0]
	}
	current := resolve(before)
	require.True(t, current.Granted)
	require.NotNil(t, current.TrialUntil)
	require.True(t, current.TrialUntil.Equal(deadline))
	expired := resolve(deadline)
	require.False(t, expired.Granted)
	require.Nil(t, expired.TrialUntil)
	next := &pack.Activation{PackKey: "starter", TargetType: pack.TargetTenant, TargetID: "A", ActivatedAt: before}
	require.Error(t, repo.Create(ctx, next))
	next.ActivatedAt = deadline
	require.NoError(t, repo.Create(ctx, next))
	removed, err := svc.Deactivate(ctx, "starter", pack.TargetTenant, "A", &first.ID)
	require.Error(t, err)
	require.Empty(t, removed)
	require.True(t, resolve(deadline).Granted)
	removed, err = svc.Deactivate(ctx, "starter", pack.TargetTenant, "A", &next.ID)
	require.NoError(t, err)
	require.Equal(t, next.ID, removed)
	require.False(t, resolve(deadline).Granted)
}

func TestOFREPBatchOmitsInactiveInvalidValues(t *testing.T) {
	client, ctx := newIntegrationClient(t)
	// Legacy boolean flags stored a JSON string instead of a boolean.
	_, err := client.pool.Exec(ctx, `
		INSERT INTO features (id, workspace_key, key, name, value_type, default_value, created_at,
			updated_at, enabled, access_policy, environments, active_from, active_until)
		SELECT gen_random_uuid(), 'default', k, k, 'boolean', '"false"', NOW(), NOW(), TRUE, 'public',
			CASE WHEN k = 'stage_only' THEN ARRAY['staging'] ELSE ARRAY[]::text[] END,
			CASE WHEN k = 'future' THEN NOW() + interval '1 day' END,
			CASE WHEN k = 'expired' THEN NOW() - interval '1 day' END
		FROM unnest(ARRAY['stage_only','future','expired','active']) k`)
	require.NoError(t, err)
	svc := evaluation.NewService(NewFeatureRepo(client), nil, nil, nil)
	h := handler.NewOFREPHandler(svc)
	native := handler.NewEvalHandler(svc)
	router := gin.New()
	router.POST(planFlagsPath, h.EvaluateBulk)
	router.POST(planFlagsPath+"/:key", h.EvaluateSingle)
	router.POST("/eval", native.Evaluate)
	router.POST("/eval/bulk", native.BulkEvaluate)
	const body = `{"featureKey":"stage_only","context":{"targetingKey":"user"}}`
	post := func(path, payload string, status int) []byte {
		t.Helper()
		return integrationRequest(ctx, t, router, http.MethodPost, path, payload, status)
	}
	var flags struct {
		Flags []dto.OFREPErrorResponse `json:"flags"`
	}
	require.NoError(t, json.Unmarshal(post(planFlagsPath, body, http.StatusOK), &flags))
	require.Len(t, flags.Flags, 1)
	require.Equal(t, "active", flags.Flags[0].Key)
	require.Equal(t, "GENERAL", flags.Flags[0].ErrorCode)
	for _, path := range []string{planFlagsPath + "/stage_only", "/eval"} {
		require.NotContains(t, string(post(path, body, http.StatusInternalServerError)), `"value":`)
	}
	var batch evaluation.BulkResult
	require.NoError(t, json.Unmarshal(post("/eval/bulk", `{"features":[`+body+`]}`, http.StatusOK), &batch))
	require.Len(t, batch.Results, 1)
	require.Nil(t, batch.Results[0].Value)
	require.NotNil(t, batch.Results[0].Error)
	require.Equal(t, "INVALID_FLAG_VALUE", batch.Results[0].Error.Code)
}

func TestPackSnapshotChecksTimeAndFeatureIdentityPerWorker(t *testing.T) {
	client, ctx := newIntegrationClient(t)
	repo := NewPackActivationRepo(client)
	svc := pack.NewService(NewPackRepo(client), repo)
	features := feature.NewService(NewFeatureRepo(client))
	first := createChatFeature(ctx, t, features)
	deadline := time.Date(2099, 1, 1, 0, 0, 0, 123456000, time.UTC)
	later := deadline.Add(time.Minute)
	before := deadline.Add(-time.Microsecond)
	require.NoError(t, svc.Create(ctx, &pack.Pack{Key: "starter", Name: "Starter", Enabled: true, FeatureKeys: []string{"chat"}, TrialUntil: &later}))
	for _, activation := range []*pack.Activation{
		{PackKey: "starter", TargetType: pack.TargetTenant, TargetID: "A", ExpiresAt: &deadline},
		{PackKey: "starter", TargetType: pack.TargetCampus, TargetID: "C", ExpiresAt: &later},
		{PackKey: "starter", TargetType: pack.TargetProgram, TargetID: "P"},
	} {
		require.NoError(t, svc.Activate(ctx, activation))
	}

	for _, tc := range []struct {
		target   pack.Target
		deadline *time.Time
	}{
		{pack.Target{TenantID: "A"}, &deadline},
		{pack.Target{TenantID: "A", CampusID: "C"}, &later},
		{pack.Target{TenantID: "A", CampusID: "C", ProgramID: "P"}, nil},
	} {
		snapshot, err := repo.resolveAt(ctx, []string{"chat"}, tc.target, before)
		require.NoError(t, err)
		require.Len(t, snapshot["chat"].Packs, 1)
		match := snapshot["chat"].Packs[0]
		require.Equal(t, first.ID, snapshot["chat"].FeatureID)
		if tc.deadline == nil {
			require.Nil(t, match.GrantUntil)
			continue
		}
		require.NotNil(t, match.GrantUntil)
		require.True(t, match.GrantUntil.Equal(*tc.deadline))
		late, err := snapshot.ForFeature("chat", first.ID, first.UpdatedAt, *tc.deadline)
		require.NoError(t, err)
		require.False(t, late[0].Granted)
		require.Nil(t, late[0].TrialUntil)
		early, err := snapshot.ForFeature("chat", first.ID, first.UpdatedAt, before)
		require.NoError(t, err)
		require.True(t, early[0].Granted)
		require.NotNil(t, early[0].TrialUntil)
	}
}

func createChatFeature(ctx context.Context, t *testing.T, features *feature.Service) *feature.Feature {
	t.Helper()
	f := &feature.Feature{Key: "chat", Name: "Chat", ValueType: feature.ValueTypeBoolean, DefaultValue: false, AccessPolicy: feature.AccessPolicyPublic}
	require.NoError(t, features.Create(ctx, f))
	return f
}

func TestPackSnapshotDetectsMissingAndRecreatedFeatures(t *testing.T) {
	client, ctx := newIntegrationClient(t)
	repo := NewPackActivationRepo(client)
	features := feature.NewService(NewFeatureRepo(client))
	first := createChatFeature(ctx, t, features)
	svc := pack.NewService(NewPackRepo(client), repo)
	require.NoError(t, svc.Create(ctx, &pack.Pack{Key: "starter", Name: "Starter", Enabled: true, FeatureKeys: []string{"chat"}}))
	before := time.Now().UTC()
	snapshot, err := repo.resolveAt(ctx, []string{"chat"}, pack.Target{TenantID: "A"}, before)
	require.NoError(t, err)
	require.NoError(t, features.Delete(ctx, first.Key))
	missing, err := repo.resolveAt(ctx, []string{"chat"}, pack.Target{TenantID: "A"}, before)
	require.NoError(t, err)
	_, err = missing.ForFeature("chat", first.ID, first.UpdatedAt, before)
	require.Error(t, err)
	second := createChatFeature(ctx, t, features)
	_, err = snapshot.ForFeature("chat", second.ID, second.UpdatedAt, before)
	require.Error(t, err)
	// The replacement has no packs. A worker holding the first feature
	// must not see a valid empty membership for the old identity.
	unassigned, err := repo.resolveAt(ctx, []string{"chat"}, pack.Target{TenantID: "A"}, before)
	require.NoError(t, err)
	_, err = unassigned.ForFeature("chat", first.ID, first.UpdatedAt, before)
	require.Error(t, err)
	current, err := unassigned.ForFeature("chat", second.ID, second.UpdatedAt, before)
	require.NoError(t, err)
	require.Empty(t, current)
}
