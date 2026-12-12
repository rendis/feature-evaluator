package evaluation

import (
	"cmp"
	"context"
	"fmt"
	"hash/fnv"
	"log/slog"
	"slices"
	"time"

	"github.com/rendis/feature-evaluator/internal/domain/audit"
	"github.com/rendis/feature-evaluator/internal/domain/background"
	"github.com/rendis/feature-evaluator/internal/domain/experiment"
	"github.com/rendis/feature-evaluator/internal/domain/feature"
	"github.com/rendis/feature-evaluator/internal/domain/observability"
	"github.com/rendis/feature-evaluator/internal/domain/pack"
	"github.com/rendis/feature-evaluator/internal/domain/segment"
	"github.com/rendis/feature-evaluator/internal/domain/workspace"
	"github.com/rendis/feature-evaluator/internal/engine"
)

// SegmentLookupFunc is called for each segment key resolved during evaluation.
type SegmentLookupFunc func(ctx context.Context, segmentKey string)

// AuthValidator validates incoming eval requests using feature-bound auth profiles.
type AuthValidator interface {
	ValidateByID(ctx context.Context, id string, input map[string]any) (*AuthValidationResult, error)
}

// ExternalAPIResolver resolves external API binding calls during expression evaluation.
// It takes the rule's bindings plus a flat env map (for resolving param input paths),
// and returns a map of externalApiKey → passed (bool).
type ExternalAPIResolver interface {
	Resolve(ctx context.Context, bindings []feature.ExternalAPIBinding, env map[string]any) map[string]bool
}

// AuthValidationResult captures whether the incoming request authenticated for a feature.
type AuthValidationResult struct {
	Authenticated bool
	Attempted     bool
	CacheEnabled  bool
	Cached        bool
	HTTPStatus    int
	Subject       string
	Email         string
	Name          string
}

// Service handles feature evaluation logic.
type Service struct {
	featureRepo         feature.Repository
	segmentSvc          *segment.Service
	auditSvc            *audit.Service
	packSvc             *pack.Service
	experimentSvc       *experiment.Service
	authValidator       AuthValidator
	externalAPIResolver ExternalAPIResolver
	engine              *engine.Engine
	onSegmentLookup     SegmentLookupFunc
	observer            observability.Observer
}

// NewService creates a new evaluation service.
func NewService(
	featureRepo feature.Repository,
	segmentSvc *segment.Service,
	auditSvc *audit.Service,
	eng *engine.Engine,
) *Service {
	return &Service{
		featureRepo: featureRepo,
		segmentSvc:  segmentSvc,
		auditSvc:    auditSvc,
		engine:      eng,
		observer:    observability.NoopObserver{},
	}
}

// SetPackService sets the pack service for pack-based evaluation.
func (s *Service) SetPackService(packSvc *pack.Service) {
	s.packSvc = packSvc
}

// SetExperimentService sets the experiment service for A/B testing evaluation.
func (s *Service) SetExperimentService(experimentSvc *experiment.Service) {
	s.experimentSvc = experimentSvc
}

// SetAuthValidator sets the feature-bound inbound auth validator.
func (s *Service) SetAuthValidator(authValidator AuthValidator) {
	s.authValidator = authValidator
}

// SetExternalAPIResolver sets the resolver for external API binding calls.
func (s *Service) SetExternalAPIResolver(resolver ExternalAPIResolver) {
	s.externalAPIResolver = resolver
}

// SetOnSegmentLookup sets the callback for segment lookup tracking.
func (s *Service) SetOnSegmentLookup(fn SegmentLookupFunc) {
	s.onSegmentLookup = fn
}

// SetObserver sets the trace observer used to capture evaluation traces.
func (s *Service) SetObserver(observer observability.Observer) {
	if observer == nil {
		s.observer = observability.NoopObserver{}
		return
	}
	s.observer = observer
}

