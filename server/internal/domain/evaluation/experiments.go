package evaluation

import (
	"context"
	"log/slog"
	"sync"
	"time"

	"github.com/rendis/feature-evaluator/internal/domain/experiment"
	"github.com/rendis/feature-evaluator/internal/domain/observability"
)

type experimentLookup func() (map[string]*experiment.AssignmentConfig, error)

func (s *Service) bulkExperimentLookup(ctx context.Context, requests []Request) experimentLookup {
	if s.experimentSvc == nil {
		return nil
	}
	keys := make([]string, len(requests))
	for i := range requests {
		keys[i] = requests[i].FeatureKey
	}
	return s.experimentsForKeys(ctx, keys)
}

// Only query when a flag actually needs an assignment. Share the result for
// this request, never across workspaces or lifecycle transitions.
func (s *Service) experimentsForKeys(ctx context.Context, keys []string) experimentLookup {
	if s.experimentSvc == nil {
		return nil
	}
	return sync.OnceValues(func() (map[string]*experiment.AssignmentConfig, error) {
		return s.experimentSvc.FindRunningByFeatureKeys(ctx, keys)
	})
}

func (s *Service) runningExperiment(ctx context.Context, key string, evalCtx EvalContext) (*experiment.AssignmentConfig, error) {
	if evalCtx.experimentLookup == nil {
		exp, err := s.experimentSvc.FindRunningByFeatureKey(ctx, key)
		if err != nil || exp == nil {
			return nil, err
		}
		return &experiment.AssignmentConfig{ID: exp.ID, FeatureID: exp.FeatureID, Variants: exp.Variants}, nil
	}

	start := time.Now()
	running, err := evalCtx.experimentLookup()
	if trace, ok := observability.TraceRecorderFromContext(ctx); ok && trace != nil {
		outcome := "resolved"
		if err != nil {
			outcome = "error"
		}
		trace.RecordComponent(observability.ComponentTrace{
			Name: "experiment_lookup:" + key, CacheBackend: observability.CacheBackendNone,
			CacheStatus: observability.CacheStatusComputed, DurationMs: time.Since(start).Milliseconds(), Outcome: outcome,
		})
	}
	return running[key], err
}

// Persist before returning the assignment so immediate conversions can find it.
// A slow or failed write still leaves the user with the assigned variant.
func (s *Service) recordExposure(ctx context.Context, exposure *experiment.Exposure) {
	writeCtx, cancel := context.WithTimeout(ctx, 250*time.Millisecond)
	defer cancel()
	if err := s.experimentSvc.RecordExposure(writeCtx, exposure); err != nil {
		slog.ErrorContext(ctx, "recording experiment exposure", "experimentId", exposure.ExperimentID, "error", err)
	}
}
