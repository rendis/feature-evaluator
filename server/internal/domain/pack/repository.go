package pack

import (
	"context"
	"time"
)

// Repository defines the persistence interface for packs.
type Repository interface {
	Create(ctx context.Context, p *Pack) error
	GetByKey(ctx context.Context, key string) (*Pack, error)
	Update(ctx context.Context, p *Pack, expectedUpdatedAt *time.Time) error
	Delete(ctx context.Context, key string) error
	List(ctx context.Context) ([]Pack, error)
	Toggle(ctx context.Context, key string, enabled bool, updatedBy string) error
	ReferencesByFeature(ctx context.Context, ids []string) (map[string]References, error)
	ListAllInheritance(ctx context.Context) (map[string][]string, error)
	WithInheritanceLock(ctx context.Context, fn func(context.Context) error) error
}

// ActivationRepository defines the persistence interface for pack activations.
type ActivationRepository interface {
	Create(ctx context.Context, a *Activation) error
	Delete(ctx context.Context, packKey string, targetType TargetType, targetID string, expectedID *string) (string, error)
	ListByPack(ctx context.Context, key, search string, page, pageSize int) (*ActivationListResult, error)
	FindByTarget(ctx context.Context, targetType TargetType, targetID string) ([]Activation, error)
	Resolve(ctx context.Context, featureKeys []string, target Target) (Matches, error)
}
