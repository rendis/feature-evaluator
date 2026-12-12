package evaluation

import (
	"context"
	"encoding/base64"
	"fmt"
	"testing"
	"time"

	"github.com/rendis/feature-evaluator/internal/domain/experiment"
	"github.com/rendis/feature-evaluator/internal/domain/feature"
	"github.com/rendis/feature-evaluator/internal/engine"
)

type mockEvaluationFeatureRepo struct {
	feature *feature.Feature
}

func (m *mockEvaluationFeatureRepo) Create(_ context.Context, _ *feature.Feature) error { return nil }
func (m *mockEvaluationFeatureRepo) GetByKey(_ context.Context, _ string) (*feature.Feature, error) {
	return m.feature, nil
}
func (m *mockEvaluationFeatureRepo) Update(_ context.Context, _ *feature.Feature) error { return nil }
func (m *mockEvaluationFeatureRepo) Delete(_ context.Context, _ string) error           { return nil }
func (m *mockEvaluationFeatureRepo) List(_ context.Context, _ feature.ListParams) (*feature.ListResult, error) {
	return nil, nil
}
func (m *mockEvaluationFeatureRepo) ListEnabled(_ context.Context) ([]feature.Feature, error) {
	return []feature.Feature{*m.feature}, nil
}
func (m *mockEvaluationFeatureRepo) Toggle(_ context.Context, _ string, _ bool, _ string) error {
	return nil
}
func (m *mockEvaluationFeatureRepo) AddRule(_ context.Context, _ string, _ *feature.Rule) error {
	return nil
}
func (m *mockEvaluationFeatureRepo) UpdateRule(_ context.Context, _ string, _ *feature.Rule) error {
	return nil
}
func (m *mockEvaluationFeatureRepo) DeleteRule(_ context.Context, _, _ string, _ *time.Time) error {
	return nil
}
func (m *mockEvaluationFeatureRepo) ReorderRules(_ context.Context, _ string, _ []string, _ *time.Time) error {
	return nil
}

func TestEvaluate_MatchesRuleByExpressionOnly(t *testing.T) {
	t.Parallel()

	eng, err := engine.New()
	if err != nil {
		t.Fatalf("engine.New() error = %v", err)
	}

	repo := &mockEvaluationFeatureRepo{
		feature: &feature.Feature{
			Key:          "feature-a",
			Enabled:      true,
			ValueType:    feature.ValueTypeBoolean,
			DefaultValue: false,
			AccessPolicy: feature.AccessPolicyOptional,
			RolloutSalt:  "salt-123",
			Rules: []feature.Rule{
				{
					ID:         "rule-1",
					Name:       "Rule A",
					Priority:   1,
					Enabled:    true,
					Expression: "true",
					Value:      true,
				},
			},
		},
	}

	svc := NewService(repo, nil, nil, eng)
	result := svc.Evaluate(
		context.Background(),
		Request{FeatureKey: "feature-a"},
		EvalContext{
			Context: map[string]any{
				"tenant":  map[string]any{"id": "cl"},
				"campus":  map[string]any{"id": "north"},
				"program": map[string]any{"id": "stem"},
			},
			Environment: "dev",
		},
	)

	if result.Reason != ReasonMatchedRule {
		t.Fatalf("reason = %q, want %q", result.Reason, ReasonMatchedRule)
	}
	if result.MatchedRule == nil || result.MatchedRule.ID != "rule-1" {
		t.Fatalf("matched rule = %+v, want rule-1", result.MatchedRule)
	}
	if got, ok := result.Value.(bool); !ok || !got {
		t.Fatalf("value = %#v, want true", result.Value)
	}
}