// EvalContext holds the context for a single evaluation.
type EvalContext struct {
	// ReadOnlyResults lets a bulk response share immutable JSON until serialization.
	ReadOnlyResults  bool
	Context          map[string]any
	Input            map[string]any
	RequestID        string
	Environment      string
	featureLookup    *batchFeature
	packLookup       packLookup
	experimentLookup experimentLookup
	authLookup       *batchAuth
}

func (s *Service) startTrace(workspaceKey, featureKey string, evalCtx EvalContext) observability.TraceRecorder {
	observer := s.observer
	if observer == nil {
		observer = observability.NoopObserver{}
	}
	return observer.Start(observability.EvaluationMeta{
		TenantID:     extractNamespaceID(evalCtx.Context, "tenant"),
		WorkspaceKey: workspaceKey,
		FeatureKey:   featureKey,
		RequestID:    evalCtx.RequestID,
		Environment:  evalCtx.Environment,
		StartedAt:    time.Now().UTC(),
	})
}

// Evaluate evaluates a single feature for a given context.
func (s *Service) Evaluate(ctx context.Context, req Request, evalCtx EvalContext) Result {
	return s.evaluateFeature(ctx, req.FeatureKey, nil, evalCtx)
}

// evaluateFeature starts tracing before any lookup. EvaluateAll supplies a preloaded feature.
func (s *Service) evaluateFeature(ctx context.Context, key string, f *feature.Feature, evalCtx EvalContext) (result Result) {
	now := time.Now().UTC()
	trace := s.startTrace(workspace.KeyFromContext(ctx), key, evalCtx)
	defer func() {
		errorCode := ""
		if result.Error != nil {
			errorCode = result.Error.Code
		}
		trace.Finalize(string(result.Reason), errorCode, time.Since(now))
	}()
	ctx = observability.WithTraceRecorder(ctx, trace)

	// Only the workspace-wide lists preload flags. They omit inactive flags
	// entirely, even when a legacy default cannot be returned to a typed client.
	listing := f != nil
	if f == nil {
		var err error
		f, err = evalCtx.featureLookup.get(ctx, s.featureRepo, key)
		if isNotFoundError(err) || (err == nil && f == nil) {
			return s.errorResult(key, now, "FEATURE_NOT_FOUND", "feature not found")
		}
		if err != nil {
			slog.ErrorContext(ctx, "loading feature for evaluation", "featureKey", key, "error", err)
			return s.errorResult(key, now, "FEATURE_LOOKUP_FAILED", "could not load feature")
		}
	}

	availability := inactiveReason(f, evalCtx.Environment, now)
	if listing && availability != "" {
		return Result{FeatureKey: key, Reason: availability, EvaluatedAt: now}
	}
	authState, authErr := s.resolveAuthState(ctx, f, evalCtx, trace)
	if authErr != nil {
		slog.ErrorContext(ctx, "validating feature authentication", "featureKey", key, "error", authErr)
		return s.errorResult(key, now, "AUTH_VALIDATION_FAILED", "could not validate authentication")
	}

	if unauthorizedResult, blocked := s.enforceAccessPolicy(f, authState, evalCtx, now); blocked {
		return unauthorizedResult
	}

	result = Result{
		FeatureKey:  f.Key,
		Value:       f.DefaultValue,
		ValueType:   string(f.ValueType),
		Environment: evalCtx.Environment,
		EvaluatedAt: now,
		Metadata:    f.Metadata,
		Reason:      availability,
	}
	if result.Reason == "" {
		result = s.evaluateActive(ctx, f, evalCtx, authState, trace, result)
	}
	// Older persisted configurations could contain a string such as "false"
	// for a boolean. Never let an incompatible value reach a typed client.
	if result.Error == nil && !f.ValueType.Accepts(result.Value) {
		return s.errorResult(f.Key, now, "INVALID_FLAG_VALUE", "configured value does not match the feature type")
	}
	return result
}

