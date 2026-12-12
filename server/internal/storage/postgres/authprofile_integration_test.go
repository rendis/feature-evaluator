package postgres

import (
	"context"
	"net/http"
	"net/http/httptest"
	"os"
	"sync/atomic"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/rendis/feature-evaluator/internal/domain/authprofile"
	"github.com/rendis/feature-evaluator/internal/domain/workspace"
	"github.com/rendis/feature-evaluator/internal/incomingauth"
	"github.com/rendis/feature-evaluator/internal/storage/redis"
	"github.com/rendis/feature-evaluator/pkg/apierror"
	"github.com/stretchr/testify/require"
)

type synchronizedAuthProfileReads struct {
	*AuthProfileRepo
	loaded  chan struct{}
	release chan struct{}
}

func (r synchronizedAuthProfileReads) GetByKey(ctx context.Context, key string) (*authprofile.Profile, error) {
	profile, err := r.AuthProfileRepo.GetByKey(ctx, key)
	r.loaded <- struct{}{}
	select {
	case <-r.release:
		return profile, err
	case <-ctx.Done():
		return nil, ctx.Err()
	}
}

func TestAuthProfileConcurrentUpdatesCheckVersion(t *testing.T) {
	client, baseCtx := newIntegrationClient(t)
	repo := NewAuthProfileRepo(client)
	svc := authprofile.NewService(repo, nil)
	newProfile := func(name string) *authprofile.Profile {
		return &authprofile.Profile{
			Key: "identity", Name: name, Active: true, Type: authprofile.TypeOIDCStandard,
			Config: map[string]any{"issuer": "https://identity.example.test", "audience": name},
		}
	}
	initial := newProfile("initial")
	require.NoError(t, svc.Create(baseCtx, initial, nil))

	barrier := synchronizedAuthProfileReads{
		AuthProfileRepo: repo, loaded: make(chan struct{}, 2), release: make(chan struct{}),
	}
	editor := authprofile.NewService(barrier, nil)
	ctx, cancel := context.WithTimeout(baseCtx, 5*time.Second)
	defer cancel()
	results := make(chan error, 2)
	for _, name := range []string{"first", "second"} {
		go func() {
			results <- editor.Update(ctx, initial.Key, newProfile(name), nil, false)
		}()
	}
	for range 2 {
		select {
		case <-barrier.loaded:
		case <-ctx.Done():
			t.Fatal(ctx.Err())
		}
	}
	close(barrier.release)

	conflicts := 0
	for range 2 {
		if err := <-results; err != nil {
			var conflict *apierror.APIError
			require.ErrorAs(t, err, &conflict)
			require.Equal(t, apierror.CodeConflict, conflict.Code)
			conflicts++
		}
	}
	require.Equal(t, 1, conflicts)
	got, err := svc.GetByKey(baseCtx, initial.Key)
	require.NoError(t, err)
	require.Equal(t, initial.ID, got.ID)
	require.Equal(t, initial.Version+1, got.Version)
	require.Contains(t, []string{"first", "second"}, got.Name)
	require.Equal(t, got.Name, got.Config["audience"])
}

func TestAuthProfileRecreationHasIndependentValidationCache(t *testing.T) {
	addr := os.Getenv("REDIS_TEST_ADDR")
	if addr == "" {
		t.Skip("set REDIS_TEST_ADDR to run the Redis integration test")
	}
	client, ctx := newIntegrationClient(t)
	ws := &workspace.Workspace{Key: "auth_cache_" + uuid.NewString(), Name: "Auth cache test"}
	require.NoError(t, workspace.NewService(NewWorkspaceRepo(client)).Create(ctx, ws))
	ctx = workspace.WithKey(ctx, ws.Key)
	rdb, err := redis.NewClient(ctx, addr, "")
	require.NoError(t, err)
	t.Cleanup(func() { require.NoError(t, rdb.Close()) })
	require.NoError(t, rdb.Ping(ctx))

	t.Setenv("ALLOW_PRIVATE_URLS", "true")
	var validations atomic.Int64
	endpoint := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		validations.Add(1)
		w.WriteHeader(http.StatusNoContent)
	}))
	t.Cleanup(endpoint.Close)

	repo := NewAuthProfileRepo(client)
	svc := authprofile.NewService(repo, nil)
	validator := incomingauth.NewValidator(rdb, svc)
	initial := createCachedAuthProfile(ctx, t, svc, rdb, endpoint.URL)
	assertWarmAuthProfile(ctx, t, validator, initial.ID)
	require.EqualValues(t, 1, validations.Load())

	require.NoError(t, svc.Delete(ctx, initial.Key))
	recreated := createCachedAuthProfile(ctx, t, svc, rdb, endpoint.URL)
	require.Equal(t, initial.Version, recreated.Version)
	require.NotEqual(t, initial.ID, recreated.ID)
	require.Error(t, repo.Update(ctx, recreated.Key, initial))
	assertWarmAuthProfile(ctx, t, validator, recreated.ID)
	require.EqualValues(t, 2, validations.Load())
}

func createCachedAuthProfile(ctx context.Context, t *testing.T, svc *authprofile.Service, rdb *redis.Client, endpoint string) *authprofile.Profile {
	t.Helper()
	profile := &authprofile.Profile{
		Key: "identity", Name: "Identity", Active: true, Type: authprofile.TypeCustom, CacheEnabled: true,
		Config: map[string]any{
			"url":    endpoint,
			"method": http.MethodPost,
			"headers": []any{map[string]any{
				"source": map[string]any{"type": "request_header", "name": "X-Test"},
				"target": map[string]any{"type": "header", "name": "X-Forwarded-Test"},
			}},
			"successRule": map[string]any{"type": "any_2xx"},
		},
	}
	require.NoError(t, svc.Create(ctx, profile, nil))
	t.Cleanup(func() {
		pattern := redis.AuthProfileValidationKey(profile.WorkspaceKey, "id:"+profile.ID, profile.Version, "*")
		require.NoError(t, rdb.DelPattern(ctx, pattern))
	})
	return profile
}

func assertWarmAuthProfile(ctx context.Context, t *testing.T, validator *incomingauth.Validator, key string) {
	t.Helper()
	input := map[string]any{"headers": map[string]any{"x-test": "fixture"}}
	for _, expectedCacheHit := range []bool{false, true} {
		result, err := validator.ValidateByID(ctx, key, input)
		require.NoError(t, err)
		require.True(t, result.Authenticated)
		require.True(t, result.CacheEnabled)
		require.Equal(t, expectedCacheHit, result.Cached)
	}
}
