package feature

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/rendis/feature-evaluator/pkg/apierror"
)

type mockFeatureRepo struct {
	createCalls int
}

func (m *mockFeatureRepo) Create(_ context.Context, _ *Feature) error {
	m.createCalls++
	return nil
}

func (m *mockFeatureRepo) GetByKey(_ context.Context, _ string) (*Feature, error) {
	return nil, errors.New("not found")
}

func (m *mockFeatureRepo) Update(_ context.Context, _ *Feature) error {
	return nil
}

func (m *mockFeatureRepo) Delete(_ context.Context, _ string) error {
	return nil
}

func (m *mockFeatureRepo) List(_ context.Context, _ ListParams) (*ListResult, error) {
	return nil, nil
}

func (m *mockFeatureRepo) ListEnabled(_ context.Context) ([]Feature, error) {
	return nil, nil
}

func (m *mockFeatureRepo) Toggle(_ context.Context, _ string, _ bool, _ string) error {
	return nil
}

func (m *mockFeatureRepo) AddRule(_ context.Context, _ string, _ *Rule) error {
	return nil
}

func (m *mockFeatureRepo) UpdateRule(_ context.Context, _ string, _ *Rule) error {
	return nil
}

func (m *mockFeatureRepo) DeleteRule(_ context.Context, _, _ string, _ *time.Time) error {
	return nil
}

func (m *mockFeatureRepo) ReorderRules(_ context.Context, _ string, _ []string, _ *time.Time) error {
	return nil
}

func TestCreate_Success(t *testing.T) {
	t.Parallel()

	repo := &mockFeatureRepo{}
	svc := NewService(repo)

	f := &Feature{
		Key:          "my-feature",
		Name:         "My Feature",
		ValueType:    ValueTypeBoolean,
		DefaultValue: false,
		AccessPolicy: AccessPolicyPublic,
	}

	if err := svc.Create(context.Background(), f); err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if repo.createCalls != 1 {
		t.Fatalf("repo.Create called %d times, want 1", repo.createCalls)
	}
	if f.Key != "my_feature" {
		t.Fatalf("Feature key = %q, want %q", f.Key, "my_feature")
	}
}

func TestCreate_InvalidKey(t *testing.T) {
	t.Parallel()

	tests := []struct {
		name string
		key  string
	}{
		{name: "empty", key: ""},
		{name: "punctuation_only", key: "!!!"},
		{name: "single_letter", key: "a"},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()

			repo := &mockFeatureRepo{}
			svc := NewService(repo)

			err := svc.Create(context.Background(), &Feature{
				Key:          tt.key,
				Name:         "My Feature",
				ValueType:    ValueTypeBoolean,
				DefaultValue: false,
				AccessPolicy: AccessPolicyPublic,
			})

			if err == nil {
				t.Fatal("expected invalid key error")
			}

			var apiErr *apierror.APIError
			if !errors.As(err, &apiErr) {
				t.Fatalf("expected apierror.APIError, got %T", err)
			}
			if apiErr.MessageKey != "error.invalidFeatureKey" {
				t.Fatalf("MessageKey = %q, want %q", apiErr.MessageKey, "error.invalidFeatureKey")
			}
		})
	}
}

func TestFeatureWritesCheckAllValues(t *testing.T) {
	t.Parallel()
	svc := NewService(&mockFeatureRepo{})
	for _, tc := range []struct {
		name         string
		valueType    ValueType
		defaultValue any
		trialValue   any
		ruleValue    any
		valid        bool
	}{
		{"boolean zero", ValueTypeBoolean, false, false, true, true},
		{"number zero", ValueTypeNumber, 0.0, 0, 1.5, true},
		{"empty string", ValueTypeString, "", "", "ok", true},
		{"json", ValueTypeJSON, map[string]any{}, nil, []any{"ok"}, true},
		{"mismatched default", ValueTypeBoolean, "false", nil, false, false},
		{"missing default", ValueTypeNumber, nil, nil, 10, false},
		{"mismatched trial", ValueTypeString, "free", true, "pro", false},
		{"mismatched rule", ValueTypeNumber, 1, nil, "10", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			for _, write := range []func(context.Context, *Feature) error{svc.Create, svc.Update} {
				f := &Feature{
					Key: "checkout", AccessPolicy: AccessPolicyPublic, ValueType: tc.valueType,
					DefaultValue: tc.defaultValue, TrialValue: tc.trialValue, Rules: []Rule{{Value: tc.ruleValue}},
				}
				err := write(t.Context(), f)
				if tc.valid && err != nil {
					t.Fatal(err)
				}
				var apiErr *apierror.APIError
				if !tc.valid && (!errors.As(err, &apiErr) || apiErr.MessageKey != "error.invalidValueType") {
					t.Fatalf("expected invalid value type, got %v", err)
				}
			}
		})
	}
}