func inactiveReason(f *feature.Feature, environment string, now time.Time) Reason {
	switch {
	case !f.Enabled:
		return ReasonFeatureDisabled
	case f.ActiveFrom != nil && now.Before(*f.ActiveFrom):
		return ReasonNotYetActive
	case f.ActiveUntil != nil && now.After(*f.ActiveUntil):
		return ReasonExpired
	case len(f.Environments) > 0 && !slices.Contains(f.Environments, environment):
		return ReasonEnvironmentMismatch
	default:
		return ""
	}
}

func (s *Service) evaluateActive(ctx context.Context, f *feature.Feature, evalCtx EvalContext,
	authState AuthValidationResult, trace observability.TraceRecorder, result Result,
) Result {
	stepStart := time.Now()
	packs, now, err := s.featurePacks(ctx, f, evalCtx)
	result.EvaluatedAt = now
	if reason := inactiveReason(f, evalCtx.Environment, now); reason != "" {
		result.Reason = reason
		return result
	}
	if err != nil {
		slog.ErrorContext(ctx, "resolving feature packs", "featureKey", f.Key, "error", err)
		return s.errorResult(f.Key, now, "PACK_LOOKUP_FAILED", "could not load feature packs")
	}
	result.PackGrant = grantingPack(packs)
	trace.RecordComponent(observability.ComponentTrace{
		Name: "pack_activation", CacheBackend: observability.CacheBackendNone,
		CacheStatus: observability.CacheStatusComputed, DurationMs: time.Since(stepStart).Milliseconds(), Outcome: "resolved",
	})
	stepStart = time.Now()
	trialEndsAt := resolveTrial(f, packs, now)
	trace.RecordComponent(observability.ComponentTrace{
		Name:         "trial_lookup",
		CacheBackend: observability.CacheBackendNone,
		CacheEnabled: false,
		CacheStatus:  observability.CacheStatusComputed,
		DurationMs:   time.Since(stepStart).Milliseconds(),
		Outcome:      "resolved",
	})
	stepStart = time.Now()
	result.TierKeys = resolveTierKeys(packs)
	trace.RecordComponent(observability.ComponentTrace{
		Name:         "tier_lookup",
		CacheBackend: observability.CacheBackendNone,
		CacheEnabled: false,
		CacheStatus:  observability.CacheStatusComputed,
		DurationMs:   time.Since(stepStart).Milliseconds(),
		Outcome:      "resolved",
	})
	if trialEndsAt != nil && f.TrialValue != nil {
		result.Value = f.TrialValue
		result.InTrial = true
		result.TrialEndsAt = trialEndsAt
		result.Reason = ReasonTrialActive
		return result
	}

	// Check for active experiment — overrides rules when running
	userID := extractNamespaceID(evalCtx.Context, "user")
	if exp, ok := s.tryExperiment(ctx, f, userID, evalCtx, now); ok {
		exp.PackGrant, exp.TierKeys = result.PackGrant, result.TierKeys
		return exp
	}

	result.Reason = ReasonDefaultValue
	if len(f.Rules) == 0 {
		result.Segments = []SegmentResult{}
		return result
	}
	// Resolve each referenced segment once.
	segmentKeys := s.collectSegmentKeys(f.Rules)
	tenantID := extractNamespaceID(evalCtx.Context, "tenant")
	segmentResults := ResolveSegments(ctx, s.segmentSvc, segmentKeys, userID, tenantID, s.onSegmentLookup)

	result.Segments = buildSegmentResults(segmentResults)
	segmentChecker := func(key string) bool { return segmentResults[key] }
	return s.applyRules(ctx, f, evalCtx, authState, trace, segmentChecker, packs, result)
}