func BenchmarkEvaluateRules(b *testing.B) {
	for _, count := range []int{0, 1, 20} {
		b.Run(fmt.Sprintf("rules=%d", count), func(b *testing.B) {
			eng, err := engine.New()
			if err != nil {
				b.Fatal(err)
			}
			f := &feature.Feature{
				Key: "checkout", Enabled: true, AccessPolicy: feature.AccessPolicyPublic,
				ValueType: feature.ValueTypeBoolean, DefaultValue: false,
			}
			for i := range count {
				f.Rules = append(f.Rules, feature.Rule{
					ID: fmt.Sprint(i), Priority: i, Enabled: true, Value: true,
					Expression: fmt.Sprintf("user.plan == \"plan-%d\"", i),
				})
			}
			svc := NewService(&mockEvaluationFeatureRepo{feature: f}, nil, nil, eng)
			req := Request{FeatureKey: f.Key}
			evalCtx := EvalContext{
				Context: map[string]any{"user": map[string]any{"id": "abc", "plan": "free"}},
				Input:   map[string]any{"auth": map[string]any{"bearerToken": "", "apiKey": ""}},
			}
			b.ReportAllocs()
			for b.Loop() {
				if got := svc.Evaluate(b.Context(), req, evalCtx); got.Reason != ReasonDefaultValue {
					b.Fatal(got)
				}
			}
		})
	}
}

type recordingResolver struct {
	calls []string
}

func (r *recordingResolver) Resolve(_ context.Context, bindings []feature.ExternalAPIBinding, _ map[string]any) map[string]bool {
	results := make(map[string]bool, len(bindings))
	for _, b := range bindings {
		r.calls = append(r.calls, b.ExternalAPIKey)
		results[b.ExternalAPIKey] = true
	}
	return results
}

func TestEvaluationParityAndRuleIsolation(t *testing.T) {
	t.Parallel()
	f := &feature.Feature{
		Key: "flag", Enabled: true, ValueType: feature.ValueTypeBoolean,
		DefaultValue: false, AccessPolicy: feature.AccessPolicyPublic,
		Rules: []feature.Rule{
			{ID: "last", Enabled: true, Priority: 5, Expression: "true", Value: false},
			{ID: "off", Priority: 0, Expression: `inSegment("off")`,
				ExternalAPIBindings: []feature.ExternalAPIBinding{{ExternalAPIKey: "off"}}},
			{ID: "first", Enabled: true, Priority: 1, Expression: "false"},
			{ID: "bound", Enabled: true, Priority: 2, Expression: `!externalApi("check")`,
				ExternalAPIBindings: []feature.ExternalAPIBinding{{ExternalAPIKey: "check"}}},
			// A missing binding must fail the rule even when its call is negated.
			{ID: "missing", Enabled: true, Priority: 3, Expression: `!externalApi("check") && !authenticated && derived.bearerTokenPresent`, Value: false},
			{ID: "unbound", Enabled: true, Priority: 4, Expression: `!authenticated && derived.bearerTokenPresent`, Value: true},
		},
	}
	svc := newTestService(t, f)
	resolver := &recordingResolver{}
	svc.SetExternalAPIResolver(resolver)
	evalCtx := EvalContext{
		Context:     map[string]any{"user": map[string]any{"id": "alice"}},
		Input:       map[string]any{"auth": map[string]any{"bearerToken": "unvalidated"}},
		Environment: "prod",
	}
	req := Request{FeatureKey: f.Key, Context: evalCtx.Context, Environment: evalCtx.Environment}
	one := svc.Evaluate(t.Context(), req, evalCtx)
	bulk := svc.BulkEvaluate(t.Context(), BulkRequest{Features: []Request{req}}, evalCtx)
	all, err := svc.EvaluateAll(t.Context(), AllRequest{}, evalCtx)
	if err != nil || len(all.Features) != 1 || len(bulk.Results) != 1 {
		t.Fatalf("unexpected results: all=%+v bulk=%+v err=%v", all, bulk, err)
	}
	for _, result := range []Result{one, bulk.Results[0], all.Features[0]} {
		if result.Reason != ReasonMatchedRule || result.MatchedRule.ID != "unbound" || result.Value != true || len(result.Segments) != 0 {
			t.Fatalf("unexpected result: %+v", result)
		}
	}
	if fmt.Sprint(resolver.calls) != "[check check check]" || f.Rules[0].ID != "last" {
		t.Fatalf("calls = %v, first stored rule = %s", resolver.calls, f.Rules[0].ID)
	}
}

