package postgres

import (
	"context"
	"fmt"
	"net/url"
	"os"
	"reflect"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/rendis/feature-evaluator/internal/domain/authprofile"
	"github.com/rendis/feature-evaluator/internal/domain/experiment"
	"github.com/rendis/feature-evaluator/internal/domain/externalapi"
	"github.com/rendis/feature-evaluator/internal/domain/feature"
	"github.com/rendis/feature-evaluator/internal/domain/pack"
	"github.com/rendis/feature-evaluator/internal/domain/schedule"
	"github.com/rendis/feature-evaluator/internal/domain/segment"
	"github.com/rendis/feature-evaluator/internal/domain/tag"
	"github.com/rendis/feature-evaluator/internal/domain/workspace"
)

const defaultIntegrationDatabaseURL = "postgres://postgres:postgres@localhost:5432/postgres?sslmode=disable" //nolint:gosec // test-only local credential

func TestFeatureRepoStoresRulesAndTags(t *testing.T) {
	client, ctx := newIntegrationClient(t)
	defer client.Close()

	tagSvc := tag.NewService(NewTagRepo(client))
	featureRepo := NewFeatureRepo(client)
	featureSvc := feature.NewService(featureRepo)

	createdTag, err := tagSvc.Create(ctx, "Beta Access", "#3B82F6", "tester")
	if err != nil {
		t.Fatalf("create tag: %v", err)
	}

	input := &feature.Feature{
		Key:          "checkout_v2",
		Name:         "Checkout v2",
		Description:  "new checkout flow",
		Enabled:      true,
		ValueType:    feature.ValueTypeBoolean,
		DefaultValue: false,
		AccessPolicy: feature.AccessPolicyPublic,
		Tags:         []string{createdTag.Key},
		CreatedBy:    "tester",
		UpdatedBy:    "tester",
	}
	if err := featureSvc.Create(ctx, input); err != nil {
		t.Fatalf("create feature: %v", err)
	}

	rule := &feature.Rule{
		Name:       "beta cohort",
		Priority:   1,
		Enabled:    true,
		Expression: `user.cohort == "beta"`,
		Value:      true,
	}
	if err := featureSvc.AddRule(ctx, input.Key, rule); err != nil {
		t.Fatalf("add rule: %v", err)
	}

	stored, err := featureRepo.GetByKey(ctx, input.Key)
	if err != nil {
		t.Fatalf("get feature: %v", err)
	}

	if !reflect.DeepEqual(stored.Tags, []string{createdTag.Key}) {
		t.Fatalf("tags = %#v, want %#v", stored.Tags, []string{createdTag.Key})
	}
	if len(stored.Rules) != 1 {
		t.Fatalf("rules length = %d, want 1", len(stored.Rules))
	}
	if stored.Rules[0].Name != rule.Name {
		t.Fatalf("rule name = %q, want %q", stored.Rules[0].Name, rule.Name)
	}
	if stored.RolloutSalt == "" {
		t.Fatal("expected rollout salt to be generated")
	}
}

func TestCacheConfigPersistenceAcrossRepos(t *testing.T) {
	client, ctx := newIntegrationClient(t)
	defer client.Close()

	repos := newCacheConfigRepos(client)
	seeds := seedCacheConfigData(ctx, t, repos)

	assertFeatureCacheConfig(ctx, t, repos.featureRepo, seeds.featureKey)
	assertAuthProfileCacheConfig(ctx, t, repos.authRepo, seeds.authProfileKey)
	assertSegmentCacheConfig(ctx, t, repos.segmentRepo, seeds.segmentKey)
	assertExperimentCacheConfig(ctx, t, repos.experimentRepo, seeds.experimentID)
}

type cacheConfigRepos struct {
	featureRepo    *FeatureRepo
	featureSvc     *feature.Service
	authRepo       *AuthProfileRepo
	authSvc        *authprofile.Service
	segmentRepo    *SegmentRepo
	segmentSvc     *segment.Service
	experimentRepo *ExperimentRepo
	experimentSvc  *experiment.Service
}

