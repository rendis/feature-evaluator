package evalmetrics

import (
	"context"
	"fmt"
	"hash/fnv"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/redis/go-redis/v9"
	"github.com/rendis/feature-evaluator/internal/domain/audit"
	"github.com/rendis/feature-evaluator/internal/domain/observability"
	"github.com/rendis/feature-evaluator/internal/domain/workspace"
	redisclient "github.com/rendis/feature-evaluator/internal/storage/redis"
)

const (
	observabilityKeyPrefix = "fe:obs:"
	observabilityTTL       = 30 * 24 * time.Hour
	observabilityReadLimit = time.Second
	redisTraceWriteLimit   = 100 * time.Millisecond
	traceWriteLimit        = 250 * time.Millisecond
)

// ObservabilityService records evaluation traces and exposes aggregated summaries.
type ObservabilityService struct {
	rdb       *redis.Client
	available func(context.Context) bool
	traceRepo audit.TraceRepository
	collector *Collector
	queue     traceQueue
}

// NewObservabilityService creates a new observability service.
func NewObservabilityService(rdb *redisclient.Client, traceRepo audit.TraceRepository, collector *Collector) *ObservabilityService {
	svc := &ObservabilityService{traceRepo: traceRepo, collector: collector}
	if rdb != nil {
		svc.rdb = rdb.Underlying()
		svc.available = rdb.CanUse
	}
	return svc
}

// Start implements observability.Observer.
func (s *ObservabilityService) Start(meta observability.EvaluationMeta) observability.TraceRecorder {
	return &observabilityRecorder{
		service: s, tenantID: meta.TenantID,
		trace: observability.EvaluationTrace{
			WorkspaceKey: meta.WorkspaceKey,
			FeatureKey:   meta.FeatureKey,
			RequestID:    meta.RequestID,
			Environment:  meta.Environment,
			CreatedAt:    meta.StartedAt,
		},
	}
}

// Overview returns top-level aggregates for a feature.
func (s *ObservabilityService) Overview(ctx context.Context, featureKey string) (*observability.Overview, error) {
	overview := &observability.Overview{FeatureKey: featureKey}
	ctx, cancel := context.WithTimeout(ctx, observabilityReadLimit)
	defer cancel()
	if s.rdb == nil || !s.available(ctx) {
		return nil, errUnavailable
	}
	wsKey := workspace.KeyFromContext(ctx)
	featureKey = strings.TrimSpace(featureKey)
	featureHash := s.hashKey(wsKey, "feature", featureKey)
	fields, err := s.rdb.HGetAll(ctx, featureHash).Result()
	if err != nil && err != redis.Nil {
		return nil, fmt.Errorf("read feature observability hash: %w", err)
	}
	overview.Count = parseInt64(fields["count"])
	overview.UsedRedisCount = parseInt64(fields["used_redis_count"])
	overview.ErrorCount = parseInt64(fields["error_count"])
	overview.TotalDurationMs = parseInt64(fields["duration_sum_ms"])

	hashes, err := s.readHashes(ctx, featureHash+":component:")
	if err != nil {
		return nil, err
	}
	components := make([]observability.ComponentSummary, 0, len(hashes))
	for name, fields := range hashes {
		components = append(components, componentSummaryFromHash(name, fields))
	}
	sort.Slice(components, func(i, j int) bool { return components[i].Name < components[j].Name })
	overview.Components = components
	return overview, nil
}

