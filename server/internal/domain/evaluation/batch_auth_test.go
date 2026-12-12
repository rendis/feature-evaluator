package evaluation

import (
	"context"
	"errors"
	"sync"
	"testing"
	"testing/synctest"
	"time"

	"github.com/rendis/feature-evaluator/internal/domain/feature"
	"github.com/rendis/feature-evaluator/internal/domain/observability"
	"github.com/rendis/feature-evaluator/internal/domain/pack"
	"github.com/rendis/feature-evaluator/internal/domain/workspace"
	"github.com/rendis/feature-evaluator/internal/engine"
	"github.com/stretchr/testify/require"
)

type profileCatalog struct {
	feature.Repository
	flags []feature.Feature
}

func (r *profileCatalog) GetByKey(_ context.Context, key string) (*feature.Feature, error) {
	for i := range r.flags {
		if r.flags[i].Key == key {
			return &r.flags[i], nil
		}
	}
	return nil, nil
}

func (r *profileCatalog) ListEnabled(context.Context) ([]feature.Feature, error) {
	return r.flags, nil
}

type profileValidator func(context.Context, string, map[string]any) (*AuthValidationResult, error)

func (f profileValidator) ValidateByID(ctx context.Context, key string, input map[string]any) (*AuthValidationResult, error) {
	return f(ctx, key, input)
}

func profileService(t *testing.T, validate profileValidator) (*Service, BulkRequest) {
	t.Helper()
	eng, err := engine.New()
	require.NoError(t, err)
	catalog := &profileCatalog{}
	var request BulkRequest
	for _, key := range []string{"one", "two", "one_again", "two_again"} {
		profile := "one"
		if key == "two" || key == "two_again" {
			profile = "two"
		}
		f := feature.Feature{Key: key, Enabled: true, AccessPolicy: feature.AccessPolicyRequired, AuthProfileKey: profile, AuthProfileID: profile,
			ValueType: feature.ValueTypeBoolean, DefaultValue: false,
			Rules: []feature.Rule{{ID: key, Name: key, Enabled: true, Expression: "authenticated && derived.subject == user.expected", Value: true}}}
		catalog.flags = append(catalog.flags, f)
		request.Features = append(request.Features, Request{FeatureKey: key, Context: map[string]any{"user": map[string]any{"expected": profile}}})
	}
	svc := NewService(catalog, nil, nil, eng)
	svc.SetAuthValidator(validate)
	return svc, request
}

func TestBatchAuthIsScopedToOneRequestAndProfile(t *testing.T) {
	var mu sync.Mutex
	calls := map[string]int{}
	svc, request := profileService(t, func(ctx context.Context, key string, input map[string]any) (*AuthValidationResult, error) {
		mu.Lock()
		calls[workspace.KeyFromContext(ctx)+"/"+key]++
		mu.Unlock()
		return &AuthValidationResult{Attempted: true, Authenticated: input["profile"] == key, Subject: key}, nil
	})
	// Each workspace issues two independent requests with different credentials.
	for _, ws := range []string{"east", "west"} {
		ctx := workspace.WithKey(t.Context(), ws)
		for _, permitted := range []string{"one", "two"} {
			evalCtx := EvalContext{Input: map[string]any{"profile": permitted}}
			items := svc.BulkEvaluate(ctx, request, evalCtx).Results
			require.Len(t, items, 4)
			for i, item := range items {
				require.Equal(t, request.Features[i].FeatureKey, item.FeatureKey)
				if (i%2 == 0) == (permitted == "one") {
					require.Nil(t, item.Error)
					require.Equal(t, true, item.Value)
				} else {
					require.Equal(t, ReasonUnauthorized, item.Reason)
					require.Nil(t, item.Value)
				}
			}
			evalCtx.Context = map[string]any{"user": map[string]any{"expected": permitted}}
			flags, err := svc.EvaluateFlags(ctx, evalCtx)
			require.NoError(t, err)
			require.Len(t, flags, 2)
			require.Equal(t, permitted, flags[0].FeatureKey)
			require.Equal(t, permitted+"_again", flags[1].FeatureKey)
			require.Equal(t, true, flags[1].Value)
		}
	}
	require.Equal(t, map[string]int{"east/one": 4, "east/two": 4, "west/one": 4, "west/two": 4}, calls)
}