type cacheConfigSeeds struct {
	featureKey     string
	authProfileKey string
	segmentKey     string
	experimentID   string
}

func newCacheConfigRepos(client *Client) cacheConfigRepos {
	featureRepo := NewFeatureRepo(client)
	featureSvc := feature.NewService(featureRepo)
	authRepo := NewAuthProfileRepo(client)
	segmentRepo := NewSegmentRepo(client)
	experimentRepo := NewExperimentRepo(client)
	return cacheConfigRepos{
		featureRepo:    featureRepo,
		featureSvc:     featureSvc,
		authRepo:       authRepo,
		authSvc:        authprofile.NewService(authRepo, noopSecretCipher{}),
		segmentRepo:    segmentRepo,
		segmentSvc:     segment.NewService(segmentRepo, NewSegmentRecordRepo(client), nil),
		experimentRepo: experimentRepo,
		experimentSvc:  experiment.NewService(experimentRepo, NewExposureRepo(client), NewConversionRepo(client), featureSvc, nil),
	}
}

func seedCacheConfigData(ctx context.Context, t *testing.T, repos cacheConfigRepos) cacheConfigSeeds {
	t.Helper()

	featureKey := createCacheConfigFeature(ctx, t, repos.featureRepo.client)
	authProfileKey := createCacheConfigAuthProfile(ctx, t, repos.authSvc)
	segmentKey := createCacheConfigSegment(ctx, t, repos.segmentSvc)
	experimentID := createCacheConfigExperiment(ctx, t, repos.experimentSvc, featureKey)

	return cacheConfigSeeds{
		featureKey:     featureKey,
		authProfileKey: authProfileKey,
		segmentKey:     segmentKey,
		experimentID:   experimentID,
	}
}

func createCacheConfigFeature(ctx context.Context, t *testing.T, client *Client) string {
	t.Helper()
	svc := feature.NewService(NewFeatureRepo(client))
	definition := externalCacheFixture("https://example.com/check")
	definition.Key = "check_cache"
	mustNoError(t, externalapi.NewService(NewExternalAPIRepo(client), nil).Create(ctx, definition, nil), "create referenced external API")

	feat := &feature.Feature{
		Key:                 "cache_persistence_flag",
		Name:                "Cache Persistence Flag",
		Description:         "tests cache config persistence",
		Enabled:             true,
		EvalCacheEnabled:    true,
		EvalCacheTTLSeconds: 120,
		ValueType:           feature.ValueTypeBoolean,
		DefaultValue:        false,
		AccessPolicy:        feature.AccessPolicyPublic,
		CreatedBy:           "tester",
		UpdatedBy:           "tester",
	}
	mustNoError(t, svc.Create(ctx, feat), "create feature")
	mustNoError(t, svc.AddRule(ctx, feat.Key, &feature.Rule{
		Name:       "cache rule",
		Priority:   1,
		Enabled:    true,
		Expression: "true",
		Value:      true,
		ExternalAPIBindings: []feature.ExternalAPIBinding{
			{
				ExternalAPIKey: definition.Key,
				FailMode:       feature.FailModeOpen,
				CacheEnabled:   true,
				CacheTTL:       5,
			},
		},
	}), "add rule")
	return feat.Key
}

func createCacheConfigAuthProfile(ctx context.Context, t *testing.T, svc *authprofile.Service) string {
	t.Helper()

	profile := &authprofile.Profile{
		Key:             "cache-auth",
		Name:            "Cache Auth",
		Active:          true,
		Type:            authprofile.TypeCustom,
		CacheEnabled:    true,
		CacheTTLSeconds: 45,
		Config: map[string]any{
			"url":            "https://auth.example.com/validate",
			"method":         "POST",
			"headers":        []any{},
			"body":           []any{},
			"requestHeaders": []any{},
			"successRule": map[string]any{
				"type": "any_2xx",
			},
		},
		CreatedBy: "tester",
		UpdatedBy: "tester",
	}
	mustNoError(t, svc.Create(ctx, profile, nil), "create auth profile")
	return profile.Key
}