func (s *Service) applyRules(ctx context.Context, f *feature.Feature, evalCtx EvalContext,
	authState AuthValidationResult, trace observability.TraceRecorder, segmentChecker engine.SegmentChecker, packs []pack.Match, result Result,
) Result {
	scope := ruleScope{feature: f, input: evalCtx, auth: authState, segmentChecker: segmentChecker, packs: packs}
	rules := sortRulesByPriority(f.Rules)
	for i := range rules {
		rule := &rules[i]
		if !rule.Enabled {
			continue
		}
		ruleStart := time.Now()
		recorder := trace.StartRule(rule.ID, rule.Priority)
		ruleCtx := observability.WithRuleRecorder(ctx, recorder)
		matched, err := s.evaluateRule(ruleCtx, rule, &scope)
		recorder.Finalize(matched, time.Since(ruleStart))
		if err != nil {
			s.logEvalError(ruleCtx, f.Key, rule.ID, err, evalCtx)
			continue
		}
		if matched {
			result.Value = rule.Value
			result.MatchedRule = &MatchedRule{ID: rule.ID, Name: rule.Name}
			result.Metadata = mergeMetadata(f.Metadata, rule.Metadata)
			result.Reason = ReasonMatchedRule
			break
		}
	}
	return result
}

func (s *Service) ruleEnvironment(ctx context.Context, rule *feature.Rule, evalCtx EvalContext,
	prepared PreparedExpressionInput, authenticated bool, segmentChecker engine.SegmentChecker,
) (map[string]any, error) {
	if len(rule.SourceBindings.Segments) > 0 {
		prepared.Sources = nil
		if _, err := ResolveSegmentSources(ctx, s.segmentSvc, rule.SourceBindings, &prepared); err != nil {
			return nil, err
		}
	}
	env := engine.BuildEnv(evalCtx.Context, engine.ExpressionInputData(prepared),
		authenticated, segmentChecker, nil)
	if err := ResolveExternalAPIs(ctx, s.externalAPIResolver, rule.ExternalAPIBindings, env); err != nil {
		return nil, err
	}
	return env, nil
}

// ResolveExternalAPIs attaches complete results to this rule's environment.
// Missing results must never satisfy negated calls, including in the simulator.
func ResolveExternalAPIs(ctx context.Context, resolver ExternalAPIResolver, bindings []feature.ExternalAPIBinding, env map[string]any) error {
	if len(bindings) == 0 {
		return nil
	}
	if resolver == nil {
		return fmt.Errorf("external API resolver unavailable")
	}
	results := resolver.Resolve(ctx, bindings, env)
	for _, binding := range bindings {
		if _, ok := results[binding.ExternalAPIKey]; !ok {
			return fmt.Errorf("missing external API result")
		}
	}
	env["externalApi"] = engine.ExternalAPIChecker(func(key string) bool { return results[key] })
	return nil
}

func (s *Service) enforceAccessPolicy(
	f *feature.Feature,
	authState AuthValidationResult,
	evalCtx EvalContext,
	now time.Time,
) (Result, bool) {
	policy := f.AccessPolicy
	if policy == "" {
		policy = feature.AccessPolicyRequired
	}
	if policy == feature.AccessPolicyPublic {
		return Result{}, false
	}
	if authState.Attempted && !authState.Authenticated {
		return unauthorizedResult(f, evalCtx.Environment, now, "feature evaluation provided invalid credentials"), true
	}
	if policy != feature.AccessPolicyRequired || authState.Authenticated {
		return Result{}, false
	}
	return unauthorizedResult(f, evalCtx.Environment, now, "feature evaluation requires authentication"), true
}

func unauthorizedResult(f *feature.Feature, environment string, now time.Time, message string) Result {
	return Result{
		FeatureKey:  f.Key,
		Environment: environment,
		Reason:      ReasonUnauthorized,
		EvaluatedAt: now,
		Error: &EvalError{
			Code:    "UNAUTHORIZED",
			Message: message,
		},
	}
}