func TestBatchAuthFailureAndCancellation(t *testing.T) {
	started := make(chan struct{})
	var once sync.Once
	var mu sync.Mutex
	calls := make(map[string]int)
	svc, request := profileService(t, func(ctx context.Context, key string, _ map[string]any) (*AuthValidationResult, error) {
		mu.Lock()
		calls[key]++
		mu.Unlock()
		if key == "one" {
			return nil, errors.New("profile disabled")
		}
		once.Do(func() { close(started) })
		<-ctx.Done()
		return nil, ctx.Err()
	})
	ctx, cancel := context.WithTimeout(t.Context(), 3*time.Second)
	defer cancel()
	done := make(chan BulkResult, 1)
	go func() { done <- svc.BulkEvaluate(ctx, request, EvalContext{}) }()
	select {
	case <-started:
		cancel()
	case <-ctx.Done():
		t.Fatal("profile did not start")
	}
	select {
	case result := <-done:
		require.Equal(t, map[string]int{"one": 1, "two": 1}, calls)
		require.Len(t, result.Results, 4)
		for _, item := range result.Results {
			require.NotNil(t, item.Error)
			require.Equal(t, "AUTH_VALIDATION_FAILED", item.Error.Code)
			require.Nil(t, item.Value)
		}
	case <-time.After(time.Second):
		t.Fatal("batch did not finish after cancellation")
	}
	flags, err := svc.EvaluateFlags(ctx, EvalContext{})
	if err == nil {
		require.Empty(t, flags, "profile failures must not disclose flag keys")
	}
}

func TestAuthFinishesAfterPreloadedGrantExpires(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		eng, err := engine.New()
		require.NoError(t, err)
		flag := &feature.Feature{
			Key: "chat", ID: "feature", Enabled: true, AuthProfileID: "identifier", AuthProfileKey: "login",
			AccessPolicy: feature.AccessPolicyRequired, ValueType: feature.ValueTypeBoolean, DefaultValue: false,
			Rules: []feature.Rule{{ID: "one", Name: "grant", Enabled: true, Expression: "derived.packGranted == true", Value: true}},
		}
		svc := NewService(nil, nil, nil, eng)
		svc.SetAuthValidator(profileValidator(func(context.Context, string, map[string]any) (*AuthValidationResult, error) {
			time.Sleep(2 * time.Second)
			return &AuthValidationResult{Attempted: true, Authenticated: true, Subject: "user"}, nil
		}))
		svc.SetPackService(pack.NewService(nil, nil))
		deadline := time.Now().Add(time.Second)
		snapshot := pack.Matches{flag.Key: {FeatureID: flag.ID, FeatureUpdatedAt: flag.UpdatedAt, Packs: []pack.Match{{Key: "inicial", Granted: true, GrantUntil: &deadline}}}}
		res := svc.evaluateFeature(t.Context(), flag.Key, flag, EvalContext{
			packLookup: func() (pack.Matches, error) { return snapshot, nil },
		})
		require.Nil(t, res.Error)
		require.Equal(t, false, res.Value)
		require.Empty(t, res.PackGrant)
		require.Equal(t, ReasonDefaultValue, res.Reason)
		require.True(t, res.EvaluatedAt.After(deadline))
	})
}

type authTrace struct {
	observability.NoopTraceRecorder
	step observability.ComponentTrace
}

func (a *authTrace) RecordComponent(step observability.ComponentTrace) { a.step = step }

func TestAuthTraceWithoutCache(t *testing.T) {
	svc, _ := profileService(t, func(context.Context, string, map[string]any) (*AuthValidationResult, error) {
		return &AuthValidationResult{Attempted: true, Authenticated: true}, nil
	})
	trace := &authTrace{}
	_, err := svc.resolveAuthState(t.Context(), &feature.Feature{AuthProfileID: "one"}, EvalContext{}, trace)
	require.NoError(t, err)
	require.Equal(t, "auth_validation", trace.step.Name)
	require.Equal(t, observability.CacheStatusDisabled, trace.step.CacheStatus)
	require.False(t, trace.step.CacheEnabled)
	require.Equal(t, observability.CacheBackendNone, trace.step.CacheBackend)
}

func TestPackInputsForSegmentAndExternalBindings(t *testing.T) {
	input := PreparedExpressionInput{Derived: map[string]any{}, RequestBody: map[string]any{"org": map[string]any{"id": nil}}}
	SetPackFields(input.Derived, []pack.Match{{Key: "ampliado", Granted: true}, {Key: "inicial"}})
	for path, want := range map[string]any{"derived.packs.ampliado": true, "derived.packs.inicial": false, "requestBody.org.id": nil} {
		got, ok := resolveLookupPath(&input, path)
		require.True(t, ok, path)
		require.Equal(t, want, got, path)
	}
	for _, path := range []string{"derived.packs.unknown", "derived.packs.ampliado.other", "requestBody.org.missing", "headers."} {
		_, ok := resolveLookupPath(&input, path)
		require.False(t, ok, path)
	}
}