func createCacheConfigSegment(ctx context.Context, t *testing.T, svc *segment.Service) string {
	t.Helper()

	seg := &segment.Segment{
		Key:                       "cache-segment",
		Name:                      "Cache Segment",
		Description:               "segment cache config",
		MembershipCacheEnabled:    true,
		MembershipCacheTTLSeconds: 61,
		RecordCacheEnabled:        true,
		RecordCacheTTLSeconds:     300,
		CreatedBy:                 "tester",
		UpdatedBy:                 "tester",
	}
	mustNoError(t, svc.Create(ctx, seg), "create segment")
	return seg.Key
}

func createCacheConfigExperiment(ctx context.Context, t *testing.T, svc *experiment.Service, featureKey string) string {
	t.Helper()

	exp := &experiment.Experiment{
		FeatureKey:            featureKey,
		Name:                  "Cache Experiment",
		Description:           "experiment cache config",
		Variants:              []experiment.Variant{{Key: "control", Value: false, Weight: 50}, {Key: "treatment", Value: true, Weight: 50}},
		Status:                experiment.StatusDraft,
		LookupCacheEnabled:    true,
		LookupCacheTTLSeconds: 75,
		CreatedBy:             "tester",
	}
	mustNoError(t, svc.Create(ctx, exp), "create experiment")
	return exp.ID
}

func mustNoError(t *testing.T, err error, action string) {
	t.Helper()
	if err != nil {
		t.Fatalf("%s: %v", action, err)
	}
}

func assertFeatureCacheConfig(ctx context.Context, t *testing.T, repo *FeatureRepo, key string) {
	t.Helper()

	storedFeature, err := repo.GetByKey(ctx, key)
	mustNoError(t, err, "get feature")
	if !storedFeature.EvalCacheEnabled || storedFeature.EvalCacheTTLSeconds != 120 {
		t.Fatalf("feature cache config = %+v, want enabled ttl=120", storedFeature)
	}
	if len(storedFeature.Rules) != 1 {
		t.Fatalf("rules length = %d, want 1", len(storedFeature.Rules))
	}
	if len(storedFeature.Rules[0].ExternalAPIBindings) != 1 {
		t.Fatalf("external api bindings length = %d, want 1", len(storedFeature.Rules[0].ExternalAPIBindings))
	}
	if !storedFeature.Rules[0].ExternalAPIBindings[0].CacheEnabled || storedFeature.Rules[0].ExternalAPIBindings[0].CacheTTL != 30 {
		t.Fatalf("rule cache binding = %+v, want enabled ttl=30", storedFeature.Rules[0].ExternalAPIBindings[0])
	}
	listedFeatures, err := repo.List(ctx, feature.ListParams{Page: 1, PageSize: 20, View: feature.ListViewSummary})
	mustNoError(t, err, "list features")
	if len(listedFeatures.Data) == 0 || !listedFeatures.Data[0].EvalCacheEnabled || listedFeatures.Data[0].EvalCacheTTLSeconds != 120 {
		t.Fatalf("listed feature cache config = %+v", listedFeatures.Data)
	}
}

func assertAuthProfileCacheConfig(ctx context.Context, t *testing.T, repo *AuthProfileRepo, key string) {
	t.Helper()

	storedAuthProfile, err := repo.GetByKey(ctx, key)
	mustNoError(t, err, "get auth profile")
	if !storedAuthProfile.CacheEnabled || storedAuthProfile.CacheTTLSeconds != 45 {
		t.Fatalf("auth profile cache config = %+v, want enabled ttl=45", storedAuthProfile)
	}
	listedAuthProfiles, err := repo.List(ctx)
	mustNoError(t, err, "list auth profiles")
	if len(listedAuthProfiles) == 0 || !listedAuthProfiles[0].CacheEnabled || listedAuthProfiles[0].CacheTTLSeconds != 45 {
		t.Fatalf("listed auth profile cache config = %+v", listedAuthProfiles)
	}
}

