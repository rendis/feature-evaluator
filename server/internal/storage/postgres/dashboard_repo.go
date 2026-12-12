package postgres

import (
	"context"
	"fmt"

	"github.com/rendis/feature-evaluator/internal/domain/dashboard"
	"github.com/rendis/feature-evaluator/internal/domain/feature"
)

// DashboardRepo reads workspace aggregates without loading feature rules or segment records.
type DashboardRepo struct {
	client *Client
}

// NewDashboardRepo creates a dashboard reader.
func NewDashboardRepo(client *Client) *DashboardRepo {
	return &DashboardRepo{client: client}
}

// Stats reads both aggregates in one snapshot. Each imported dataset contributes
// its active record count, including memberships shared with other segments.
func (r *DashboardRepo) Stats(ctx context.Context) (dashboard.Stats, error) {
	var stats dashboard.Stats
	err := r.client.db(ctx).QueryRow(ctx, `
		SELECT f.total, f.active, s.total, s.members
		FROM (
			SELECT COUNT(*) AS total, COUNT(*) FILTER (WHERE enabled) AS active
			FROM features WHERE workspace_key = $1
		) f CROSS JOIN (
			SELECT COUNT(*) AS total, COALESCE(SUM(record_count), 0)::bigint AS members
			FROM segments WHERE workspace_key = $1
		) s
	`, wsKey(ctx)).Scan(&stats.TotalFeatures, &stats.ActiveFeatures, &stats.TotalSegments, &stats.TotalSegmentMembers)
	if err != nil {
		return dashboard.Stats{}, fmt.Errorf("count dashboard totals: %w", err)
	}
	return stats, nil
}

// RecentFeatures reads only the fields shown in the activity feed.
func (r *DashboardRepo) RecentFeatures(ctx context.Context) ([]feature.Feature, error) {
	rows, err := r.client.db(ctx).Query(ctx, `
		SELECT id, key, name, updated_by, updated_at
		FROM features WHERE workspace_key = $1
		ORDER BY updated_at DESC, id DESC LIMIT 10
	`, wsKey(ctx))
	if err != nil {
		return nil, fmt.Errorf("query recent features: %w", err)
	}
	defer rows.Close()

	items := make([]feature.Feature, 0, 10)
	for rows.Next() {
		var f feature.Feature
		if err := rows.Scan(&f.ID, &f.Key, &f.Name, &f.UpdatedBy, &f.UpdatedAt); err != nil {
			return nil, fmt.Errorf("scan recent feature: %w", err)
		}
		items = append(items, f)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate recent features: %w", err)
	}
	return items, nil
}

// ErrorsByType returns all categories, most frequent first.
func (r *DashboardRepo) ErrorsByType(ctx context.Context) ([]dashboard.ErrorCount, error) {
	rows, err := r.client.db(ctx).Query(ctx, `
		SELECT error_type, COUNT(*) FROM evaluation_errors
		WHERE workspace_key = $1
		GROUP BY error_type ORDER BY COUNT(*) DESC, error_type
	`, wsKey(ctx))
	if err != nil {
		return nil, fmt.Errorf("query dashboard error counts: %w", err)
	}
	defer rows.Close()

	items := make([]dashboard.ErrorCount, 0)
	for rows.Next() {
		var item dashboard.ErrorCount
		if err := rows.Scan(&item.Type, &item.Count); err != nil {
			return nil, fmt.Errorf("scan dashboard error count: %w", err)
		}
		items = append(items, item)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate dashboard error counts: %w", err)
	}
	return items, nil
}
