package securitypolicy

import (
	"context"
	"testing"
	"time"
)

func TestServiceLoadUsesInheritedValuesWhenRepositoryIsEmpty(t *testing.T) {
	t.Parallel()

	svc := NewService(&repositoryStub{}, ManagedPolicy{
		CORSOrigins: []string{"https://console.example.com"},
	})

	if err := svc.Load(context.Background()); err != nil {
		t.Fatalf("Load() error = %v, want nil", err)
	}

	snapshot := svc.Snapshot()
	if got := snapshot.CORSOrigins.Inherited; len(got) != 1 || got[0] != "https://console.example.com" {
		t.Fatalf("CORSOrigins.Inherited = %#v, want inherited origin", got)
	}
	if got := snapshot.CORSOrigins.Effective; len(got) != 1 || got[0] != "https://console.example.com" {
		t.Fatalf("CORSOrigins.Effective = %#v, want inherited-only origin", got)
	}
}

func TestServiceUpdateNormalizesAndUnionsManagedValues(t *testing.T) {
	t.Parallel()

	repo := &repositoryStub{}
	svc := NewService(repo, ManagedPolicy{
		CORSOrigins: []string{"https://console.example.com"},
	})

	snapshot, err := svc.Update(context.Background(), ManagedPolicy{
		CORSOrigins: []string{" https://admin.example.com ", "https://console.example.com"},
		UpdatedBy:   "owner@example.com",
	}, nil)
	if err != nil {
		t.Fatalf("Update() error = %v, want nil", err)
	}

	if repo.lastUpsert == nil {
		t.Fatal("repo.Upsert() was not called")
	}
	if got := repo.lastUpsert.CORSOrigins; len(got) != 2 || got[0] != "https://admin.example.com" || got[1] != "https://console.example.com" {
		t.Fatalf("stored CORSOrigins = %#v, want normalized managed list", got)
	}
	if got := snapshot.CORSOrigins.Effective; len(got) != 2 || got[0] != "https://console.example.com" || got[1] != "https://admin.example.com" {
		t.Fatalf("effective CORSOrigins = %#v, want inherited first then managed unique values", got)
	}
	if snapshot.UpdatedBy != "owner@example.com" {
		t.Fatalf("UpdatedBy = %q, want %q", snapshot.UpdatedBy, "owner@example.com")
	}
	if snapshot.UpdatedAt.IsZero() {
		t.Fatal("UpdatedAt = zero, want current timestamp")
	}
}

func TestServiceUpdateRejectsInvalidManagedOrigin(t *testing.T) {
	t.Parallel()

	svc := NewService(&repositoryStub{}, ManagedPolicy{})

	_, err := svc.Update(context.Background(), ManagedPolicy{
		CORSOrigins: []string{"https://console.example.com/path"},
	}, nil)
	if err == nil {
		t.Fatal("Update() error = nil, want non-nil")
	}
}

func TestSecurityPolicyDelayedLoadCannotRestoreRevokedOrigin(t *testing.T) {
	t.Parallel()

	old := &ManagedPolicy{
		UpdatedAt:   time.Unix(1, 0),
		CORSOrigins: []string{"https://revoked.example.org"},
	}
	repo := &repositoryStub{managed: old}
	svc := NewService(repo, ManagedPolicy{})
	if err := svc.Load(t.Context()); err != nil {
		t.Fatal(err)
	}
	saved, err := svc.Update(t.Context(), ManagedPolicy{}, &old.UpdatedAt)
	if err != nil {
		t.Fatal(err)
	}
	// These are the two possible results of a poll started before the write.
	for _, stale := range []*ManagedPolicy{old, nil} {
		repo.managed = stale
		if err := svc.Load(t.Context()); err != nil {
			t.Fatal(err)
		}
		current := svc.Snapshot()
		if !current.UpdatedAt.Equal(saved.UpdatedAt) || len(current.CORSOrigins.Effective) != 0 {
			t.Fatalf("late poll replaced the current policy with %+v", current)
		}
	}
}

type repositoryStub struct {
	managed    *ManagedPolicy
	lastUpsert *ManagedPolicy
}

func (r *repositoryStub) Get(_ context.Context) (*ManagedPolicy, error) {
	if r.managed == nil {
		return nil, nil
	}

	copied := *r.managed
	copied.CORSOrigins = cloneStrings(r.managed.CORSOrigins)
	return &copied, nil
}

func (r *repositoryStub) Upsert(_ context.Context, policy *ManagedPolicy, _ *time.Time) error {
	policy.UpdatedAt = time.Now().UTC().Truncate(time.Microsecond)
	copied := *policy
	copied.CORSOrigins = cloneStrings(policy.CORSOrigins)
	r.lastUpsert = &copied
	r.managed = &copied
	return nil
}