func assertSegmentCacheConfig(ctx context.Context, t *testing.T, repo *SegmentRepo, key string) {
	t.Helper()

	storedSegment, err := repo.GetByKey(ctx, key)
	mustNoError(t, err, "get segment")
	if !storedSegment.MembershipCacheEnabled || storedSegment.MembershipCacheTTLSeconds != 61 {
		t.Fatalf("segment membership cache config = %+v, want enabled ttl=61", storedSegment)
	}
	if !storedSegment.RecordCacheEnabled || storedSegment.RecordCacheTTLSeconds != 300 {
		t.Fatalf("segment record cache config = %+v, want enabled ttl=300", storedSegment)
	}
	listedSegments, err := repo.List(ctx, segment.ListParams{Page: 1, PageSize: 20})
	mustNoError(t, err, "list segments")
	if len(listedSegments.Data) == 0 || !listedSegments.Data[0].MembershipCacheEnabled || listedSegments.Data[0].RecordCacheTTLSeconds != 300 {
		t.Fatalf("listed segment cache config = %+v", listedSegments.Data)
	}
}

func assertExperimentCacheConfig(ctx context.Context, t *testing.T, repo *ExperimentRepo, id string) {
	t.Helper()

	storedExperiment, err := repo.GetByID(ctx, id)
	mustNoError(t, err, "get experiment")
	if !storedExperiment.LookupCacheEnabled || storedExperiment.LookupCacheTTLSeconds != 75 {
		t.Fatalf("experiment cache config = %+v, want enabled ttl=75", storedExperiment)
	}
	listedExperiments, err := repo.List(ctx)
	mustNoError(t, err, "list experiments")
	if len(listedExperiments) == 0 || !listedExperiments[0].LookupCacheEnabled || listedExperiments[0].LookupCacheTTLSeconds != 75 {
		t.Fatalf("listed experiment cache config = %+v", listedExperiments)
	}
}

func TestFeatureRepoListSummaryLoadsCountsWithoutHydratingRules(t *testing.T) {
	client, ctx := newIntegrationClient(t)
	defer client.Close()

	featureRepo := NewFeatureRepo(client)
	featureSvc := feature.NewService(featureRepo)
	packRepo := NewPackRepo(client)
	now := time.Now().UTC()

	input := &feature.Feature{
		Key:          "summary_flag",
		Name:         "Summary Flag",
		Description:  "summary listing",
		Enabled:      true,
		ValueType:    feature.ValueTypeBoolean,
		DefaultValue: false,
		AccessPolicy: feature.AccessPolicyPublic,
		CreatedBy:    "tester",
		UpdatedBy:    "tester",
	}
	if err := featureSvc.Create(ctx, input); err != nil {
		t.Fatalf("create feature: %v", err)
	}

	rule := &feature.Rule{
		Name:       "summary rule",
		Priority:   1,
		Enabled:    true,
		Expression: `user.cohort == "beta"`,
		Value:      true,
	}
	if err := featureSvc.AddRule(ctx, input.Key, rule); err != nil {
		t.Fatalf("add rule: %v", err)
	}

	if err := packRepo.Create(ctx, &pack.Pack{
		Key:         "summary_pack",
		Name:        "Summary Pack",
		Description: "contains the summary flag",
		FeatureKeys: []string{input.Key},
		Enabled:     true,
		CreatedAt:   now,
		UpdatedAt:   now,
		CreatedBy:   "tester",
		UpdatedBy:   "tester",
	}); err != nil {
		t.Fatalf("create pack: %v", err)
	}

	result, err := featureRepo.List(ctx, feature.ListParams{
		Page:     1,
		PageSize: 20,
		View:     feature.ListViewSummary,
	})
	if err != nil {
		t.Fatalf("list summary: %v", err)
	}
	if len(result.Data) != 1 {
		t.Fatalf("summary length = %d, want 1", len(result.Data))
	}

	item := result.Data[0]
	if item.RuleCount != 1 {
		t.Fatalf("ruleCount = %d, want 1", item.RuleCount)
	}
	if item.PackCount != 1 {
		t.Fatalf("packCount = %d, want 1", item.PackCount)
	}
	if len(item.Rules) != 0 {
		t.Fatalf("rules length = %d, want 0", len(item.Rules))
	}
	if item.DefaultValue != nil {
		t.Fatalf("defaultValue = %#v, want nil for summary view", item.DefaultValue)
	}
}

