package evaluation

import (
	"context"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"time"

	"github.com/rendis/feature-evaluator/internal/domain/feature"
	"github.com/rendis/feature-evaluator/internal/domain/observability"
	"github.com/rendis/feature-evaluator/internal/domain/segment"
	"github.com/rendis/feature-evaluator/pkg/apierror"
)

// PreparedExpressionInput contains the normalized inputs exposed to the rule engine.
type PreparedExpressionInput struct {
	Headers     map[string]any
	RequestBody map[string]any
	Derived     map[string]any
	Sources     map[string]map[string]any
}

// ResolvedSegmentSource describes the source resolution performed for a segment binding.
type ResolvedSegmentSource struct {
	SegmentKey  string
	LookupPath  string
	LookupValue any
	Found       bool
	Data        map[string]any
}

func PrepareExpressionInput(
	contract feature.InputContract,
	rawInput map[string]any,
	authState AuthValidationResult,
	context map[string]any,
) PreparedExpressionInput {
	headers := normalizeHeaders(contract.Headers, asAnyMap(rawInput["headers"]))
	requestBody := asAnyMap(rawInput["body"])
	derived := deriveExpressionFields(rawInput, authState, context)
	return PreparedExpressionInput{
		Headers:     headers,
		RequestBody: requestBody,
		Derived:     derived,
		Sources:     map[string]map[string]any{},
	}
}

func ResolveSegmentSources(
	ctx context.Context,
	segmentSvc *segment.Service,
	rawBindings feature.SourceBindings,
	prepared *PreparedExpressionInput,
) ([]ResolvedSegmentSource, error) {
	if prepared == nil {
		return nil, nil
	}
	if prepared.Sources == nil {
		prepared.Sources = map[string]map[string]any{}
	}
	results := make([]ResolvedSegmentSource, 0, len(rawBindings.Segments))
	for _, binding := range rawBindings.Segments {
		resolved, err := resolveSegmentSource(ctx, segmentSvc, prepared, binding)
		if err != nil {
			return nil, err
		}
		results = append(results, resolved)
	}
	return results, nil
}

func resolveSegmentSource(
	ctx context.Context,
	segmentSvc *segment.Service,
	prepared *PreparedExpressionInput,
	binding feature.SegmentSourceBinding,
) (ResolvedSegmentSource, error) {
	stepStart := time.Now()
	segmentKey := strings.TrimSpace(binding.SegmentKey)
	resolved := ResolvedSegmentSource{
		SegmentKey: segmentKey,
		LookupPath: binding.LookupPath,
		Data:       map[string]any{},
	}
	prepared.Sources[segmentKey] = map[string]any{}

	if segmentSvc == nil {
		return resolved, fmt.Errorf("segment service is not configured")
	}

	lookupValue, found := resolveLookupPath(prepared, binding.LookupPath)
	resolved.LookupValue = lookupValue
	if !found {
		recordSegmentSourceTrace(ctx, segmentKey, stepStart, observability.CacheStatusNotApplicable, "not_applicable")
		return resolved, nil
	}

	if lookupValue != nil && !segment.ValidIdentifier(lookupValue) {
		return resolved, fmt.Errorf("invalid lookup key for segment %s. Use text for long identifiers", segmentKey)
	}
	recordKey := segment.FormatLookupKey(lookupValue)
	if strings.TrimSpace(recordKey) == "" {
		recordSegmentSourceTrace(ctx, segmentKey, stepStart, observability.CacheStatusNotApplicable, "not_applicable")
		return resolved, nil
	}

	record, err := segmentSvc.GetRecordByKey(ctx, segmentKey, recordKey)
	if err != nil {
		if isNotFoundError(err) {
			return resolved, nil
		}
		return resolved, fmt.Errorf("resolving segment %s with key %s: %w", segmentKey, recordKey, err)
	}

	attributes := record.Attributes
	if attributes == nil {
		attributes = map[string]any{}
	}
	prepared.Sources[segmentKey] = attributes
	resolved.Found = true
	resolved.Data = attributes
	return resolved, nil
}

