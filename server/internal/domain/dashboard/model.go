// Package dashboard defines workspace reporting queries.
package dashboard

import (
	"context"

	"github.com/rendis/feature-evaluator/internal/domain/feature"
)

// Stats counts enabled features and memberships in active segment datasets.
type Stats struct {
	TotalFeatures       int64
	ActiveFeatures      int64
	TotalSegments       int64
	TotalSegmentMembers int64
}

// ErrorCount groups evaluation errors by category.
type ErrorCount struct {
	Type  string `json:"type"`
	Count int64  `json:"count"`
}

// Reader provides workspace-scoped dashboard projections.
type Reader interface {
	Stats(ctx context.Context) (Stats, error)
	RecentFeatures(ctx context.Context) ([]feature.Feature, error)
	ErrorsByType(ctx context.Context) ([]ErrorCount, error)
}
