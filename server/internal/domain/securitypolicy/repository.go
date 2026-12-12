package securitypolicy

import (
	"context"
	"time"
)

// Repository persists the single global managed security policy.
type Repository interface {
	Get(ctx context.Context) (*ManagedPolicy, error)
	// Upsert sets policy.UpdatedAt to the persisted version. A nil expectation
	// allows any version, while a zero timestamp requires an absent row.
	Upsert(ctx context.Context, policy *ManagedPolicy, expectedUpdatedAt *time.Time) error
}
