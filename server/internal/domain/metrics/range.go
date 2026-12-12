package evalmetrics

import (
	"context"
	"errors"
	"strconv"

	"github.com/redis/go-redis/v9"
	"github.com/rendis/feature-evaluator/internal/domain/workspace"
)

var errUnavailable = errors.New("metrics unavailable")

// A missing date is normal. A missing key can mask subsequent errors in Exec,
// so check every command when the first error is redis.Nil.
func (c *Collector) readPipeline(ctx context.Context, pipe redis.Pipeliner) error {
	if !c.available(ctx) {
		return errUnavailable
	}
	cmds, err := pipe.Exec(ctx)
	if err != redis.Nil {
		return err
	}
	for _, cmd := range cmds {
		if cmd.Err() != nil && cmd.Err() != redis.Nil {
			return cmd.Err()
		}
	}
	return nil
}

// EvaluationErrors includes unauthorized evaluations, which also carry a result error.
func EvaluationErrors(reasons map[string]int64) int64 {
	return reasons["error"] + reasons["unauthorized"]
}

// EvaluationTrend returns totals and errors in the same order as dates.
func (c *Collector) EvaluationTrend(ctx context.Context, dates []string) ([]DailyEvaluationCount, error) {
	ws := workspace.KeyFromContext(ctx)
	pipe := c.rdb.Pipeline()
	totals := make([]*redis.StringCmd, len(dates))
	reasons := make([]*redis.MapStringStringCmd, len(dates))
	for i, day := range dates {
		totals[i] = pipe.Get(ctx, workspaceMetricKey(ws, day, "eval:daily"))
		reasons[i] = pipe.HGetAll(ctx, workspaceMetricKey(ws, day, "eval:reason"))
	}
	if err := c.readPipeline(ctx, pipe); err != nil {
		return nil, err
	}
	trend := make([]DailyEvaluationCount, len(dates))
	for i, day := range dates {
		counts := parseCounters(reasons[i].Val())
		trend[i] = DailyEvaluationCount{
			Date: day, Total: parseInt64(totals[i].Val()),
			Errors: EvaluationErrors(counts),
		}
	}
	return trend, nil
}

// CacheTotals sums cache operations across all requested dates.
func (c *Collector) CacheTotals(ctx context.Context, dates []string) (hits, misses int64, err error) {
	ws := workspace.KeyFromContext(ctx)
	pipe := c.rdb.Pipeline()
	hit := make([]*redis.StringCmd, len(dates))
	miss := make([]*redis.StringCmd, len(dates))
	for i, d := range dates {
		hit[i] = pipe.Get(ctx, workspaceMetricKey(ws, d, "cache:hit"))
		miss[i] = pipe.Get(ctx, workspaceMetricKey(ws, d, "cache:miss"))
	}
	if err := c.readPipeline(ctx, pipe); err != nil {
		return 0, 0, err
	}
	for i := range dates {
		hits += parseInt64(hit[i].Val())
		misses += parseInt64(miss[i].Val())
	}
	return hits, misses, nil
}

// ExternalStats computes percentiles over the pooled daily samples.
func (c *Collector) ExternalStats(ctx context.Context, dates []string) (p50, p95 float64, opens, closes int64, err error) {
	ws := workspace.KeyFromContext(ctx)
	pipe := c.rdb.Pipeline()
	latency := make([]*redis.StringSliceCmd, len(dates))
	breakers := make([]*redis.MapStringStringCmd, len(dates))
	for i, d := range dates {
		latency[i] = pipe.LRange(ctx, workspaceMetricKey(ws, d, "ext:latency"), -latencyCap, -1)
		breakers[i] = pipe.HGetAll(ctx, workspaceMetricKey(ws, d, "ext:cb"))
	}
	if err := c.readPipeline(ctx, pipe); err != nil {
		return 0, 0, 0, 0, err
	}
	var samples []string
	for i, cmd := range latency {
		samples = append(samples, cmd.Val()...)
		opens += parseInt64(breakers[i].Val()["open"])
		closes += parseInt64(breakers[i].Val()["close"])
	}
	p50, p95, _ = latencySummary(samples)
	return p50, p95, opens, closes, nil
}

// FeatureTotals aggregates all features before limiting to the top N.
func (c *Collector) FeatureTotals(ctx context.Context, dates []string) (map[string]float64, error) {
	return c.ranking(ctx, dates, "eval:feature")
}

// TenantTotals aggregates all tenants before limiting to the top N.
func (c *Collector) TenantTotals(ctx context.Context, dates []string) (map[string]float64, error) {
	return c.ranking(ctx, dates, "eval:tenant")
}

func (c *Collector) ranking(ctx context.Context, dates []string, suffix string) (map[string]float64, error) {
	if !c.available(ctx) {
		return nil, errUnavailable
	}
	ws := workspace.KeyFromContext(ctx)
	totals := make(map[string]float64)
	// Limit live results to one daily bucket at a time.
	for _, d := range dates {
		rows, err := c.rdb.ZRangeWithScores(ctx, workspaceMetricKey(ws, d, suffix), 0, -1).Result()
		if err != nil {
			return nil, err
		}
		for _, row := range rows {
			totals[row.Member.(string)] += row.Score
		}
	}
	return totals, nil
}

// ReasonTotals aggregates evaluation reasons over dates.
func (c *Collector) ReasonTotals(ctx context.Context, dates []string) (map[string]int64, error) {
	return c.breakdown(ctx, dates, "eval:reason")
}

// EnvironmentTotals aggregates environments over dates.
func (c *Collector) EnvironmentTotals(ctx context.Context, dates []string) (map[string]int64, error) {
	return c.breakdown(ctx, dates, "eval:env")
}

func (c *Collector) breakdown(ctx context.Context, dates []string, suffix string) (map[string]int64, error) {
	if !c.available(ctx) {
		return nil, errUnavailable
	}
	ws := workspace.KeyFromContext(ctx)
	totals := make(map[string]int64)
	for _, d := range dates {
		counts, err := c.rdb.HGetAll(ctx, workspaceMetricKey(ws, d, suffix)).Result()
		if err != nil {
			return nil, err
		}
		for k, v := range counts {
			count, err := strconv.ParseInt(v, 10, 64)
			if err != nil {
				return nil, err
			}
			totals[k] += count
		}
	}
	return totals, nil
}