func TestSegmentServiceReplaceRecords(t *testing.T) {
	client, ctx := newIntegrationClient(t)
	defer client.Close()

	segmentSvc := segment.NewService(NewSegmentRepo(client), NewSegmentRecordRepo(client), nil)
	segmentSvc.SetTxManager(client)

	seg := &segment.Segment{
		Key:         "beta_users",
		Name:        "Beta Users",
		Description: "eligible users",
		CreatedBy:   "tester",
		UpdatedBy:   "tester",
	}
	if err := segmentSvc.Create(ctx, seg); err != nil {
		t.Fatalf("create segment: %v", err)
	}

	schema := map[string]any{
		"type": "array",
		"items": map[string]any{
			"type":                 "object",
			"additionalProperties": true,
			"properties": map[string]any{
				"id":     map[string]any{"type": "string"},
				"cohort": map[string]any{"type": "string"},
			},
			"required": []any{"id", "cohort"},
		},
	}

	imported, err := segmentSvc.ReplaceRecords(ctx, seg.Key, segment.ReplaceInput{
		SourceType:    segment.SourceTypeJSON,
		RecordKeyPath: "id",
		Schema:        schema,
		Records: []map[string]any{
			{"id": "user-1", "cohort": "beta"},
			{"id": "user-2", "cohort": "beta"},
		},
		UpdatedBy: "tester",
	})
	if err != nil {
		t.Fatalf("replace records: %v", err)
	}
	if imported.RecordCount != 2 {
		t.Fatalf("count = %d, want 2", imported.RecordCount)
	}

	isMember, err := segmentSvc.IsMember(ctx, seg.Key, "user-1", "")
	if err != nil {
		t.Fatalf("is member: %v", err)
	}
	if !isMember {
		t.Fatal("expected user-1 to be part of the segment")
	}

	stored, err := segmentSvc.GetByKey(ctx, seg.Key)
	if err != nil {
		t.Fatalf("get segment: %v", err)
	}
	if stored.RecordCount != 2 {
		t.Fatalf("recordCount = %d, want 2", stored.RecordCount)
	}
	if stored.ActiveDatasetVersion == "" {
		t.Fatal("expected active dataset version to be set")
	}
}

func TestPackActivationRepoFindActiveFeatureKeys(t *testing.T) {
	client, ctx := newIntegrationClient(t)
	defer client.Close()

	featureSvc := feature.NewService(NewFeatureRepo(client))
	now := time.Now().UTC()

	feat := &feature.Feature{
		Key:          "pack_flag",
		Name:         "Pack flag",
		Description:  "granted by pack",
		Enabled:      true,
		ValueType:    feature.ValueTypeBoolean,
		DefaultValue: false,
		AccessPolicy: feature.AccessPolicyPublic,
		CreatedBy:    "tester",
		UpdatedBy:    "tester",
	}
	if err := featureSvc.Create(ctx, feat); err != nil {
		t.Fatalf("create feature: %v", err)
	}

	packRepo := NewPackRepo(client)
	if err := packRepo.Create(ctx, &pack.Pack{
		Key:         "starter_pack",
		Name:        "Starter Pack",
		Description: "base entitlement",
		FeatureKeys: []string{feat.Key},
		Enabled:     true,
		CreatedAt:   now,
		UpdatedAt:   now,
		CreatedBy:   "tester",
		UpdatedBy:   "tester",
	}); err != nil {
		t.Fatalf("create pack: %v", err)
	}

	activationRepo := NewPackActivationRepo(client)
	if err := activationRepo.Create(ctx, &pack.Activation{
		PackKey:     "starter_pack",
		TargetType:  pack.TargetTenant,
		TargetID:    "tenant-1",
		ActivatedAt: now,
		ActivatedBy: "tester",
	}); err != nil {
		t.Fatalf("create activation: %v", err)
	}

	matches, err := activationRepo.Resolve(ctx, []string{feat.Key}, pack.Target{TenantID: "tenant-1"})
	if err != nil {
		t.Fatalf("find active feature keys: %v", err)
	}
	if !reflect.DeepEqual(matches, pack.Matches{feat.Key: {FeatureID: feat.ID, FeatureUpdatedAt: feat.UpdatedAt, Packs: []pack.Match{{Key: "starter_pack", Granted: true}}}}) {
		t.Fatalf("matches = %#v, want starter_pack granting %s", matches, feat.Key)
	}
}

