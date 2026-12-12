package postgres

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"os"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/rendis/feature-evaluator/internal/domain/authprofile"
	"github.com/rendis/feature-evaluator/internal/domain/evaluation"
	"github.com/rendis/feature-evaluator/internal/domain/feature"
	"github.com/rendis/feature-evaluator/internal/domain/workspace"
	"github.com/rendis/feature-evaluator/internal/incomingauth"
	"github.com/rendis/feature-evaluator/internal/secrets"
	"github.com/rendis/feature-evaluator/internal/storage/redis"
	"github.com/rendis/feature-evaluator/pkg/apierror"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

const authProfileReferenceMigration = "010_auth_profile_reference_integrity.sql"

func TestAuthProfileReferenceMigrationPreservesExistingBinding(t *testing.T) {
	client := newEmptyIntegrationClient(t)
	ctx := workspace.WithKey(t.Context(), workspace.DefaultKey)
	entries, err := migrationFS.ReadDir("migrations")
	require.NoError(t, err)
	require.NoError(t, client.WithinTx(ctx, func(txCtx context.Context) error {
		db := client.db(txCtx)
		if err := lockMigrations(txCtx, db); err != nil {
			return err
		}
		for _, entry := range entries {
			if entry.Name() >= authProfileReferenceMigration {
				break
			}
			if err := applyMigration(txCtx, db, entry.Name()); err != nil {
				return err
			}
		}
		return nil
	}))

	profiles := newReferenceAuthProfileService(t, client)
	profile := createReferenceAuthProfile(ctx, t, profiles, "identity")
	flag := createProfileBoundFlag(ctx, t, client, profile.Key)

	require.NoError(t, RunMigrations(ctx, client))
	requireProfileUseConflict(t, profiles.Delete(ctx, profile.Key))
	got, err := NewFeatureRepo(client).GetByKey(ctx, flag.Key)
	require.NoError(t, err)
	require.Equal(t, profile.ID, got.AuthProfileID)
	require.Equal(t, profile.Key, got.AuthProfileKey)

	// The immutable lookup remains scoped even when a workspace uses the same key.
	other := &workspace.Workspace{Key: "workspace_" + uuid.NewString(), Name: "Other workspace"}
	require.NoError(t, workspace.NewService(NewWorkspaceRepo(client)).Create(ctx, other))
	otherCtx := workspace.WithKey(ctx, other.Key)
	otherProfile := createReferenceAuthProfile(otherCtx, t, profiles, profile.Key)
	require.NotEqual(t, profile.ID, otherProfile.ID)
	_, _, err = profiles.ResolveByID(otherCtx, profile.ID)
	requireAPIError(t, err, 404, "error.authProfileNotFound")
}

func TestAuthProfileDeleteLosesRaceToFeatureBinding(t *testing.T) {
	client, baseCtx := newIntegrationClient(t)
	ctx, cancel := context.WithTimeout(baseCtx, 10*time.Second)
	defer cancel()
	profiles := newReferenceAuthProfileService(t, client)
	profile := createReferenceAuthProfile(ctx, t, profiles, "identity")
	tx, err := client.pool.Begin(ctx)
	require.NoError(t, err)
	defer func() { _ = tx.Rollback(context.Background()) }()
	flag := createProfileBoundFlag(withTx(ctx, tx), t, client, profile.Key)

	deleted := make(chan error, 1)
	go func() { deleted <- profiles.Delete(ctx, profile.Key) }()
	waitForBlockedProfileDelete(ctx, t, client, tx.Conn().PgConn().PID())
	require.NoError(t, tx.Commit(ctx))
	requireProfileUseConflict(t, <-deleted)

	got, err := NewFeatureRepo(client).GetByKey(ctx, flag.Key)
	require.NoError(t, err)
	require.Equal(t, profile.ID, got.AuthProfileID)
}

func TestAuthProfileDeleteDoesNotFollowAReusedKeyWhileBlocked(t *testing.T) {
	client, baseCtx := newIntegrationClient(t)
	ctx, cancel := context.WithTimeout(baseCtx, 10*time.Second)
	defer cancel()
	profiles := newReferenceAuthProfileService(t, client)
	original := createReferenceAuthProfile(ctx, t, profiles, "identity")
	tx, err := client.pool.Begin(ctx)
	require.NoError(t, err)
	defer func() { _ = tx.Rollback(context.Background()) }()
	_, err = tx.Exec(ctx, "SELECT id FROM auth_profiles WHERE id = $1 FOR UPDATE", original.ID)
	require.NoError(t, err)

	deleted := make(chan error, 1)
	go func() { deleted <- profiles.Delete(ctx, original.Key) }()
	waitForBlockedProfileDelete(ctx, t, client, tx.Conn().PgConn().PID())
	txCtx := withTx(ctx, tx)
	renamed := *original
	renamed.Key = "renamed_identity"
	require.NoError(t, profiles.Update(txCtx, original.Key, &renamed, nil, false))
	replacement := createReferenceAuthProfile(txCtx, t, profiles, original.Key)
	require.NoError(t, tx.Commit(ctx))
	requireAPIError(t, <-deleted, 404, "error.authProfileNotFound")

	reloaded, err := profiles.GetByKey(ctx, original.Key)
	require.NoError(t, err)
	require.Equal(t, replacement.ID, reloaded.ID)
	reloaded, err = profiles.GetByKey(ctx, renamed.Key)
	require.NoError(t, err)
	require.Equal(t, original.ID, reloaded.ID)
}