func recordSegmentSourceTrace(ctx context.Context, segmentKey string, stepStart time.Time, status observability.CacheStatus, outcome string) {
	trace, ok := observability.TraceRecorderFromContext(ctx)
	if !ok || trace == nil {
		return
	}
	trace.RecordComponent(observability.ComponentTrace{
		Name:         "segment_record:" + segmentKey,
		CacheBackend: observability.CacheBackendNone,
		CacheEnabled: false,
		CacheStatus:  status,
		DurationMs:   time.Since(stepStart).Milliseconds(),
		Outcome:      outcome,
	})
}

func isNotFoundError(err error) bool {
	var apiErr *apierror.APIError
	return errors.As(err, &apiErr) && apiErr.Code == apierror.CodeNotFound
}

func normalizeHeaders(headers []feature.InputHeader, raw map[string]any) map[string]any {
	normalized := make(map[string]any, len(headers))
	for _, header := range headers {
		value, ok := raw[strings.ToLower(header.HeaderName)]
		if !ok || value == nil {
			continue
		}
		normalized[header.ExpressionKey] = coerceHeaderValue(value, header.Type)
	}
	return normalized
}

func coerceHeaderValue(value any, valueType feature.InputValueType) any {
	raw := strings.TrimSpace(segment.FormatLookupKey(value))
	if raw == "" {
		return raw
	}
	switch valueType {
	case feature.InputValueTypeBoolean:
		if parsed, err := strconv.ParseBool(raw); err == nil {
			return parsed
		}
	case feature.InputValueTypeNumber:
		if parsed, err := strconv.ParseFloat(raw, 64); err == nil {
			return parsed
		}
	}
	return raw
}

func deriveExpressionFields(rawInput map[string]any, authState AuthValidationResult, context map[string]any) map[string]any {
	auth := asAnyMap(rawInput["auth"])
	token, _ := auth["bearerToken"].(string)
	apiKey, _ := auth["apiKey"].(string)
	derived := map[string]any{
		"authenticated":      authState.Authenticated,
		"bearerTokenPresent": strings.TrimSpace(token) != "",
		"apiKeyPresent":      strings.TrimSpace(apiKey) != "",
	}
	// Existing rules can use user context for targeting, but only validated
	// claims provide a subject and take precedence over that context.
	user := asAnyMap(context["user"])
	if id := segment.FormatLookupKey(user["id"]); strings.TrimSpace(id) != "" {
		derived["userId"] = id
	}
	if email, ok := user["email"].(string); ok && strings.TrimSpace(email) != "" {
		derived["email"] = strings.TrimSpace(email)
	}
	if authState.Authenticated {
		if authState.Subject != "" {
			derived["subject"] = authState.Subject
			derived["userId"] = authState.Subject
		}
		if authState.Email != "" {
			derived["email"] = authState.Email
		}
		if authState.Name != "" {
			derived["name"] = authState.Name
		}
	}

	return derived
}

func resolveLookupPath(prepared *PreparedExpressionInput, path string) (any, bool) {
	switch {
	case strings.HasPrefix(path, "headers."):
		return segment.ResolvePath(prepared.Headers, strings.TrimPrefix(path, "headers."))
	case strings.HasPrefix(path, "requestBody."):
		return segment.ResolvePath(prepared.RequestBody, strings.TrimPrefix(path, "requestBody."))
	case strings.HasPrefix(path, "derived."):
		return segment.ResolvePath(prepared.Derived, strings.TrimPrefix(path, "derived."))
	default:
		return nil, false
	}
}

func asAnyMap(value any) map[string]any {
	switch typed := value.(type) {
	case map[string]any:
		return typed
	case map[string]string:
		out := make(map[string]any, len(typed))
		for key, item := range typed {
			out[key] = item
		}
		return out
	default:
		return map[string]any{}
	}
}