func TestDerivedIdentityRequiresValidatedClaims(t *testing.T) {
	t.Parallel()
	payload := base64.RawURLEncoding.EncodeToString([]byte(`{"sub":"unverified","email":"unverified","name":"unverified"}`))
	input := map[string]any{"auth": map[string]any{"bearerToken": "a." + payload + ".b"}}
	ctx := map[string]any{"user": map[string]any{"id": "fallback", "email": "fallback@example.org"}}
	for _, auth := range []AuthValidationResult{{}, {Authenticated: true}} {
		got := deriveExpressionFields(input, auth, ctx)
		if got["subject"] != nil || got["name"] != nil || got["userId"] != "fallback" || got["email"] != "fallback@example.org" {
			t.Fatalf("unverified identity: %v", got)
		}
	}
	auth := AuthValidationResult{Authenticated: true, Subject: "alice", Email: "alice@example.org", Name: "Alice"}
	got := deriveExpressionFields(input, auth, ctx)
	if got["subject"] != "alice" || got["userId"] != "alice" || got["email"] != auth.Email || got["name"] != auth.Name {
		t.Fatalf("verified identity: %v", got)
	}
	empty := deriveExpressionFields(nil, AuthValidationResult{}, nil)
	if empty["userId"] != nil || empty["email"] != nil || empty["bearerTokenPresent"] != false || empty["apiKeyPresent"] != false {
		t.Fatalf("missing inputs: %v", empty)
	}
}

type incompatibleExperimentRepo struct{ experiment.Repository }

func (incompatibleExperimentRepo) FindRunningByFeatureKey(context.Context, string) (*experiment.Experiment, error) {
	return &experiment.Experiment{ID: "legacy", Variants: []experiment.Variant{{Key: "bad", Weight: 100, Value: "false"}}}, nil
}

func TestIncompatibleExperimentFallsBackToRules(t *testing.T) {
	t.Parallel()
	f := &feature.Feature{
		Key: "flag", Enabled: true, ValueType: feature.ValueTypeBoolean,
		DefaultValue: false, AccessPolicy: feature.AccessPolicyPublic,
		Rules: []feature.Rule{{ID: "fallback", Enabled: true, Expression: "true", Value: true}},
	}
	svc := newTestService(t, f)
	svc.SetExperimentService(experiment.NewService(incompatibleExperimentRepo{}, nil, nil, nil, nil))
	result := svc.Evaluate(t.Context(), Request{FeatureKey: f.Key}, EvalContext{Context: map[string]any{"user": map[string]any{"id": "alice"}}})
	if result.Reason != ReasonMatchedRule || result.Value != true || result.Experiment != nil {
		t.Fatalf("expected fallback rule, got %+v", result)
	}
}

func TestMergeMetadataDoesNotPublishRuleConfiguration(t *testing.T) {
	t.Parallel()
	rule := map[string]any{"conditionsBuilder": map[string]any{"private": "operand"}, "label": "targeted"}
	got := mergeMetadata(map[string]any{"label": "default", "extra": true}, rule)
	if len(got) != 2 || got["label"] != "targeted" || got["extra"] != true || len(rule) != 2 {
		t.Fatalf("unexpected client metadata: %#v", got)
	}
}

func TestMissingExternalResultsNeverGrantThroughNegation(t *testing.T) {
	t.Parallel()
	for _, bound := range []bool{false, true} {
		rule := feature.Rule{ID: "condition", Enabled: true, Expression: `!externalApi("eligibility")`, Value: true}
		if bound {
			rule.ExternalAPIBindings = []feature.ExternalAPIBinding{{ExternalAPIKey: "eligibility"}}
		}
		f := &feature.Feature{Key: "flag", Enabled: true, ValueType: feature.ValueTypeBoolean, DefaultValue: false, AccessPolicy: feature.AccessPolicyPublic, Rules: []feature.Rule{rule}}
		svc := newTestService(t, f)
		svc.SetExternalAPIResolver(emptyExternalResults{})
		result := svc.Evaluate(t.Context(), Request{FeatureKey: f.Key}, EvalContext{})
		if result.Reason != ReasonDefaultValue || result.Value != false || result.MatchedRule != nil {
			t.Fatalf("bound=%v result=%+v", bound, result)
		}
	}
}

type emptyExternalResults struct{}

func (emptyExternalResults) Resolve(context.Context, []feature.ExternalAPIBinding, map[string]any) map[string]bool {
	return nil
}