func (s *Service) resolveAuthState(
	ctx context.Context,
	f *feature.Feature,
	evalCtx EvalContext,
	trace observability.TraceRecorder,
) (AuthValidationResult, error) {
	start := time.Now()
	step := observability.ComponentTrace{
		Name: "auth_validation", CacheBackend: observability.CacheBackendNone,
		CacheStatus: observability.CacheStatusNotApplicable, Outcome: "validated",
	}
	if f.AuthProfileID == "" {
		if f.AuthProfileKey != "" {
			return AuthValidationResult{}, fmt.Errorf("feature is missing its auth profile identity")
		}
		trace.RecordComponent(step)
		return AuthValidationResult{}, nil
	}
	if s.authValidator == nil {
		return AuthValidationResult{}, fmt.Errorf("auth validation requested but validator is not configured")
	}
	result, err := evalCtx.authLookup.validate(ctx, s.authValidator, f.AuthProfileID, evalCtx.Input)
	step.DurationMs = time.Since(start).Milliseconds()
	if err == nil && result == nil {
		err = fmt.Errorf("auth validator returned no result")
	}
	switch {
	case err != nil:
		step.Outcome = "error"
	case result.CacheEnabled:
		step.CacheBackend = observability.CacheBackendRedis
		step.CacheEnabled = true
		step.CacheStatus = observability.CacheStatusMiss
		if result.Cached {
			trace.MarkUsedRedis()
			step.CacheStatus = observability.CacheStatusHit
		}
	default:
		step.CacheStatus = observability.CacheStatusDisabled
	}
	trace.RecordComponent(step)
	if err != nil {
		return AuthValidationResult{}, err
	}
	return *result, nil
}

// hasAllTags returns true if featureTags contains every tag in requiredTags.
func hasAllTags(featureTags, requiredTags []string) bool {
	// A feature can have at most ten tags. Avoid allocating a map per feature.
	for _, t := range requiredTags {
		if !slices.Contains(featureTags, t) {
			return false
		}
	}
	return true
}

// A request may share its base environment across rules. Record lookups and
// external responses belong to one rule and never enter the shared environment.
type ruleScope struct {
	feature        *feature.Feature
	input          EvalContext
	auth           AuthValidationResult
	segmentChecker engine.SegmentChecker
	packs          []pack.Match
	prepared       PreparedExpressionInput
	baseEnv        map[string]any
}

func (s *Service) evaluateRule(ctx context.Context, rule *feature.Rule, scope *ruleScope) (bool, error) {
	start := time.Now()
	condition, hit, err := s.engine.Compile(rule.Expression)
	if err != nil {
		return false, fmt.Errorf("compiling rule %s: %w", rule.ID, err)
	}
	if err := condition.ValidateBindings(rule.ExternalAPIBindings); err != nil {
		return false, err
	}
	compileDuration := time.Since(start)

	if scope.prepared.Derived == nil {
		scope.prepared = PrepareExpressionInput(scope.feature.InputContract, scope.input.Input, scope.auth, scope.input.Context)
		SetPackFields(scope.prepared.Derived, scope.packs)
	}
	env := scope.baseEnv
	hasBindings := len(rule.SourceBindings.Segments) > 0 || len(rule.ExternalAPIBindings) > 0
	if env == nil || hasBindings {
		env, err = s.ruleEnvironment(ctx, rule, scope.input, scope.prepared, scope.auth.Authenticated, scope.segmentChecker)
		if err != nil {
			return false, err
		}
		if !hasBindings {
			scope.baseEnv = env
		}
	}
	start = time.Now()
	matched, err := condition.Run(env)
	if recorder, ok := observability.RuleRecorderFromContext(ctx); ok && recorder != nil {
		recorder.RecordExpression(compileDuration+time.Since(start), hit)
	}
	if err != nil {
		return false, fmt.Errorf("evaluating rule %s expression: %w", rule.ID, err)
	}
	if matched && rule.RolloutPercentage != nil {
		userID := extractNamespaceID(scope.input.Context, "user")
		return isInRollout(scope.feature.Key, scope.feature.RolloutSalt, userID, *rule.RolloutPercentage), nil
	}
	return matched, nil
}

