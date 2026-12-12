package pack

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/rendis/feature-evaluator/pkg/apierror"
)

type mockPackRepo struct {
	createCalls    int
	packs          map[string]*Pack
	allInheritance map[string][]string
}

func newMockPackRepo() *mockPackRepo {
	return &mockPackRepo{
		packs:          make(map[string]*Pack),
		allInheritance: make(map[string][]string),
	}
}

func (m *mockPackRepo) Create(_ context.Context, p *Pack) error {
	m.createCalls++
	m.packs[p.Key] = p
	return nil
}

func (m *mockPackRepo) GetByKey(_ context.Context, key string) (*Pack, error) {
	if p, ok := m.packs[key]; ok {
		return p, nil
	}
	return nil, errors.New("not found")
}

func (m *mockPackRepo) Update(_ context.Context, _ *Pack, _ *time.Time) error {
	return nil
}

func (m *mockPackRepo) Delete(_ context.Context, _ string) error {
	return nil
}

func (m *mockPackRepo) List(_ context.Context) ([]Pack, error) {
	return nil, nil
}

func (m *mockPackRepo) Toggle(_ context.Context, _ string, _ bool, _ string) error {
	return nil
}

func (m *mockPackRepo) ReferencesByFeature(_ context.Context, _ []string) (map[string]References, error) {
	return nil, nil
}

func (m *mockPackRepo) WithInheritanceLock(ctx context.Context, fn func(context.Context) error) error {
	return fn(ctx)
}

func (m *mockPackRepo) ListAllInheritance(_ context.Context) (map[string][]string, error) {
	for key, p := range m.packs {
		m.allInheritance[key] = p.InheritsFrom
	}
	return m.allInheritance, nil
}

type mockActivationRepo struct{}

func (m *mockActivationRepo) Create(_ context.Context, _ *Activation) error { return nil }
func (m *mockActivationRepo) Delete(_ context.Context, _ string, _ TargetType, _ string, _ *string) (string, error) {
	return "", nil
}
func (m *mockActivationRepo) ListByPack(_ context.Context, _, _ string, _, _ int) (*ActivationListResult, error) {
	return nil, nil
}
func (m *mockActivationRepo) FindByTarget(_ context.Context, _ TargetType, _ string) ([]Activation, error) {
	return nil, nil
}
func (m *mockActivationRepo) Resolve(_ context.Context, _ []string, _ Target) (Matches, error) {
	return nil, nil
}

func TestCreate_NormalizesKey(t *testing.T) {
	t.Parallel()

	repo := newMockPackRepo()
	svc := NewService(repo, &mockActivationRepo{})

	p := &Pack{Key: "My-Pack.2026", Name: "My Pack"}
	if err := svc.Create(context.Background(), p); err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if repo.createCalls != 1 {
		t.Fatalf("repo.Create called %d times, want 1", repo.createCalls)
	}
	if p.Key != "my_pack_2026" {
		t.Fatalf("Pack key = %q, want %q", p.Key, "my_pack_2026")
	}
}

func TestCreate_InvalidKey(t *testing.T) {
	t.Parallel()

	repo := newMockPackRepo()
	svc := NewService(repo, &mockActivationRepo{})

	err := svc.Create(context.Background(), &Pack{Key: "!", Name: "My Pack"})
	if err == nil {
		t.Fatal("expected invalid key error")
	}

	var apiErr *apierror.APIError
	if !errors.As(err, &apiErr) {
		t.Fatalf("expected apierror.APIError, got %T", err)
	}
	if apiErr.MessageKey != "error.invalidPackKey" {
		t.Fatalf("MessageKey = %q, want %q", apiErr.MessageKey, "error.invalidPackKey")
	}
}

func TestCreate_WithInheritance_CycleDetected(t *testing.T) {
	t.Parallel()

	repo := newMockPackRepo()
	repo.packs["parent_pack"] = &Pack{Key: "parent_pack", Name: "Parent", Enabled: true, InheritsFrom: []string{"child_pack"}}
	repo.allInheritance = map[string][]string{
		"parent_pack": {"child_pack"},
	}
	svc := NewService(repo, &mockActivationRepo{})

	err := svc.Create(context.Background(), &Pack{Key: "child_pack", Name: "Child", InheritsFrom: []string{"parent_pack"}})
	if err == nil {
		t.Fatal("expected cycle detection error")
	}

	var apiErr *apierror.APIError
	if !errors.As(err, &apiErr) {
		t.Fatalf("expected apierror.APIError, got %T", err)
	}
	if apiErr.MessageKey != "error.packInheritanceCycle" {
		t.Fatalf("MessageKey = %q, want %q", apiErr.MessageKey, "error.packInheritanceCycle")
	}
}

func TestCreate_WithInheritance_ParentNotFound(t *testing.T) {
	t.Parallel()

	repo := newMockPackRepo()
	svc := NewService(repo, &mockActivationRepo{})

	err := svc.Create(context.Background(), &Pack{Key: "child_pack", Name: "Child", InheritsFrom: []string{"nonexistent"}})
	if err == nil {
		t.Fatal("expected parent not found error")
	}
}

func TestCreate_WithInheritance_NoCycle(t *testing.T) {
	t.Parallel()

	repo := newMockPackRepo()
	repo.packs["parent_pack"] = &Pack{Key: "parent_pack", Name: "Parent", Enabled: true}
	repo.allInheritance = map[string][]string{}
	svc := NewService(repo, &mockActivationRepo{})

	err := svc.Create(context.Background(), &Pack{Key: "child_pack", Name: "Child", InheritsFrom: []string{"parent_pack"}})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
}

func TestDeduplicate(t *testing.T) {
	t.Parallel()

	tests := []struct {
		name string
		in   []string
		want []string
	}{
		{"empty", []string{}, []string{}},
		{"no duplicates", []string{"a", "b", "c"}, []string{"a", "b", "c"}},
		{"with duplicates", []string{"a", "b", "a", "c", "b"}, []string{"a", "b", "c"}},
		{"all same", []string{"x", "x", "x"}, []string{"x"}},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			got := UniqueTierKeys(tc.in)
			if len(got) != len(tc.want) {
				t.Fatalf("UniqueTierKeys(%v) = %v, want %v", tc.in, got, tc.want)
			}
			for i := range got {
				if got[i] != tc.want[i] {
					t.Fatalf("UniqueTierKeys(%v)[%d] = %q, want %q", tc.in, i, got[i], tc.want[i])
				}
			}
		})
	}
}