// Rules returns aggregates for every rule in a feature.
func (s *ObservabilityService) Rules(ctx context.Context, featureKey string) ([]observability.RuleSummary, error) {
	ctx, cancel := context.WithTimeout(ctx, observabilityReadLimit)
	defer cancel()
	if s.rdb == nil || !s.available(ctx) {
		return nil, errUnavailable
	}

	wsKey := workspace.KeyFromContext(ctx)
	hashes, err := s.readHashes(ctx, s.hashKey(wsKey, "feature", featureKey, "rule")+":")
	if err != nil {
		return nil, err
	}
	summaries := make([]observability.RuleSummary, 0, len(hashes))
	calls := make(map[string][]observability.ExternalCallSummary)
	for suffix, fields := range hashes {
		if ruleID, apiKey, ok := strings.Cut(suffix, ":api:"); ok {
			calls[ruleID] = append(calls[ruleID], externalCallSummaryFromHash(apiKey, fields))
		} else {
			summaries = append(summaries, ruleSummaryFromHash(suffix, fields))
		}
	}
	sort.Slice(summaries, func(i, j int) bool { return summaries[i].RuleID < summaries[j].RuleID })
	for i := range summaries {
		summaries[i].ExternalCalls = calls[summaries[i].RuleID]
		sortExternalCalls(summaries[i].ExternalCalls)
	}
	return summaries, nil
}

// Rule returns aggregates for a single rule.
func (s *ObservabilityService) Rule(ctx context.Context, featureKey, ruleID string) (*observability.RuleSummary, error) {
	ctx, cancel := context.WithTimeout(ctx, observabilityReadLimit)
	defer cancel()
	if s.rdb == nil || !s.available(ctx) {
		return nil, errUnavailable
	}

	wsKey := workspace.KeyFromContext(ctx)
	key := s.hashKey(wsKey, "feature", featureKey, "rule", ruleID)
	fields, err := s.rdb.HGetAll(ctx, key).Result()
	if err != nil && err != redis.Nil {
		return nil, fmt.Errorf("read rule observability hash: %w", err)
	}
	summary := ruleSummaryFromHash(ruleID, fields)
	calls, err := s.readHashes(ctx, key+":api:")
	if err != nil {
		return nil, err
	}
	for apiKey, fields := range calls {
		summary.ExternalCalls = append(summary.ExternalCalls, externalCallSummaryFromHash(apiKey, fields))
	}
	sortExternalCalls(summary.ExternalCalls)
	return &summary, nil
}

// Traces proxies trace listing to the persistence layer.
func (s *ObservabilityService) Traces(ctx context.Context, params audit.TraceListParams) (*audit.TraceListResult, error) {
	if s.traceRepo == nil {
		return &audit.TraceListResult{Data: []audit.EvalTrace{}, Page: params.Page, PageSize: params.PageSize}, nil
	}
	return s.traceRepo.List(ctx, params)
}

func sortExternalCalls(calls []observability.ExternalCallSummary) {
	sort.Slice(calls, func(i, j int) bool { return calls[i].APIKey < calls[j].APIKey })
}

func (s *ObservabilityService) recordTraces(ctx context.Context, batch []observability.EvaluationTrace) {
	ctx, cancel := context.WithTimeout(ctx, traceWriteLimit)
	defer cancel()
	if s.rdb != nil {
		redisCtx, cancelRedis := context.WithTimeout(ctx, redisTraceWriteLimit)
		s.recordTracesInRedis(redisCtx, batch)
		cancelRedis()
	}
	if s.traceRepo == nil {
		return
	}
	for _, trace := range batch {
		if shouldPersistTrace(trace) {
			if err := s.traceRepo.Create(workspace.WithKey(ctx, trace.WorkspaceKey), &trace); err != nil {
				s.queue.postgresFailures.Add(1)
			}
		}
	}
}

func (s *ObservabilityService) recordTracesInRedis(ctx context.Context, batch []observability.EvaluationTrace) {
	available := s.available(ctx)
	pipe := s.rdb.TxPipeline()
	var count uint64
	for _, trace := range batch {
		// A caller-provided unknown flag has no detail page. Do not create a
		// long-lived hash for each miss, but keep its sampled/error trace in PostgreSQL.
		if unknownFeature(trace.ErrorCode) {
			continue
		}
		count++
		if !available {
			continue
		}
		s.recordFeatureTrace(ctx, pipe, trace)
		s.recordComponentTraces(ctx, pipe, trace)
		s.recordRuleTraces(ctx, pipe, trace)
	}
	if !available {
		s.queue.redisFailures.Add(count)
	} else if _, err := pipe.Exec(ctx); err != nil {
		s.queue.redisFailures.Add(count)
	}
}