// isInRollout determines if a user is included in the rollout using FNV-1a hash.
// Returns true if hash % 100 < percentage. This is deterministic and monotonic:
// increasing the percentage always includes all previously included users.
func isInRollout(featureKey, salt, userID string, percentage int) bool {
	if percentage <= 0 {
		return false
	}
	// Positive rollouts include anonymous users, who have no stable bucket.
	if percentage >= 100 || userID == "" {
		return true
	}
	h := fnv.New32a()
	_, _ = h.Write([]byte(featureKey + ":" + salt + ":" + userID))
	return h.Sum32()%100 < uint32(percentage)
}

func (s *Service) collectSegmentKeys(rules []feature.Rule) []string {
	var keys []string
	for i := range rules {
		if rules[i].Enabled {
			keys = append(keys, s.engine.SegmentKeys(rules[i].Expression)...)
		}
	}
	return keys
}

// ResolveSegments loads membership for evaluation and the rule simulator.
func ResolveSegments(ctx context.Context, svc *segment.Service, segmentKeys []string, userID, tenantID string, onLookup SegmentLookupFunc) map[string]bool {
	if len(segmentKeys) == 0 {
		return nil
	}
	results := make(map[string]bool)
	if userID == "" || svc == nil {
		// No user or segment source, skip segment resolution
		for _, key := range segmentKeys {
			results[key] = false
		}
		return results
	}
	for _, key := range segmentKeys {
		if _, seen := results[key]; seen {
			continue
		}
		if onLookup != nil {
			onLookup(ctx, key)
		}
		isMember, err := svc.IsMember(ctx, key, userID, tenantID)
		if err != nil {
			slog.Warn("checking segment membership", "segment", key, "error", err)
			results[key] = false
			continue
		}
		results[key] = isMember
	}
	return results
}

func buildSegmentResults(memberships map[string]bool) []SegmentResult {
	results := make([]SegmentResult, 0, len(memberships))
	for key, member := range memberships {
		results = append(results, SegmentResult{Key: key, Member: member})
	}
	return results
}

// extractNamespaceID extracts a string ID from context[namespace].id.
func extractNamespaceID(ctx map[string]any, namespace string) string {
	return segment.FormatLookupKey(getNamespaceMap(ctx, namespace)["id"])
}

func mergeMetadata(featureMeta, ruleMeta map[string]any) map[string]any {
	if featureMeta == nil && ruleMeta == nil {
		return nil
	}
	merged := make(map[string]any, len(featureMeta)+len(ruleMeta))
	for k, v := range featureMeta {
		merged[k] = v
	}
	for k, v := range ruleMeta {
		// The persisted editor tree contains rule operands, not client metadata.
		if k != engine.ConditionsBuilderMetadataKey {
			merged[k] = v
		}
	}
	return merged
}

func sortRulesByPriority(rules []feature.Rule) []feature.Rule {
	// Keep cached or imported snapshots in the same order as PostgreSQL.
	compare := func(a, b feature.Rule) int {
		if priority := cmp.Compare(a.Priority, b.Priority); priority != 0 {
			return priority
		}
		if created := a.CreatedAt.Compare(b.CreatedAt); created != 0 {
			return created
		}
		return cmp.Compare(a.ID, b.ID)
	}
	if slices.IsSortedFunc(rules, compare) {
		return rules
	}
	sorted := slices.Clone(rules)
	slices.SortStableFunc(sorted, compare)
	return sorted
}

func (s *Service) errorResult(featureKey string, evalTime time.Time, code, message string) Result {
	return Result{
		FeatureKey:  featureKey,
		Value:       nil,
		Reason:      ReasonError,
		EvaluatedAt: evalTime,
		Error: &EvalError{
			Code:    code,
			Message: message,
		},
	}
}

