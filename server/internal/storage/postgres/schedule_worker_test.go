package postgres

import (
	"context"
	"slices"
	"testing"
	"time"

	"github.com/rendis/feature-evaluator/internal/domain/changelog"
	"github.com/rendis/feature-evaluator/internal/domain/feature"
	"github.com/rendis/feature-evaluator/internal/domain/schedule"
	"github.com/rendis/feature-evaluator/internal/domain/workspace"
	"github.com/stretchr/testify/require"
)

func seedDueSchedule(ctx context.Context, t *testing.T, client *Client) *schedule.ScheduledChange {
	t.Helper()
	f := &feature.Feature{
		Key: "scheduled_flag", Name: "Flag", Enabled: true, ValueType: feature.ValueTypeBoolean,
		DefaultValue: false, AccessPolicy: feature.AccessPolicyPublic, Environments: []string{"dev"},
	}
	if err := feature.NewService(NewFeatureRepo(client)).Create(ctx, f); err != nil {
		t.Fatal(err)
	}
	sc := &schedule.ScheduledChange{
		FeatureKey: f.Key, ChangeType: schedule.ChangeUpdate,
		Payload:     map[string]any{"defaultValue": true, "environments": []string{}},
		ScheduledAt: time.Now().Add(-time.Minute), CreatedAt: time.Now(), Status: schedule.StatusPending,
	}
	if err := NewScheduleRepo(client).Create(ctx, sc); err != nil {
		t.Fatal(err)
	}
	return sc
}

func TestScheduleWorkerRollsBackAndRetries(t *testing.T) {
	client, ctx := newIntegrationClient(t)
	sc := seedDueSchedule(ctx, t, client)
	repo := NewScheduleRepo(client)
	features := feature.NewService(NewFeatureRepo(client))
	history := changelog.NewService(NewChangelogRepo(client))
	invalidations := 0
	worker := schedule.NewWorker(repo, features, history, func(_ context.Context, ws, key string) {
		invalidations++
		stored, err := repo.GetByID(ctx, sc.ID)
		if err != nil || stored.Status != schedule.StatusCompleted || ws != sc.WorkspaceKey || key != sc.FeatureKey {
			t.Fatalf("invalidation before commit or wrong target: %s %s %#v %v", ws, key, stored, err)
		}
	})

	// Force the final statement to fail after writing the feature and changelog.
	if _, err := client.pool.Exec(ctx, "ALTER TABLE schedules ADD CONSTRAINT fail_finish CHECK (status <> 'completed')"); err != nil {
		t.Fatal(err)
	}
	if processed, err := worker.ProcessNext(ctx); err == nil || processed {
		t.Fatalf("expected rolled back transaction, got %v, %v", processed, err)
	}
	require.Zero(t, invalidations)
	assertScheduleRolledBack(ctx, t, client, sc)

	if _, err := client.pool.Exec(ctx, "ALTER TABLE schedules DROP CONSTRAINT fail_finish"); err != nil {
		t.Fatal(err)
	}
	if processed, err := worker.ProcessNext(ctx); err != nil || !processed || invalidations != 1 {
		t.Fatalf("expected one successful retry: %v, %v, %d", processed, err, invalidations)
	}
	assertScheduleCommitted(ctx, t, client, sc)
}

func assertScheduleRolledBack(ctx context.Context, t *testing.T, client *Client, sc *schedule.ScheduledChange) {
	t.Helper()
	repo := NewScheduleRepo(client)
	features := NewFeatureRepo(client)
	stored, err := repo.GetByID(ctx, sc.ID)
	if err != nil || stored.Status != schedule.StatusPending {
		t.Fatalf("expected pending schedule: %#v, %v", stored, err)
	}
	f, err := features.GetByKey(ctx, sc.FeatureKey)
	if err != nil || f.DefaultValue != false || !slices.Equal(f.Environments, []string{"dev"}) {
		t.Fatalf("feature changed on rollback: %#v, %v", f, err)
	}
}