func TestAuthProfileEvaluationKeepsIdentityAcrossRename(t *testing.T) {
	client, baseCtx := newIntegrationClient(t)
	ctx, cancel := context.WithTimeout(baseCtx, 10*time.Second)
	defer cancel()
	profiles := newReferenceAuthProfileService(t, client)
	profile := createReferenceAuthProfile(ctx, t, profiles, "identity")
	flag := createProfileBoundFlag(ctx, t, client, profile.Key)
	base := NewFeatureRepo(client)
	eval := evaluation.NewService(base, nil, nil, nil)
	validator := &profileValidationBarrier{
		validator: incomingauth.NewValidator(nil, profiles),
		pending:   make(chan string, 1), release: make(chan struct{}),
	}
	eval.SetAuthValidator(validator)
	input := evaluation.EvalContext{Input: map[string]any{"headers": map[string]any{"x-synthetic-token": "synthetic-original"}}}

	results := make(chan evaluation.Result, 1)
	go func() { results <- eval.Evaluate(ctx, evaluation.Request{FeatureKey: flag.Key}, input) }()
	select {
	case id := <-validator.pending:
		require.Equal(t, profile.ID, id)
	case <-ctx.Done():
		t.Fatal("evaluation did not reach inbound auth")
	}

	renamed := *profile
	renamed.Key = "renamed_identity"
	require.NoError(t, profiles.Update(ctx, profile.Key, &renamed, nil, false))

	replacement := &authprofile.Profile{
		Key: profile.Key, Name: "Replacement", Active: true, Type: authprofile.TypeAPIKey,
		Config: map[string]any{"location": "header", "name": "X-Synthetic-Token"},
	}
	require.NoError(t, profiles.Create(ctx, replacement, map[string]string{"apiKey": "synthetic-replacement"}))
	close(validator.release)

	result := <-results
	require.Nil(t, result.Error)
	require.Equal(t, evaluation.ReasonDefaultValue, result.Reason)
	require.Equal(t, true, result.Value)
	current, err := base.GetByKey(ctx, flag.Key)
	require.NoError(t, err)
	require.Equal(t, renamed.Key, current.AuthProfileKey)
	require.Equal(t, profile.ID, current.AuthProfileID)
}

func TestAuthProfileFeatureUpdateKeepsIdentityAcrossRename(t *testing.T) {
	client, ctx := newIntegrationClient(t)
	profiles := newReferenceAuthProfileService(t, client)
	profile := createReferenceAuthProfile(ctx, t, profiles, "identity")
	flag := createProfileBoundFlag(ctx, t, client, profile.Key)
	features := feature.NewService(NewFeatureRepo(client))
	loaded, err := features.GetByKey(ctx, flag.Key)
	require.NoError(t, err)

	renamed := *profile
	renamed.Key = "renamed_identity"
	require.NoError(t, profiles.Update(ctx, profile.Key, &renamed, nil, false))
	replacement := createReferenceAuthProfile(ctx, t, profiles, profile.Key)

	loaded.Name = "Unrelated edit"
	require.NoError(t, features.Update(ctx, loaded))
	require.Equal(t, profile.ID, loaded.AuthProfileID)
	require.Equal(t, renamed.Key, loaded.AuthProfileKey)
	persisted, err := features.GetByKey(ctx, flag.Key)
	require.NoError(t, err)
	require.Equal(t, profile.ID, persisted.AuthProfileID)

	// An explicit change of key clears the loaded identity before the write.
	persisted.AuthProfileID = ""
	persisted.AuthProfileKey = replacement.Key
	require.NoError(t, features.Update(ctx, persisted))
	persisted, err = features.GetByKey(ctx, flag.Key)
	require.NoError(t, err)
	require.Equal(t, replacement.ID, persisted.AuthProfileID)
}