func TestScheduleRepoClaimNextPending(t *testing.T) {
	client, ctx := newIntegrationClient(t)
	defer client.Close()

	featureSvc := feature.NewService(NewFeatureRepo(client))
	feat := &feature.Feature{
		Key:          "scheduled_flag",
		Name:         "Scheduled Flag",
		Description:  "used by scheduler",
		Enabled:      true,
		ValueType:    feature.ValueTypeBoolean,
		DefaultValue: false,
		AccessPolicy: feature.AccessPolicyPublic,
		CreatedBy:    "tester",
		UpdatedBy:    "tester",
	}
	if err := featureSvc.Create(ctx, feat); err != nil {
		t.Fatalf("create feature: %v", err)
	}

	scheduleRepo := NewScheduleRepo(client)
	change := &schedule.ScheduledChange{
		FeatureKey:  feat.Key,
		ChangeType:  schedule.ChangeToggle,
		Payload:     map[string]any{"enabled": true},
		ScheduledAt: time.Now().UTC().Add(-time.Minute),
		Status:      schedule.StatusPending,
		CreatedBy:   "tester",
		CreatedAt:   time.Now().UTC(),
	}
	if err := scheduleRepo.Create(ctx, change); err != nil {
		t.Fatalf("create schedule: %v", err)
	}

	claimed, err := scheduleRepo.ClaimNextPending(ctx)
	if err != nil {
		t.Fatalf("claim pending schedule: %v", err)
	}
	if claimed == nil {
		t.Fatal("expected a pending schedule to be claimed")
	}
	if claimed.Status != schedule.StatusExecuting {
		t.Fatalf("claimed status = %q, want %q", claimed.Status, schedule.StatusExecuting)
	}

	if err := scheduleRepo.SetCompleted(ctx, claimed.ID); err != nil {
		t.Fatalf("set completed: %v", err)
	}

	next, err := scheduleRepo.ClaimNextPending(ctx)
	if err != nil {
		t.Fatalf("claim after completion: %v", err)
	}
	if next != nil {
		t.Fatalf("expected no more pending schedules, got %#v", next)
	}
}

