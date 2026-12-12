package evaluation

import (
	"context"
	"sync"
	"time"

	"github.com/rendis/feature-evaluator/internal/domain/feature"
	"github.com/rendis/feature-evaluator/internal/domain/pack"
)

// PackTarget extracts activation scopes from the same context used by the rules.
func PackTarget(input map[string]any) pack.Target {
	return pack.Target{
		TenantID:  extractNamespaceID(input, "tenant"),
		CampusID:  extractNamespaceID(input, "campus"),
		ProgramID: extractNamespaceID(input, "program"),
	}
}

type packLookup func() (pack.Matches, error)

// Share one lookup per distinct target in this request only. A later request must
// see revocations and expirations even if its feature snapshot is still cached.
func (s *Service) bulkPackLookups(ctx context.Context, requests []Request) map[pack.Target]packLookup {
	if s.packSvc == nil {
		return nil
	}
	groups := make(map[pack.Target][]string)
	for _, r := range requests {
		target := PackTarget(r.Context)
		groups[target] = append(groups[target], r.FeatureKey)
	}
	lookups := make(map[pack.Target]packLookup, len(groups))
	for target, keys := range groups {
		lookups[target] = sync.OnceValues(func() (pack.Matches, error) { return s.packSvc.Resolve(ctx, keys, target) })
	}
	return lookups
}

func (s *Service) featurePacks(ctx context.Context, f *feature.Feature, evalCtx EvalContext) ([]pack.Match, time.Time, error) {
	if s.packSvc == nil {
		return nil, time.Now().UTC(), nil
	}
	var matches pack.Matches
	var err error
	if evalCtx.packLookup != nil {
		matches, err = evalCtx.packLookup()
	} else {
		matches, err = s.packSvc.Resolve(ctx, []string{f.Key}, PackTarget(evalCtx.Context))
	}
	// Both live and preloaded results use the clock after auth and the lookup.
	now := time.Now().UTC()
	if err != nil {
		return nil, now, err
	}
	packs, err := matches.ForFeature(f.Key, f.ID, f.UpdatedAt, now)
	return packs, now, err
}

func grantingPack(matches []pack.Match) string {
	for _, m := range matches {
		if m.Granted {
			return m.Key
		}
	}
	return ""
}

// SetPackFields exposes server-resolved grants to rules and their simulator.
// A pack never implicitly overrides a typed rule or the feature default.
func SetPackFields(derived map[string]any, matches []pack.Match) {
	var grants map[string]bool
	if len(matches) > 0 {
		grants = make(map[string]bool, len(matches))
		for _, m := range matches {
			grants[m.Key] = m.Granted
		}
	}
	derived["packGranted"] = grantingPack(matches) != ""
	derived["packs"] = grants
}