func TestAuthProfileFeatureCacheUpgradesOldSnapshots(t *testing.T) {
	addr := os.Getenv("REDIS_TEST_ADDR")
	if addr == "" {
		t.Skip("set REDIS_TEST_ADDR to run the Redis integration test")
	}
	client, ctx := newIntegrationClient(t)
	ws := &workspace.Workspace{Key: "auth_feature_cache_" + uuid.NewString(), Name: "Auth feature cache"}
	require.NoError(t, workspace.NewService(NewWorkspaceRepo(client)).Create(ctx, ws))
	ctx = workspace.WithKey(ctx, ws.Key)
	profiles := newReferenceAuthProfileService(t, client)
	profile := createReferenceAuthProfile(ctx, t, profiles, "identity")
	flag := createProfileBoundFlag(ctx, t, client, profile.Key)

	cache, err := redis.NewClient(ctx, addr, "")
	require.NoError(t, err)
	t.Cleanup(func() { require.NoError(t, cache.Close()) })
	require.NoError(t, cache.Ping(ctx))
	cacheKey := redis.FeatureWorkspaceKey(ws.Key, flag.Key)
	t.Cleanup(func() { require.NoError(t, cache.Del(ctx, cacheKey)) })

	base := NewFeatureRepo(client)
	fromDB, err := base.GetByKey(ctx, flag.Key)
	require.NoError(t, err)
	legacy, err := json.Marshal(fromDB)
	require.NoError(t, err)
	require.NotContains(t, string(legacy), "authProfileId")
	require.NoError(t, cache.Set(ctx, cacheKey, legacy, time.Minute))

	repo := redis.NewCachedFeatureRepo(base, cache)
	for range 2 {
		got, err := repo.GetByKey(ctx, flag.Key)
		require.NoError(t, err)
		require.Equal(t, profile.ID, got.AuthProfileID)
		require.Equal(t, profile.Key, got.AuthProfileKey)
	}
	payload, err := cache.Get(ctx, cacheKey)
	require.NoError(t, err)
	require.Contains(t, payload, profile.ID)
	ok, err := base.SnapshotCurrent(ctx, fromDB)
	require.NoError(t, err)
	require.True(t, ok)
}

type profileValidationBarrier struct {
	validator *incomingauth.Validator
	pending   chan string
	release   chan struct{}
}

func (b *profileValidationBarrier) ValidateByID(ctx context.Context, id string, input map[string]any) (*evaluation.AuthValidationResult, error) {
	b.pending <- id
	select {
	case <-ctx.Done():
		return nil, ctx.Err()
	case <-b.release:
		return b.validator.ValidateByID(ctx, id, input)
	}
}

func newReferenceAuthProfileService(t *testing.T, client *Client) *authprofile.Service {
	t.Helper()
	cipher, err := secrets.NewCipher(base64.StdEncoding.EncodeToString(make([]byte, 32)))
	require.NoError(t, err)
	return authprofile.NewService(NewAuthProfileRepo(client), cipher)
}

func createReferenceAuthProfile(ctx context.Context, t *testing.T, svc *authprofile.Service, key string) *authprofile.Profile {
	t.Helper()
	p := &authprofile.Profile{
		Key: key, Name: "Identity", Active: true, Type: authprofile.TypeAPIKey,
		Config: map[string]any{"location": "header", "name": "X-Synthetic-Token"},
	}
	require.NoError(t, svc.Create(ctx, p, map[string]string{"apiKey": "synthetic-original"}))
	return p
}

func createProfileBoundFlag(ctx context.Context, t *testing.T, client *Client, key string) *feature.Feature {
	t.Helper()
	f := &feature.Feature{
		Key: "protected", Name: "Protected", Enabled: true, EvalCacheEnabled: true,
		AuthProfileKey: key, AccessPolicy: feature.AccessPolicyRequired,
		ValueType: feature.ValueTypeBoolean, DefaultValue: true,
	}
	require.NoError(t, feature.NewService(NewFeatureRepo(client)).Create(ctx, f))
	return f
}

func waitForBlockedProfileDelete(ctx context.Context, t *testing.T, client *Client, pid uint32) {
	t.Helper()
	require.EventuallyWithT(t, func(collect *assert.CollectT) {
		var blocked bool
		err := client.pool.QueryRow(ctx, `
			SELECT EXISTS (
				SELECT 1 FROM pg_stat_activity a
				WHERE a.datname = current_database()
				  AND $1 = ANY (pg_blocking_pids(a.pid))
				  AND a.query LIKE '%DELETE FROM auth_profiles%'
			)
		`, pid).Scan(&blocked)
		require.NoError(collect, err)
		require.True(collect, blocked)
	}, 5*time.Second, 10*time.Millisecond)
}

func requireProfileUseConflict(t *testing.T, err error) {
	t.Helper()
	requireAPIError(t, err, 409, "error.authProfileInUse")
}

func requireAPIError(t *testing.T, err error, status int, code string) {
	t.Helper()
	var apiErr *apierror.APIError
	require.ErrorAs(t, err, &apiErr)
	require.Equal(t, status, apiErr.HTTPStatus)
	require.Equal(t, code, apiErr.MessageKey)
}