// tryExperiment checks if the feature has a running experiment and, if so,
// assigns the user to a variant. Returns (result, true) when experiment applies.
// The experiment overrides normal rules evaluation while running.
func (s *Service) tryExperiment(ctx context.Context, f *feature.Feature, userID string, evalCtx EvalContext, now time.Time) (Result, bool) {
	if s.experimentSvc == nil || userID == "" {
		return Result{}, false
	}

	exp, err := s.runningExperiment(ctx, f.Key, evalCtx)
	if err != nil {
		slog.Warn("checking running experiment", "featureKey", f.Key, "error", err)
		return Result{}, false
	}
	if exp == nil || exp.FeatureID != f.ID || len(exp.Variants) == 0 {
		return Result{}, false
	}

	// Assign user to variant deterministically
	variantKey := experiment.AssignVariant(exp.ID, userID, exp.Variants)

	// Find the variant value
	var value any
	for _, v := range exp.Variants {
		if v.Key == variantKey {
			value = v.Value
			break
		}
	}

	if !f.ValueType.Accepts(value) {
		slog.Warn("ignoring incompatible experiment variant", "featureKey", f.Key, "experimentId", exp.ID, "variant", variantKey)
		return Result{}, false
	}

	// Persist before returning the assigned variant so an immediate conversion can find it.
	s.recordExposure(ctx, &experiment.Exposure{
		ExperimentID: exp.ID, FeatureKey: f.Key, UserID: userID, VariantKey: variantKey,
	})

	return Result{
		FeatureKey:  f.Key,
		Value:       value,
		ValueType:   string(f.ValueType),
		Environment: evalCtx.Environment,
		Experiment: &ExperimentInfo{
			ExperimentID: exp.ID,
			VariantKey:   variantKey,
		},
		Metadata:    f.Metadata,
		Reason:      ReasonExperiment,
		EvaluatedAt: now,
	}, true
}

// resolveTrial checks feature-level and pack-level trials. Feature trial takes priority.
func resolveTrial(f *feature.Feature, packs []pack.Match, now time.Time) *time.Time {
	if f.TrialUntil != nil && now.Before(*f.TrialUntil) {
		return f.TrialUntil
	}
	var end *time.Time
	for _, p := range packs {
		if p.Granted && p.TrialUntil != nil && now.Before(*p.TrialUntil) && (end == nil || end.Before(*p.TrialUntil)) {
			end = p.TrialUntil
		}
	}
	return end
}

// resolveTierKeys collects unique tier keys from packs that contain the feature.
func resolveTierKeys(packs []pack.Match) []string {
	var tierKeys []string
	seen := make(map[string]bool)
	for _, p := range packs {
		if p.TierKey != nil && *p.TierKey != "" && !seen[*p.TierKey] {
			tierKeys = append(tierKeys, *p.TierKey)
			seen[*p.TierKey] = true
		}
	}
	return tierKeys
}

func (s *Service) logEvalError(ctx context.Context, featureKey, ruleID string, err error, evalCtx EvalContext) {
	if s.auditSvc == nil {
		slog.WarnContext(ctx, "rule evaluation failed without an audit store", "featureKey", featureKey, "ruleID", ruleID)
		return
	}
	tenantID := extractNamespaceID(evalCtx.Context, "tenant")
	campusID := extractNamespaceID(evalCtx.Context, "campus")
	programID := extractNamespaceID(evalCtx.Context, "program")
	evalErr := &audit.EvalError{
		FeatureKey: featureKey,
		RuleID:     ruleID,
		ErrorType:  audit.ErrorTypeExpression,
		Message:    err.Error(),
		TenantID:   tenantID,
		CampusID:   campusID,
		ProgramID:  programID,
		RequestID:  evalCtx.RequestID,
	}
	background.Go(ctx, func(bgCtx context.Context) {
		if logErr := s.auditSvc.LogError(bgCtx, evalErr); logErr != nil {
			slog.Error("logging eval error", "error", logErr)
		}
	})
}