func TestExperimentServiceDeclareWinner(t *testing.T) {
	client, ctx := newIntegrationClient(t)
	defer client.Close()

	featureRepo := NewFeatureRepo(client)
	featureSvc := feature.NewService(featureRepo)
	feat := &feature.Feature{
		Key:          "experiment_flag",
		Name:         "Experiment Flag",
		Description:  "winner should update this",
		Enabled:      true,
		ValueType:    feature.ValueTypeBoolean,
		DefaultValue: false,
		AccessPolicy: feature.AccessPolicyPublic,
		CreatedBy:    "tester",
		UpdatedBy:    "tester",
	}
	if err := featureSvc.Create(ctx, feat); err != nil {
		t.Fatalf("create feature: %v", err)
	}

	experimentRepo := NewExperimentRepo(client)
	exp := &experiment.Experiment{
		FeatureKey:  feat.Key,
		Name:        "Checkout Variant Test",
		Description: "winner application",
		Variants: []experiment.Variant{
			{Key: "control", Value: false, Weight: 50},
			{Key: "winner", Value: true, Weight: 50},
		},
		Metrics: []experiment.Metric{
			{Key: "conversion", Name: "Conversion"},
		},
		Status:      experiment.StatusCompleted,
		CompletedAt: ptrTime(time.Now().UTC()),
		CreatedBy:   "tester",
		CreatedAt:   time.Now().UTC(),
		UpdatedAt:   time.Now().UTC(),
	}
	if err := experimentRepo.Create(ctx, exp); err != nil {
		t.Fatalf("create experiment: %v", err)
	}

	expSvc := experiment.NewService(
		experimentRepo,
		NewExposureRepo(client),
		NewConversionRepo(client),
		featureSvc,
		nil,
	)
	expSvc.SetTxManager(client)

	if err := expSvc.DeclareWinner(ctx, exp.ID, "winner"); err != nil {
		t.Fatalf("declare winner: %v", err)
	}

	storedFeature, err := featureRepo.GetByKey(ctx, feat.Key)
	if err != nil {
		t.Fatalf("get feature after winner: %v", err)
	}
	updatedDefault, ok := storedFeature.DefaultValue.(bool)
	if !ok || !updatedDefault {
		t.Fatalf("defaultValue = %#v, want true", storedFeature.DefaultValue)
	}

	storedExperiment, err := experimentRepo.GetByID(ctx, exp.ID)
	if err != nil {
		t.Fatalf("get experiment after winner: %v", err)
	}
	if storedExperiment.WinnerKey != "winner" {
		t.Fatalf("winnerKey = %q, want winner", storedExperiment.WinnerKey)
	}
}

func newIntegrationClient(t *testing.T) (*Client, context.Context) {
	t.Helper()
	client := newEmptyIntegrationClient(t)
	if err := RunMigrations(context.Background(), client); err != nil {
		t.Fatalf("run migrations: %v", err)
	}
	return client, workspace.WithKey(context.Background(), "default")
}

func newEmptyIntegrationClient(t *testing.T) *Client {
	t.Helper()

	baseURL := os.Getenv("DATABASE_URL")
	if baseURL == "" {
		baseURL = defaultIntegrationDatabaseURL
	}

	adminConn, err := pgx.Connect(context.Background(), baseURL)
	if err != nil {
		t.Skipf("postgres is not available for integration tests: %v", err)
	}

	dbName := fmt.Sprintf("feature_evaluator_it_%d", time.Now().UnixNano())
	if _, err := adminConn.Exec(context.Background(), "CREATE DATABASE "+dbName); err != nil {
		_ = adminConn.Close(context.Background())
		t.Skipf("cannot create temporary database %q: %v", dbName, err)
	}

	t.Cleanup(func() {
		_, _ = adminConn.Exec(context.Background(), "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1", dbName)
		_, _ = adminConn.Exec(context.Background(), "DROP DATABASE IF EXISTS "+dbName)
		_ = adminConn.Close(context.Background())
	})

	testURL := databaseURLWithName(t, baseURL, dbName)
	client, err := NewClient(context.Background(), Config{
		DatabaseURL:       testURL,
		MaxConns:          4,
		MinConns:          1,
		MaxConnLifetime:   5 * time.Minute,
		MaxConnIdleTime:   time.Minute,
		HealthcheckPeriod: time.Minute,
		ConnectionTimeout: 5 * time.Second,
	})
	if err != nil {
		t.Fatalf("create postgres client: %v", err)
	}
	t.Cleanup(client.Close)
	return client
}

func databaseURLWithName(t *testing.T, baseURL, dbName string) string {
	t.Helper()

	parsed, err := url.Parse(baseURL)
	if err != nil {
		t.Fatalf("parse database url: %v", err)
	}
	parsed.Path = "/" + dbName
	return parsed.String()
}

func ptrTime(value time.Time) *time.Time {
	return &value
}

type noopSecretCipher struct{}

func (noopSecretCipher) EncryptMap(payload map[string]string, _ string) (string, error) {
	return "", nil
}

func (noopSecretCipher) DecryptMap(_ string, _ string) (map[string]string, error) {
	return map[string]string{}, nil
}