func (s *ObservabilityService) recordFeatureTrace(ctx context.Context, pipe redis.Pipeliner, trace observability.EvaluationTrace) {
	traceKey := s.hashKey(trace.WorkspaceKey, "feature", trace.FeatureKey)
	pipe.HIncrBy(ctx, traceKey, "count", 1)
	pipe.HIncrBy(ctx, traceKey, "duration_sum_ms", trace.TotalDurationMs)
	if trace.UsedRedis {
		pipe.HIncrBy(ctx, traceKey, "used_redis_count", 1)
	}
	if trace.ErrorCode != "" {
		pipe.HIncrBy(ctx, traceKey, "error_count", 1)
	}
	pipe.Expire(ctx, traceKey, observabilityTTL)
}

func (s *ObservabilityService) recordComponentTraces(ctx context.Context, pipe redis.Pipeliner, trace observability.EvaluationTrace) {
	for _, component := range trace.Components {
		s.recordComponentTrace(ctx, pipe, trace, component)
	}
}

func (s *ObservabilityService) recordComponentTrace(ctx context.Context, pipe redis.Pipeliner, trace observability.EvaluationTrace, component observability.ComponentTrace) {
	key := s.hashKey(trace.WorkspaceKey, "feature", trace.FeatureKey, "component", component.Name)
	pipe.HSet(ctx, key, "cache_backend", string(component.CacheBackend), "cache_enabled", component.CacheEnabled, "ttl_seconds", component.TTLSeconds)
	pipe.HIncrBy(ctx, key, "count", 1)
	pipe.HIncrBy(ctx, key, "duration_sum_ms", component.DurationMs)
	pipe.HIncrBy(ctx, key, string(component.CacheStatus)+"_count", 1)
	pipe.Expire(ctx, key, observabilityTTL)
}

func (s *ObservabilityService) recordRuleTraces(ctx context.Context, pipe redis.Pipeliner, trace observability.EvaluationTrace) {
	for _, rule := range trace.Rules {
		s.recordRuleTrace(ctx, pipe, trace, rule)
	}
}

func (s *ObservabilityService) recordRuleTrace(ctx context.Context, pipe redis.Pipeliner, trace observability.EvaluationTrace, rule observability.RuleTrace) {
	ruleKey := s.hashKey(trace.WorkspaceKey, "feature", trace.FeatureKey, "rule", rule.RuleID)
	pipe.HSet(ctx, ruleKey, "priority", rule.Priority)
	pipe.HIncrBy(ctx, ruleKey, "count", 1)
	pipe.HIncrBy(ctx, ruleKey, "duration_sum_ms", rule.DurationMs)
	pipe.HIncrBy(ctx, ruleKey, "expression_duration_sum_ms", rule.ExpressionDurationMs)
	if rule.CompileCacheHit {
		pipe.HIncrBy(ctx, ruleKey, "compile_cache_hit_count", 1)
	}
	if rule.Matched {
		pipe.HIncrBy(ctx, ruleKey, "matched_count", 1)
	}
	pipe.Expire(ctx, ruleKey, observabilityTTL)
	s.recordRuleExternalCalls(ctx, pipe, trace, rule)
}

func (s *ObservabilityService) recordRuleExternalCalls(ctx context.Context, pipe redis.Pipeliner, trace observability.EvaluationTrace, rule observability.RuleTrace) {
	for _, call := range rule.ExternalCalls {
		callKey := s.hashKey(trace.WorkspaceKey, "feature", trace.FeatureKey, "rule", rule.RuleID, "api", call.APIKey)
		pipe.HIncrBy(ctx, callKey, "count", 1)
		pipe.HIncrBy(ctx, callKey, "duration_sum_ms", call.DurationMs)
		pipe.HIncrBy(ctx, callKey, string(call.CacheStatus)+"_count", 1)
		pipe.Expire(ctx, callKey, observabilityTTL)
	}
}

type observabilityRecorder struct {
	tenantID string
	service  *ObservabilityService
	trace    observability.EvaluationTrace
}

