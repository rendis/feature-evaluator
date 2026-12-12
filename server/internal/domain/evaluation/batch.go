package evaluation

import (
	"context"
	"fmt"
	"sync"
	"sync/atomic"
	"time"

	"github.com/rendis/feature-evaluator/internal/domain/feature"
	"github.com/rendis/feature-evaluator/internal/domain/observability"
	"github.com/rendis/feature-evaluator/internal/domain/pack"
)

const maxBulkConcurrency = 10
const maxAllConcurrency = 20

// A snapshot is read-only. Context, rule execution and traces stay per item.
type batchFeature struct {
	once     sync.Once
	snapshot *feature.Feature
	err      error
}

func repeatedFeatures(items []Request) map[string]*batchFeature {
	if len(items) < 2 {
		return nil
	}
	// Only repeated keys retain a snapshot until the batch completes.
	lookups := make(map[string]*batchFeature)
	for _, item := range items {
		if lookup, seen := lookups[item.FeatureKey]; !seen {
			lookups[item.FeatureKey] = nil
		} else if lookup == nil {
			lookups[item.FeatureKey] = &batchFeature{}
		}
	}
	return lookups
}

func (b *batchFeature) get(ctx context.Context, repo feature.Repository, key string) (*feature.Feature, error) {
	if b == nil {
		return repo.GetByKey(ctx, key)
	}
	start := time.Now()
	shared := true
	b.once.Do(func() {
		shared = false
		b.snapshot, b.err = repo.GetByKey(ctx, key)
	})
	if shared {
		// The repository records the real lookup on the first worker's trace.
		if trace, ok := observability.TraceRecorderFromContext(ctx); ok {
			trace.RecordComponent(observability.ComponentTrace{
				Name: "batch_feature_lookup", CacheBackend: observability.CacheBackendNone,
				CacheStatus: observability.CacheStatusNotApplicable, DurationMs: time.Since(start).Milliseconds(), Outcome: "shared",
			})
		}
	}
	return b.snapshot, b.err
}

// Copy only the selected JSON, never the complete ruleset. Callers may edit one
// result without changing another result backed by the same snapshot.
func cloneBatchValue(value any) any {
	switch v := value.(type) {
	case map[string]any:
		return cloneBatchObject(v)
	case []any:
		out := make([]any, len(v))
		for i, item := range v {
			out[i] = cloneBatchValue(item)
		}
		return out
	default:
		return value
	}
}

func cloneBatchObject(source map[string]any) map[string]any {
	if source == nil {
		return nil
	}
	out := make(map[string]any, len(source))
	for key, item := range source {
		out[key] = cloneBatchValue(item)
	}
	return out
}

// Credentials and raw request input are shared within one HTTP batch. Different
// profiles must still be validated independently, including when validation fails.
type batchAuth struct {
	mu       sync.Mutex
	profiles map[string]func() (*AuthValidationResult, error)
}

func (b *batchAuth) validate(ctx context.Context, validator AuthValidator, id string, input map[string]any) (*AuthValidationResult, error) {
	if b == nil {
		return validator.ValidateByID(ctx, id, input)
	}
	b.mu.Lock()
	if b.profiles == nil {
		b.profiles = make(map[string]func() (*AuthValidationResult, error))
	}
	lookup, ok := b.profiles[id]
	if !ok {
		lookup = sync.OnceValues(func() (*AuthValidationResult, error) { return validator.ValidateByID(ctx, id, input) })
		b.profiles[id] = lookup
	}
	b.mu.Unlock()
	return lookup()
}

// Reuse a bounded set of workers. Each index is written once and stays in
// request order, even when a slow external check finishes last.
func runBatch(count, limit int, evaluate func(int) Result) []Result {
	results := make([]Result, count)
	if count == 1 {
		results[0] = evaluate(0)
		return results
	}
	var next atomic.Int64
	var workers sync.WaitGroup
	for range min(count, limit) {
		workers.Go(func() {
			for {
				i := int(next.Add(1) - 1)
				if i >= count {
					return
				}
				results[i] = evaluate(i)
			}
		})
	}
	workers.Wait()
	return results
}

