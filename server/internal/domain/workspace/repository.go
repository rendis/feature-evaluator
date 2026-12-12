package workspace

import (
	"context"
	"time"
)

// Repository defines the persistence interface for workspaces.
type Repository interface {
	Create(ctx context.Context, w *Workspace) error
	GetByKey(ctx context.Context, key string) (*Workspace, error)
	Update(ctx context.Context, w *Workspace, expectedUpdatedAt *time.Time) error
	Archive(ctx context.Context, key, archivedBy string) error
	Restore(ctx context.Context, key string) error
	List(ctx context.Context, includeArchived bool) ([]Workspace, error)
	ListAccessible(ctx context.Context, email string, includeArchived bool, key string) ([]Workspace, error)
	IsEmpty(ctx context.Context, lock bool) (bool, error)
	CountActive(ctx context.Context) (int64, error)
}