func (r *observabilityRecorder) MarkUsedRedis() {
	r.trace.UsedRedis = true
}

func (r *observabilityRecorder) RecordComponent(component observability.ComponentTrace) {
	r.trace.Components = append(r.trace.Components, component)
	if component.CacheStatus == observability.CacheStatusHit {
		r.trace.UsedRedis = true
	}
}

func (r *observabilityRecorder) StartRule(ruleID string, priority int) observability.RuleRecorder {
	return &observabilityRuleRecorder{parent: r, rule: observability.RuleTrace{RuleID: ruleID, Priority: priority}}
}

func (r *observabilityRecorder) Finalize(resultReason, errorCode string, totalDuration time.Duration) {
	r.trace.ResultReason = resultReason
	r.trace.ErrorCode = errorCode
	r.trace.TotalDurationMs = totalDuration.Milliseconds()
	r.trace.CacheStatus = deriveTraceCacheStatus(r.trace)
	if r.service != nil {
		// Record before the API filters inactive or unauthorized flags from a list.
		if c := r.service.collector; c != nil {
			c.Record(Event{
				WorkspaceKey: r.trace.WorkspaceKey, FeatureKey: r.trace.FeatureKey, Reason: resultReason,
				TenantID: r.tenantID, Environment: r.trace.Environment, ErrorCode: errorCode,
			})
		}
		r.service.enqueue(r.trace)
	}
}

func (r *observabilityRecorder) Trace() observability.EvaluationTrace { return r.trace }

type observabilityRuleRecorder struct {
	parent *observabilityRecorder
	rule   observability.RuleTrace
}

func (r *observabilityRuleRecorder) RecordExpression(duration time.Duration, compileCacheHit bool) {
	r.rule.ExpressionDurationMs = duration.Milliseconds()
	r.rule.CompileCacheHit = compileCacheHit
}

func (r *observabilityRuleRecorder) RecordExternalCall(call observability.ExternalCallTrace) {
	r.rule.ExternalCalls = append(r.rule.ExternalCalls, call)
	if call.CacheStatus == observability.CacheStatusHit {
		r.parent.trace.UsedRedis = true
	}
}

func (r *observabilityRuleRecorder) Finalize(matched bool, duration time.Duration) {
	r.rule.Matched = matched
	r.rule.DurationMs = duration.Milliseconds()
	r.parent.trace.Rules = append(r.parent.trace.Rules, r.rule)
}

func (s *ObservabilityService) hashKey(workspaceKey string, parts ...string) string {
	parts = append([]string{workspaceKey}, parts...)
	return observabilityKeyPrefix + strings.Join(parts, ":")
}

