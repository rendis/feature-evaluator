package schedule

import "context"

// Repository defines persistence for scheduled changes.
type Repository interface {
	WithinTx(ctx context.Context, fn func(context.Context) error) error
	Create(ctx context.Context, sc *ScheduledChange) error
	GetByID(ctx context.Context, id string) (*ScheduledChange, error)
	Delete(ctx context.Context, id string) error
	ListByFeature(ctx context.Context, featureKey string) ([]ScheduledChange, error)

	// ClaimNextPending atomically claims one due change. Skipped IDs still
	// block later changes on their feature. Returns nil, nil if none available.
	ClaimNextPending(ctx context.Context, skippedIDs ...string) (*ScheduledChange, error)

	// SetCompleted marks a change as completed.
	SetCompleted(ctx context.Context, id string) error

	// SetFailed marks a change as failed with an error message.
	SetFailed(ctx context.Context, id string, errMsg string) error
}