func assertScheduleCommitted(ctx context.Context, t *testing.T, client *Client, sc *schedule.ScheduledChange) {
	t.Helper()
	repo := NewScheduleRepo(client)
	features := NewFeatureRepo(client)
	f, err := features.GetByKey(ctx, sc.FeatureKey)
	if err != nil || f.DefaultValue != true || len(f.Environments) != 0 {
		t.Fatalf("expected changed default and all environments: %#v, %v", f, err)
	}
	var count int
	if err := client.pool.QueryRow(ctx, "SELECT count(*) FROM changelog WHERE metadata->>'scheduleId'=$1", sc.ID).Scan(&count); err != nil || count != 1 {
		t.Fatalf("expected one history entry: %d, %v", count, err)
	}
	// A cancellation that read pending before execution must not delete completed history.
	if err := repo.Delete(ctx, sc.ID); err == nil {
		t.Fatal("stale cancellation deleted completed schedule")
	}
}

func TestScheduleWorkerRetriesWithoutBlockingOtherWorkspaces(t *testing.T) {
	client, ctx := newIntegrationClient(t)
	first := seedDueSchedule(ctx, t, client)
	repo := NewScheduleRepo(client)
	second := &schedule.ScheduledChange{
		FeatureKey: first.FeatureKey, ChangeType: schedule.ChangeToggle,
		Payload: map[string]any{"enabled": false}, ScheduledAt: first.ScheduledAt.Add(time.Second),
		CreatedAt: time.Now(), Status: schedule.StatusPending,
	}
	require.NoError(t, repo.Create(ctx, second))
	_, err := client.pool.Exec(ctx, `
		INSERT INTO workspaces (id, key, name, created_at, updated_at)
		VALUES (gen_random_uuid(), 'other', 'Other', now(), now());
		ALTER TABLE schedules ADD CONSTRAINT fail_first
		    CHECK (workspace_key <> 'default' OR change_type <> 'update' OR status <> 'completed')`)
	require.NoError(t, err)
	otherCtx := workspace.WithKey(ctx, "other")
	other := seedDueSchedule(otherCtx, t, client)
	features := feature.NewService(NewFeatureRepo(client))
	var invalidated []string
	worker := schedule.NewWorker(repo, features, changelog.NewService(NewChangelogRepo(client)),
		func(_ context.Context, ws, _ string) { invalidated = append(invalidated, ws) })

	worker.Poll(ctx)
	require.Equal(t, []string{"other"}, invalidated)
	assertScheduleCommitted(otherCtx, t, client, other)
	assertScheduleRolledBack(ctx, t, client, first)
	stored, err := repo.GetByID(ctx, second.ID)
	require.NoError(t, err)
	require.Equal(t, schedule.StatusPending, stored.Status)

	_, err = client.pool.Exec(ctx, "ALTER TABLE schedules DROP CONSTRAINT fail_first")
	require.NoError(t, err)
	worker.Poll(ctx)
	require.Equal(t, []string{"other", "default", "default"}, invalidated)
	assertScheduleCommitted(ctx, t, client, first)
	stored, err = repo.GetByID(ctx, second.ID)
	require.NoError(t, err)
	require.Equal(t, schedule.StatusCompleted, stored.Status)
	current, err := features.GetByKey(ctx, first.FeatureKey)
	require.NoError(t, err)
	require.False(t, current.Enabled)
}

func TestScheduleWorkerRejectsIncompatibleStoredPayload(t *testing.T) {
	client, ctx := newIntegrationClient(t)
	sc := seedDueSchedule(ctx, t, client)
	if _, err := client.pool.Exec(ctx, `UPDATE features SET value_type='string', default_value='"now a string"' WHERE key=$1`, sc.FeatureKey); err != nil {
		t.Fatal(err)
	}
	repo := NewScheduleRepo(client)
	features := feature.NewService(NewFeatureRepo(client))
	worker := schedule.NewWorker(repo, features, nil, nil)
	if processed, err := worker.ProcessNext(ctx); err != nil || !processed {
		t.Fatalf("expected terminal failure: %v, %v", processed, err)
	}
	stored, err := repo.GetByID(ctx, sc.ID)
	if err != nil || stored.Status != schedule.StatusFailed || stored.Error == "" {
		t.Fatalf("expected failed schedule: %#v, %v", stored, err)
	}
	f, err := features.GetByKey(ctx, sc.FeatureKey)
	if err != nil || f.DefaultValue != "now a string" || !slices.Equal(f.Environments, []string{"dev"}) {
		t.Fatalf("unexpected mutation: %#v, %v", f, err)
	}
}