var redisGlobEscaper = strings.NewReplacer(
	`\`, `\\`, "*", `\*`, "?", `\?`, "[", `\[`, "]", `\]`,
)

func (s *ObservabilityService) readHashes(ctx context.Context, prefix string) (map[string]map[string]string, error) {
	iter := s.rdb.Scan(ctx, 0, redisGlobEscaper.Replace(prefix)+"*", 100).Iterator()
	pipe := s.rdb.Pipeline()
	commands := make(map[string]*redis.MapStringStringCmd)
	for iter.Next(ctx) {
		key := iter.Val()
		suffix := strings.TrimPrefix(key, prefix)
		if _, queued := commands[suffix]; !queued {
			commands[suffix] = pipe.HGetAll(ctx, key)
		}
	}
	if err := iter.Err(); err != nil {
		return nil, fmt.Errorf("scan observability keys: %w", err)
	}
	if _, err := pipe.Exec(ctx); err != nil {
		return nil, fmt.Errorf("read observability hashes: %w", err)
	}
	hashes := make(map[string]map[string]string, len(commands))
	for suffix, cmd := range commands {
		if fields := cmd.Val(); len(fields) > 0 {
			hashes[suffix] = fields
		}
	}
	return hashes, nil
}

func componentSummaryFromHash(name string, fields map[string]string) observability.ComponentSummary {
	enabled, _ := strconv.ParseBool(fields["cache_enabled"])
	sum := observability.ComponentSummary{
		Name:               name,
		CacheBackend:       observability.CacheBackend(fields["cache_backend"]),
		CacheEnabled:       enabled,
		TTLSeconds:         int(parseInt64(fields["ttl_seconds"])),
		Count:              parseInt64(fields["count"]),
		TotalDurationMs:    parseInt64(fields["duration_sum_ms"]),
		HitCount:           parseInt64(fields["hit_count"]),
		MissCount:          parseInt64(fields["miss_count"]),
		DisabledCount:      parseInt64(fields["disabled_count"]),
		ComputedCount:      parseInt64(fields["computed_count"]),
		NotApplicableCount: parseInt64(fields["not_applicable_count"]),
	}
	switch {
	case sum.HitCount > 0:
		sum.CacheStatus = observability.CacheStatusHit
	case sum.MissCount > 0:
		sum.CacheStatus = observability.CacheStatusMiss
	case sum.DisabledCount > 0:
		sum.CacheStatus = observability.CacheStatusDisabled
	case sum.ComputedCount > 0:
		sum.CacheStatus = observability.CacheStatusComputed
	default:
		sum.CacheStatus = observability.CacheStatusNotApplicable
	}
	return sum
}

func ruleSummaryFromHash(ruleID string, fields map[string]string) observability.RuleSummary {
	return observability.RuleSummary{
		RuleID:               ruleID,
		Priority:             int(parseInt64(fields["priority"])),
		Count:                parseInt64(fields["count"]),
		MatchedCount:         parseInt64(fields["matched_count"]),
		TotalDurationMs:      parseInt64(fields["duration_sum_ms"]),
		ExpressionDurationMs: parseInt64(fields["expression_duration_sum_ms"]),
		CompileCacheHitCount: parseInt64(fields["compile_cache_hit_count"]),
	}
}

func externalCallSummaryFromHash(apiKey string, fields map[string]string) observability.ExternalCallSummary {
	return observability.ExternalCallSummary{
		APIKey:             apiKey,
		Count:              parseInt64(fields["count"]),
		TotalDurationMs:    parseInt64(fields["duration_sum_ms"]),
		HitCount:           parseInt64(fields["hit_count"]),
		MissCount:          parseInt64(fields["miss_count"]),
		DisabledCount:      parseInt64(fields["disabled_count"]),
		ComputedCount:      parseInt64(fields["computed_count"]),
		NotApplicableCount: parseInt64(fields["not_applicable_count"]),
	}
}

func shouldPersistTrace(trace observability.EvaluationTrace) bool {
	if trace.ErrorCode != "" {
		return true
	}
	if trace.TotalDurationMs >= 500 {
		return true
	}
	return shouldSampleTrace(trace.RequestID, trace.FeatureKey)
}

func shouldSampleTrace(requestID, featureKey string) bool {
	// Bulk evaluations share a request ID. Sample individual flags independently.
	h := fnv.New32a()
	_, _ = h.Write([]byte(requestID))
	_, _ = h.Write([]byte{0})
	_, _ = h.Write([]byte(featureKey))
	return h.Sum32()%10 == 0
}

func deriveTraceCacheStatus(trace observability.EvaluationTrace) observability.CacheStatus {
	seen := map[observability.CacheStatus]bool{}
	for _, component := range trace.Components {
		seen[component.CacheStatus] = true
	}
	for _, rule := range trace.Rules {
		for _, call := range rule.ExternalCalls {
			seen[call.CacheStatus] = true
		}
	}
	switch {
	case seen[observability.CacheStatusHit]:
		return observability.CacheStatusHit
	case seen[observability.CacheStatusMiss]:
		return observability.CacheStatusMiss
	case seen[observability.CacheStatusDisabled]:
		return observability.CacheStatusDisabled
	case seen[observability.CacheStatusComputed]:
		return observability.CacheStatusComputed
	default:
		return observability.CacheStatusNotApplicable
	}
}

func parseInt64(raw string) int64 {
	if raw == "" {
		return 0
	}
	var parsed int64
	_, _ = fmt.Sscan(raw, &parsed)
	return parsed
}