// BulkEvaluate evaluates only the requested features, including repeated keys.
func (s *Service) BulkEvaluate(ctx context.Context, req BulkRequest, evalCtx EvalContext) BulkResult {
	snapshots := repeatedFeatures(req.Features)
	lookups := s.bulkPackLookups(ctx, req.Features)
	evalCtx.experimentLookup = s.bulkExperimentLookup(ctx, req.Features)
	evalCtx.authLookup = &batchAuth{}
	results := runBatch(len(req.Features), maxBulkConcurrency, func(i int) Result {
		r := req.Features[i]
		itemCtx := evalCtx
		itemCtx.featureLookup = snapshots[r.FeatureKey]
		itemCtx.Context = r.Context
		itemCtx.Environment = r.Environment
		if lookups != nil {
			itemCtx.packLookup = lookups[PackTarget(r.Context)]
		}
		result := s.Evaluate(ctx, r, itemCtx)
		if itemCtx.featureLookup != nil && !evalCtx.ReadOnlyResults {
			result.Value = cloneBatchValue(result.Value)
			result.Metadata = cloneBatchObject(result.Metadata)
			if result.TrialEndsAt != nil {
				end := *result.TrialEndsAt
				result.TrialEndsAt = &end
			}
		}
		return result
	})
	return BulkResult{Results: results}
}

func (s *Service) prepareBatch(ctx context.Context, features []feature.Feature, evalCtx *EvalContext) error {
	if len(features) == 0 || (s.packSvc == nil && s.experimentSvc == nil) {
		return nil
	}
	keys := make([]string, len(features))
	for i := range features {
		keys[i] = features[i].Key
	}
	evalCtx.experimentLookup = s.experimentsForKeys(ctx, keys)
	if s.packSvc != nil {
		matches, err := s.packSvc.Resolve(ctx, keys, PackTarget(evalCtx.Context))
		if err != nil {
			return fmt.Errorf("resolving packs: %w", err)
		}
		evalCtx.packLookup = func() (pack.Matches, error) { return matches, nil }
	}
	return nil
}

// EvaluateAll returns active features for the native /eval/active endpoint.
func (s *Service) EvaluateAll(ctx context.Context, req AllRequest, evalCtx EvalContext) (AllResult, error) {
	now := time.Now().UTC()
	results, err := s.evaluateEnabled(ctx, req.Tags, evalCtx)
	if err != nil {
		return AllResult{}, err
	}
	active := results[:0]
	for _, r := range results {
		if isActiveResult(r) {
			active = append(active, r)
		}
	}
	return AllResult{Features: active, TotalEvaluated: len(results), TotalActive: len(active), Environment: evalCtx.Environment, EvaluatedAt: now}, nil
}

// EvaluateFlags preserves inline evaluation errors for OFREP. Unavailable or
// unauthorized profiles must not disclose restricted feature keys.
func (s *Service) EvaluateFlags(ctx context.Context, evalCtx EvalContext) ([]Result, error) {
	results, err := s.evaluateEnabled(ctx, nil, evalCtx)
	if err != nil {
		return nil, err
	}
	flags := results[:0]
	for _, r := range results {
		if isActiveResult(r) || (r.Reason == ReasonError && r.Error != nil && r.Error.Code != "AUTH_VALIDATION_FAILED") {
			flags = append(flags, r)
		}
	}
	return flags, nil
}

func (s *Service) evaluateEnabled(ctx context.Context, tags []string, evalCtx EvalContext) ([]Result, error) {
	features, err := s.featureRepo.ListEnabled(ctx)
	if err != nil {
		return nil, fmt.Errorf("listing enabled features: %w", err)
	}
	if len(tags) > 0 {
		filtered := features[:0]
		for _, f := range features {
			if hasAllTags(f.Tags, tags) {
				filtered = append(filtered, f)
			}
		}
		features = filtered
	}
	evalCtx.authLookup = &batchAuth{}
	if err := s.prepareBatch(ctx, features, &evalCtx); err != nil {
		return nil, err
	}
	return runBatch(len(features), maxAllConcurrency, func(i int) Result {
		return s.evaluateFeature(ctx, features[i].Key, &features[i], evalCtx)
	}), nil
}

func isActiveResult(r Result) bool {
	return r.Reason == ReasonMatchedRule || r.Reason == ReasonDefaultValue || r.Reason == ReasonExperiment || r.Reason == ReasonTrialActive
}