func TestScheduleWorkersSerializePerFeature(t *testing.T) {
	client, ctx := newIntegrationClient(t)
	first := seedDueSchedule(ctx, t, client)
	repo := NewScheduleRepo(client)
	second := *first
	second.ID = ""
	second.ScheduledAt = first.ScheduledAt.Add(time.Second)
	if err := repo.Create(ctx, &second); err != nil {
		t.Fatal(err)
	}
	tx, err := client.pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = tx.Rollback(ctx) }()
	claimed, err := repo.ClaimNextPending(withTx(ctx, tx))
	if err != nil || claimed == nil || claimed.ID != first.ID {
		t.Fatalf("expected earliest claim: %#v %v", claimed, err)
	}
	other, err := repo.ClaimNextPending(ctx)
	if err != nil || other != nil {
		t.Fatalf("concurrent worker must skip the locked feature: %#v %v", other, err)
	}
}

// A worker handling B while the first change on A is locked must not leave
// a gap in A's queue when the first worker commits and immediately polls again.
func TestScheduleWorkersMaintainOrderAcrossCommits(t *testing.T) {
	client, ctx := newIntegrationClient(t)
	first := seedDueSchedule(ctx, t, client)
	repo := NewScheduleRepo(client)
	features := feature.NewService(NewFeatureRepo(client))
	require.NoError(t, features.Create(ctx, &feature.Feature{
		Key: "other_flag", Name: "Other", DefaultValue: false,
		ValueType: feature.ValueTypeBoolean, AccessPolicy: feature.AccessPolicyPublic,
	}))
	add := func(key string, offset int, enabled bool) string {
		sc := &schedule.ScheduledChange{
			FeatureKey: key, ChangeType: schedule.ChangeToggle, Payload: map[string]any{"enabled": enabled},
			ScheduledAt: first.ScheduledAt.Add(time.Duration(offset) * time.Second),
			CreatedAt:   time.Now(), Status: schedule.StatusPending,
		}
		require.NoError(t, repo.Create(ctx, sc))
		return sc.ID
	}
	second := add(first.FeatureKey, 1, true)
	other := add("other_flag", 2, true)
	last := add(first.FeatureKey, 3, false)
	worker := schedule.NewWorker(repo, features, nil, nil)
	process := func(runCtx context.Context) {
		t.Helper()
		ok, err := worker.ProcessNext(runCtx)
		require.NoError(t, err)
		require.True(t, ok)
	}
	check := func(readCtx context.Context, id string, want schedule.Status) {
		t.Helper()
		got, err := repo.GetByID(readCtx, id)
		require.NoError(t, err)
		require.Equal(t, want, got.Status)
	}
	a, err := client.pool.Begin(ctx)
	require.NoError(t, err)
	defer func() { _ = a.Rollback(ctx) }()
	process(withTx(ctx, a))
	b, err := client.pool.Begin(ctx)
	require.NoError(t, err)
	defer func() { _ = b.Rollback(ctx) }()
	process(withTx(ctx, b))
	check(withTx(ctx, b), other, schedule.StatusCompleted)
	require.NoError(t, a.Commit(ctx))
	process(ctx)
	check(ctx, second, schedule.StatusCompleted)
	check(ctx, last, schedule.StatusPending)
	require.NoError(t, b.Commit(ctx))
	process(ctx)
	current, err := features.GetByKey(ctx, first.FeatureKey)
	require.NoError(t, err)
	require.False(t, current.Enabled)
}
