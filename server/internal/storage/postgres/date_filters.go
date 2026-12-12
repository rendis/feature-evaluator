package postgres

import (
	"context"
	"fmt"
	"strings"
	"time"

	"github.com/rendis/feature-evaluator/pkg/apierror"
)

// Activity lists share the same inclusive time window and workspace boundary.
type activityFilter struct {
	clauses []string
	args    []any
}

// Only pass fixed SQL fragments here. Every request value gets a placeholder.
func (f *activityFilter) add(condition string, value any) {
	f.args = append(f.args, value)
	f.clauses = append(f.clauses, fmt.Sprintf("%s $%d", condition, len(f.args)))
}

func (f *activityFilter) match(column, value string) {
	if value != "" {
		f.add(column+" =", value)
	}
}

func (f *activityFilter) predicate() string {
	return strings.Join(f.clauses, " AND ")
}

func newActivityFilter(ctx context.Context, from, to string) (*activityFilter, error) {
	f := &activityFilter{}
	f.add("workspace_key =", wsKey(ctx))
	var start time.Time
	if from != "" {
		value, err := activityDate(from, false)
		if err != nil {
			return nil, err
		}
		start = value
		f.add("created_at >=", start)
	}
	if to != "" {
		end, err := activityDate(to, true)
		if err != nil {
			return nil, err
		}
		if from != "" && end.Before(start) {
			return nil, apierror.NewBadRequest("from must not be after to", "error.invalidDateRange")
		}
		f.add("created_at <=", end)
	}
	return f, nil
}

func activityDate(raw string, end bool) (time.Time, error) {
	if date, err := time.Parse(time.DateOnly, raw); err == nil {
		// Date-only filters cover the UTC calendar day at PostgreSQL precision.
		if end {
			date = date.AddDate(0, 0, 1).Add(-time.Microsecond)
		}
		return date, nil
	}
	instant, err := time.Parse(time.RFC3339, raw)
	if err != nil {
		return time.Time{}, apierror.NewBadRequest("from and to must be RFC3339 timestamps or YYYY-MM-DD dates", "error.invalidDateRange")
	}
	return instant.UTC(), nil
}
