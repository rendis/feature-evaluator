package handler

import (
	"fmt"
	"log/slog"
	"maps"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/rendis/feature-evaluator/internal/domain/changelog"
	"github.com/rendis/feature-evaluator/internal/domain/evaluation"
	"github.com/rendis/feature-evaluator/internal/domain/externalapi"
	"github.com/rendis/feature-evaluator/internal/domain/feature"
	"github.com/rendis/feature-evaluator/internal/domain/member"
	"github.com/rendis/feature-evaluator/internal/domain/pack"
	"github.com/rendis/feature-evaluator/internal/domain/segment"
	"github.com/rendis/feature-evaluator/internal/dto"
	"github.com/rendis/feature-evaluator/internal/engine"
	"github.com/rendis/feature-evaluator/internal/server/middleware"
	"github.com/rendis/feature-evaluator/pkg/apierror"
)

// RuleHandler handles rule CRUD endpoints within a feature.
type RuleHandler struct {
	featureSvc     *feature.Service
	segmentSvc     *segment.Service
	packSvc        *pack.Service
	externalAPISvc *externalapi.Service
	extAPIResolver evaluation.ExternalAPIResolver
	engine         *engine.Engine
	changelogSvc   *changelog.Service
}

// NewRuleHandler creates a new RuleHandler.
func NewRuleHandler(
	featureSvc *feature.Service,
	segmentSvc *segment.Service,
	packSvc *pack.Service,
	externalAPISvc *externalapi.Service,
	extAPIResolver evaluation.ExternalAPIResolver,
	eng *engine.Engine,
	changelogSvc *changelog.Service,
) *RuleHandler {
	return &RuleHandler{
		featureSvc:     featureSvc,
		segmentSvc:     segmentSvc,
		packSvc:        packSvc,
		externalAPISvc: externalAPISvc,
		extAPIResolver: extAPIResolver,
		engine:         eng,
		changelogSvc:   changelogSvc,
	}
}

// List godoc
// @Summary List rules for a feature
// @Description Returns all rules for a feature, sorted by priority
// @Tags rules
// @Produce json
// @Param key path string true "Feature key"
// @Param X-Workspace header string false "Workspace key (defaults to default)"
// @Success 200 {object} dto.DataResponse[[]dto.RuleResponse]
// @Failure 404 {object} dto.ErrorResponse
// @Security BearerAuth
// @Security ApiKeyAuth
// @Router /admin/features/{key}/rules [get]
func (h *RuleHandler) List(c *gin.Context) {
	key := c.Param("key")
	f, err := h.featureSvc.GetByKey(c.Request.Context(), key)
	if err != nil {
		dto.RespondError(c, err)
		return
	}

	rules := make([]dto.RuleResponse, 0, len(f.Rules))
	for i := range f.Rules {
		rules = append(rules, dto.ToRuleResponse(&f.Rules[i]))
	}

	c.JSON(http.StatusOK, gin.H{"data": rules})
}

// Create godoc
// @Summary Create a rule
// @Description Adds a new rule to a feature with expression, value, and optional rollout/bindings
// @Tags rules
// @Accept json
// @Produce json
// @Param key path string true "Feature key"
// @Param request body dto.CreateRuleRequest true "Rule creation payload"
// @Param X-Workspace header string false "Workspace key (defaults to default)"
// @Success 201 {object} dto.RuleResponse
// @Failure 400 {object} dto.ErrorResponse
// @Failure 404 {object} dto.ErrorResponse
// @Security BearerAuth
// @Security ApiKeyAuth
// @Router /admin/features/{key}/rules [post]
func (h *RuleHandler) Create(c *gin.Context) {
	key := c.Param("key")
	var req dto.CreateRuleRequest
	if err := bindJSON(c, &req); err != nil {
		dto.RespondError(c, err)
		return
	}

	externalAPIBindings := toDomainExternalAPIBindings(req.ExternalAPIBindings)
	if err := h.validateRuleWrite(req.Expression, req.RolloutPercentage, externalAPIBindings); err != nil {
		dto.RespondError(c, err)
		return
	}
	sourceBindings, err := h.toDomainSourceBindings(c, req.SourceBindings)
	if err != nil {
		dto.RespondError(c, err)
		return
	}
	metadata, err := canonicalizeRuleMetadata(req.Metadata, req.Expression, sourceBindings, req.ExpressionMode == "advanced")
	if err != nil {
		dto.RespondError(c, err)
		return
	}

	ruleIDValue, err := uuid.NewV7()
	if err != nil {
		dto.RespondError(c, fmt.Errorf("generating rule id: %w", err))
		return
	}

	rule := &feature.Rule{
		ID:                  ruleIDValue.String(),
		Name:                req.Name,
		Priority:            req.Priority,
		Enabled:             req.Enabled,
		Expression:          req.Expression,
		Value:               req.Value,
		RolloutPercentage:   req.RolloutPercentage,
		SourceBindings:      sourceBindings,
		ExternalAPIBindings: externalAPIBindings,
		Metadata:            metadata,
	}

	if err := h.featureSvc.AddRule(c.Request.Context(), key, rule); err != nil {
		slog.Error("creating rule", "error", err, "featureKey", key, "requestId", middleware.GetRequestID(c))
		dto.RespondError(c, err)
		return
	}

	recordChange(c, h.changelogSvc, &changelog.ChangeEntry{
		EntityType: changelog.EntityRule,
		EntityKey:  rule.ID,
		ParentKey:  key,
		Action:     changelog.ActionCreate,
		Metadata:   map[string]any{"ruleName": rule.Name},
	})

	c.JSON(http.StatusCreated, dto.ToRuleResponse(rule))
}

// Update godoc
// @Summary Update a rule
// @Description Updates an existing rule. Pass its last updatedAt as expectedUpdatedAt to reject stale edits.
// @Tags rules
// @Accept json
// @Produce json
// @Param key path string true "Feature key"
// @Param ruleId path string true "Rule ID"
// @Param request body dto.UpdateRuleRequest true "Rule update payload"
// @Param X-Workspace header string false "Workspace key (defaults to default)"
// @Success 200 {object} dto.RuleResponse
// @Failure 400 {object} dto.ErrorResponse
// @Failure 404 {object} dto.ErrorResponse
// @Failure 409 {object} dto.ErrorResponse "Rule changed since expectedUpdatedAt"
// @Security BearerAuth
// @Security ApiKeyAuth
// @Router /admin/features/{key}/rules/{ruleId} [put]
func (h *RuleHandler) Update(c *gin.Context) {
	key := c.Param("key")
	ruleID := c.Param("ruleId")

	var req dto.UpdateRuleRequest
	if err := bindJSON(c, &req); err != nil {
		dto.RespondError(c, err)
		return
	}
	expected, err := dto.ParseExpectedUpdatedAt(req.ExpectedUpdatedAt)
	if err != nil {
		dto.RespondError(c, err)
		return
	}

	externalAPIBindings := toDomainExternalAPIBindings(req.ExternalAPIBindings)
	if err := h.validateRuleWrite(req.Expression, req.RolloutPercentage, externalAPIBindings); err != nil {
		dto.RespondError(c, err)
		return
	}
	sourceBindings, err := h.toDomainSourceBindings(c, req.SourceBindings)
	if err != nil {
		dto.RespondError(c, err)
		return
	}
	metadata, err := canonicalizeRuleMetadata(req.Metadata, req.Expression, sourceBindings, req.ExpressionMode == "advanced")
	if err != nil {
		dto.RespondError(c, err)
		return
	}

	rule := &feature.Rule{
		ID:                  ruleID,
		UpdatedAt:           expected,
		Name:                req.Name,
		Priority:            req.Priority,
		Enabled:             req.Enabled,
		Expression:          req.Expression,
		Value:               req.Value,
		RolloutPercentage:   req.RolloutPercentage,
		SourceBindings:      sourceBindings,
		ExternalAPIBindings: externalAPIBindings,
		Metadata:            metadata,
	}

	if err := h.featureSvc.UpdateRule(c.Request.Context(), key, rule); err != nil {
		slog.Error("updating rule", "error", err, "featureKey", key, "ruleId", ruleID, "requestId", middleware.GetRequestID(c))
		dto.RespondError(c, err)
		return
	}

	recordChange(c, h.changelogSvc, &changelog.ChangeEntry{
		EntityType: changelog.EntityRule,
		EntityKey:  ruleID,
		ParentKey:  key,
		Action:     changelog.ActionUpdate,
		Metadata:   map[string]any{"ruleName": rule.Name},
	})

	c.JSON(http.StatusOK, dto.ToRuleResponse(rule))
}

func (h *RuleHandler) validateRuleWrite(expression string, rollout *int, bindings []feature.ExternalAPIBinding) error {
	// Compiler diagnostics may include the expression and its literal values.
	condition, _, err := h.engine.Compile(expression)
	if err != nil {
		return apierror.NewBadRequest("invalid expression", "error.invalidExpression")
	}
	if err := checkRuleBindings(condition, bindings); err != nil {
		return err
	}
	if rollout != nil && (*rollout < 0 || *rollout > 100) {
		return apierror.NewBadRequest("rolloutPercentage must be between 0 and 100", "error.invalidRolloutPercentage")
	}
	return nil
}

func checkRuleBindings(condition *engine.Condition, bindings []feature.ExternalAPIBinding) error {
	if err := condition.ValidateBindings(bindings); err != nil {
		return apierror.NewBadRequest("configure one binding for each externalApi key used in the expression", "error.externalApiBindingMismatch")
	}
	return nil
}

func toDomainExternalAPIBindings(bindings []dto.ExternalAPIBindingRequest) []feature.ExternalAPIBinding {
	if len(bindings) == 0 {
		return nil
	}
	result := make([]feature.ExternalAPIBinding, 0, len(bindings))
	for _, b := range bindings {
		failMode := feature.FailMode(b.FailMode)
		if failMode == "" {
			failMode = feature.FailModeOpen
		}
		mappings := make([]feature.ParamMapping, 0, len(b.ParamMappings))
		for _, m := range b.ParamMappings {
			mappings = append(mappings, feature.ParamMapping{
				ParamName:    m.ParamName,
				Mode:         m.Mode,
				InputPath:    m.InputPath,
				LiteralValue: m.LiteralValue,
			})
		}
		result = append(result, feature.ExternalAPIBinding{
			ExternalAPIKey: b.ExternalAPIKey,
			ParamMappings:  mappings,
			FailMode:       failMode,
			CacheEnabled:   b.CacheEnabled,
			CacheTTL:       b.CacheTTL,
		})
	}
	return result
}

// Preview does not write a rule, so it cannot rely on the transactional binding check.
func (h *RuleHandler) validatePreviewBindings(c *gin.Context, condition *engine.Condition, bindings []feature.ExternalAPIBinding) error {
	if len(bindings) > 0 && (h.extAPIResolver == nil || h.externalAPISvc == nil) {
		return apierror.NewBadRequest("external API resolver unavailable", "error.externalApiUnavailable")
	}
	if err := checkRuleBindings(condition, bindings); err != nil {
		return err
	}
	for _, b := range bindings {
		api, err := h.externalAPISvc.GetByKey(c.Request.Context(), b.ExternalAPIKey)
		if err != nil {
			return err
		}
		if err := b.ValidateMapping(api); err != nil {
			return err
		}
	}
	return nil
}

// Delete godoc
// @Summary Delete a rule
// @Description Removes a rule from a feature. Pass the rule's last updatedAt to protect concurrent edits.
// @Param expectedUpdatedAt query string false "Rule revision in RFC 3339 format"
// @Tags rules
// @Produce json
// @Param key path string true "Feature key"
// @Param ruleId path string true "Rule ID"
// @Param X-Workspace header string false "Workspace key (defaults to default)"
// @Success 200 {object} dto.MessageResponse
// @Failure 404 {object} dto.ErrorResponse
// @Security BearerAuth
// @Security ApiKeyAuth
// @Failure 400 {object} dto.ErrorResponse "Invalid rule revision"
// @Failure 409 {object} dto.ErrorResponse "Rule changed since expectedUpdatedAt"
// @Router /admin/features/{key}/rules/{ruleId} [delete]
func (h *RuleHandler) Delete(c *gin.Context) {
	key := c.Param("key")
	ruleID := c.Param("ruleId")

	expected, err := expectedQueryVersion(c)
	if err != nil {
		dto.RespondError(c, err)
		return
	}
	if err := h.featureSvc.DeleteRule(c.Request.Context(), key, ruleID, expected); err != nil {
		dto.RespondError(c, err)
		return
	}

	recordChange(c, h.changelogSvc, &changelog.ChangeEntry{
		EntityType: changelog.EntityRule,
		EntityKey:  ruleID,
		ParentKey:  key,
		Action:     changelog.ActionDelete,
	})

	c.JSON(http.StatusOK, gin.H{"message": "rule deleted"})
}

// Reorder godoc
// @Summary Reorder rules
// @Description Sets the priority order of rules within a feature
// @Tags rules
// @Accept json
// @Produce json
// @Param key path string true "Feature key"
// @Param request body dto.ReorderRulesRequest true "Ordered rule IDs and optional feature updatedAt"
// @Param X-Workspace header string false "Workspace key (defaults to default)"
// @Success 200 {object} dto.MessageResponse
// @Failure 400 {object} dto.ErrorResponse
// @Failure 404 {object} dto.ErrorResponse
// @Failure 409 {object} dto.ErrorResponse "Feature or rule set changed since it was loaded"
// @Security BearerAuth
// @Security ApiKeyAuth
// @Router /admin/features/{key}/rules/reorder [put]
func (h *RuleHandler) Reorder(c *gin.Context) {
	key := c.Param("key")
	var req dto.ReorderRulesRequest
	if err := bindJSON(c, &req); err != nil {
		dto.RespondError(c, err)
		return
	}

	expected, err := dto.ParseExpectedVersion(req.ExpectedUpdatedAt)
	if err != nil {
		dto.RespondError(c, err)
		return
	}
	if err := h.featureSvc.ReorderRules(c.Request.Context(), key, req.RuleIDs, expected); err != nil {
		dto.RespondError(c, err)
		return
	}

	recordChange(c, h.changelogSvc, &changelog.ChangeEntry{
		EntityType: changelog.EntityRule,
		EntityKey:  key,
		Action:     changelog.ActionReorder,
		Metadata:   map[string]any{"ruleIds": req.RuleIDs},
	})

	c.JSON(http.StatusOK, gin.H{"message": "rules reordered"})
}

// ValidateExpression godoc
// @Summary Validate an expression
// @Description Validates an expression string without evaluating it
// @Tags expressions
// @Accept json
// @Produce json
// @Param request body dto.ValidateExpressionRequest true "Expression to validate"
// @Param X-Workspace header string false "Workspace key (defaults to default)"
// @Success 200 {object} dto.ValidateExpressionResponse
// @Failure 400 {object} dto.ErrorResponse
// @Security BearerAuth
// @Security ApiKeyAuth
// @Router /admin/expression/validate [post]
func (h *RuleHandler) ValidateExpression(c *gin.Context) {
	var req dto.ValidateExpressionRequest
	if err := bindJSON(c, &req); err != nil {
		dto.RespondError(c, err)
		return
	}

	err := h.engine.Validate(req.Expression)
	if err != nil {
		errStr := err.Error()
		c.JSON(http.StatusOK, dto.ValidateExpressionResponse{
			Valid: false,
			Error: &errStr,
		})
		return
	}

	c.JSON(http.StatusOK, dto.ValidateExpressionResponse{Valid: true})
}

// TestExpression godoc
// @Summary Test an expression
// @Description Tests an expression against a provided context and returns the evaluation result
// @Tags expressions
// @Accept json
// @Produce json
// @Param request body dto.TestExpressionRequest true "Expression and context to test"
// @Param X-Workspace header string false "Workspace key (defaults to default)"
// @Success 200 {object} dto.TestExpressionResponse
// @Failure 400 {object} dto.ErrorResponse
// @Security BearerAuth
// @Security ApiKeyAuth
// @Router /admin/expression/test [post]
func (h *RuleHandler) TestExpression(c *gin.Context) {
	var req dto.TestExpressionRequest
	if err := bindJSON(c, &req); err != nil {
		dto.RespondError(c, err)
		return
	}

	if err := evaluation.ValidateContextIDs(req.Context); err != nil {
		dto.RespondError(c, err)
		return
	}
	condition, _, err := h.engine.Compile(req.Expression)
	var matched bool
	if err == nil {
		err = condition.ValidateBindings(nil)
	}
	if err == nil {
		keys := condition.SegmentKeys()
		if len(keys) > 0 {
			if denied := middleware.CheckPermission(c, member.PermSegmentsRead); denied != nil {
				dto.RespondError(c, denied)
				return
			}
		}
		env := h.simulationEnv(c, req.Context, engine.ExpressionInputData{}, getBoolValue(req.Context, "authenticated"), keys)
		matched, err = condition.Run(env)
	}
	if err != nil {
		errStr := err.Error()
		c.JSON(http.StatusOK, dto.TestExpressionResponse{
			Result:  nil,
			Matched: false,
			Error:   &errStr,
		})
		return
	}

	c.JSON(http.StatusOK, dto.TestExpressionResponse{
		Result:  matched,
		Matched: matched,
	})
}

func (h *RuleHandler) simulationEnv(c *gin.Context, input map[string]any, prepared engine.ExpressionInputData, authenticated bool, keys []string) map[string]any {
	scenario := evaluation.Request{Context: input}
	memberships := evaluation.ResolveSegments(
		c.Request.Context(), h.segmentSvc, keys,
		scenario.GetContextString("user", "id"), scenario.GetContextString("tenant", "id"), nil,
	)
	return engine.BuildEnv(input, prepared, authenticated, func(key string) bool { return memberships[key] }, nil)
}

// FeatureExpressionSchema godoc
// @Summary Get feature expression schema
// @Description Returns the expression inputs available for a specific feature based on its input contract
// @Tags expressions
// @Produce json
// @Param key path string true "Feature key"
// @Param X-Workspace header string false "Workspace key (defaults to default)"
// @Success 200 {object} dto.FeatureExpressionSchemaResponse
// @Failure 404 {object} dto.ErrorResponse
// @Security BearerAuth
// @Security ApiKeyAuth
// @Router /admin/features/{key}/expression-schema [get]
func (h *RuleHandler) FeatureExpressionSchema(c *gin.Context) {
	featureKey := c.Param("key")
	f, err := h.featureSvc.GetByKey(c.Request.Context(), featureKey)
	if err != nil {
		dto.RespondError(c, err)
		return
	}

	matches, err := h.packMatches(c, f, nil)
	if err != nil {
		dto.RespondError(c, err)
		return
	}
	c.JSON(http.StatusOK, dto.FeatureExpressionSchemaResponse{
		Headers:      buildHeaderExpressionFields(f.InputContract.Headers),
		RequestBody:  buildRequestBodyExpressionFields(f.InputContract.RequestBodySchema, f.InputContract.RequestBodyExample),
		Derived:      buildDerivedExpressionFields(matches),
		AdvancedMode: true,
	})
}

// FeatureTestExpression godoc
// @Summary Test expression with feature context
// @Description Tests an expression using the feature-specific input contract with a simulated scenario
// @Tags expressions
// @Accept json
// @Produce json
// @Param key path string true "Feature key"
// @Param request body dto.FeatureExpressionTestRequest true "Expression, scenario, and bindings to test"
// @Param X-Workspace header string false "Workspace key (defaults to default)"
// @Success 200 {object} dto.FeatureExpressionTestResponse
// @Failure 400 {object} dto.ErrorResponse
// @Failure 404 {object} dto.ErrorResponse
// @Security BearerAuth
// @Security ApiKeyAuth
// @Router /admin/features/{key}/expression/test [post]
func (h *RuleHandler) FeatureTestExpression(c *gin.Context) {
	featureKey := c.Param("key")
	f, err := h.featureSvc.GetByKey(c.Request.Context(), featureKey)
	if err != nil {
		dto.RespondError(c, err)
		return
	}

	var req dto.FeatureExpressionTestRequest
	if err := bindJSON(c, &req); err != nil {
		dto.RespondError(c, err)
		return
	}
	condition, _, err := h.engine.Compile(req.Expression)
	if err != nil {
		errStr := err.Error()
		c.JSON(http.StatusOK, dto.FeatureExpressionTestResponse{
			Result:  nil,
			Matched: false,
			Error:   &errStr,
		})
		return
	}

	sourceBindings, err := h.toDomainSourceBindings(c, req.SourceBindings)
	if err != nil {
		dto.RespondError(c, err)
		return
	}
	domainBindings := toDomainExternalAPIBindings(req.ExternalAPIBindings)
	if err := h.validatePreviewBindings(c, condition, domainBindings); err != nil {
		dto.RespondError(c, err)
		return
	}

	rawInput := buildFeatureTestInput(req.Scenario)
	// A scenario simulates the profile result, independently of any supplied credentials.
	authState := evaluation.AuthValidationResult{Authenticated: f.AuthProfileKey != "" && req.Scenario.Authenticated}
	evalContext, err := featureTestContext(req.Scenario)
	if err != nil {
		dto.RespondError(c, err)
		return
	}
	matches, err := h.packMatches(c, f, evalContext)
	if err != nil {
		dto.RespondError(c, err)
		return
	}
	prepared := evaluation.PrepareExpressionInput(f.InputContract, rawInput, authState, evalContext)
	evaluation.SetPackFields(prepared.Derived, matches)
	resolvedSources, err := evaluation.ResolveSegmentSources(c.Request.Context(), h.segmentSvc, sourceBindings, &prepared)
	if err != nil {
		errStr := err.Error()
		c.JSON(http.StatusOK, dto.FeatureExpressionTestResponse{
			Result:  nil,
			Matched: false,
			Derived: prepared.Derived,
			Error:   &errStr,
		})
		return
	}

	env := h.simulationEnv(c, evalContext, engine.ExpressionInputData(prepared), authState.Authenticated, condition.SegmentKeys())
	if err := evaluation.ResolveExternalAPIs(c.Request.Context(), h.extAPIResolver, domainBindings, env); err != nil {
		dto.RespondError(c, apierror.NewBadRequest("external API result unavailable", "error.externalApiUnavailable"))
		return
	}
	response := dto.FeatureExpressionTestResponse{
		Derived: prepared.Derived, ResolvedSources: toResolvedSourceResponses(resolvedSources),
	}
	matched, err := condition.Run(env)
	if err != nil {
		msg := err.Error()
		response.Error = &msg
	} else {
		response.Result, response.Matched = matched, matched
		response.Explanation = featureExpressionExplanation(matched, resolvedSources)
	}
	c.JSON(http.StatusOK, response)
}

// ExpressionSchema godoc
// @Summary Get expression schema
// @Description Returns the available fields, functions, and operators for building expressions
// @Tags expressions
// @Produce json
// @Param X-Workspace header string false "Workspace key (defaults to default)"
// @Success 200 {object} dto.ExpressionSchemaResponse
// @Security BearerAuth
// @Security ApiKeyAuth
// @Router /admin/expression/schema [get]
func (h *RuleHandler) ExpressionSchema(c *gin.Context) {
	schema := gin.H{
		"fields": []gin.H{
			{"name": "user", "type": "object", "description": "User attributes (id, email, plan, etc.). Access: user.id, user.email, user.plan"},
			{"name": "tenant", "type": "object", "description": "Tenant context (id, plan, country, etc.). Access: tenant.id, tenant.plan"},
			{"name": "campus", "type": "object", "description": "Campus context (id, region, etc.). Access: campus.id, campus.region"},
			{"name": "program", "type": "object", "description": "Program context (id, etc.). Access: program.id"},
			{"name": "authenticated", "type": "boolean", "description": "Whether the request is authenticated"},
		},
		"functions": []gin.H{
			{"name": "inSegment", "signature": "inSegment(segmentKey string) bool", "description": "Check if user belongs to a segment"},
			{"name": "now", "signature": "now() time.Time", "description": "Current UTC time"},
			{"name": "dateBefore", "signature": "dateBefore(date, reference string) bool", "description": "Check if date is before reference"},
			{"name": "dateAfter", "signature": "dateAfter(date, reference string) bool", "description": "Check if date is after reference"},
		},
		"operators": []string{"==", "!=", ">", ">=", "<", "<=", "&&", "||", "!", "in", "not in", "contains", "startsWith", "endsWith", "matches"},
		"notes":     "Any namespace can be added to the context map. Standard namespaces are: user, tenant, campus, program. Each namespace becomes a top-level variable in expressions.",
	}

	c.JSON(http.StatusOK, schema)
}

func getBoolValue(m map[string]any, key string) bool {
	if v, ok := m[key]; ok {
		if b, ok := v.(bool); ok {
			return b
		}
	}
	return false
}

func (h *RuleHandler) toDomainSourceBindings(c *gin.Context, req dto.SourceBindingsRequest) (feature.SourceBindings, error) {
	segments := make([]feature.SegmentSourceBinding, 0, len(req.Segments))
	for _, binding := range req.Segments {
		if h.segmentSvc != nil {
			if _, err := h.segmentSvc.GetByKey(c.Request.Context(), binding.SegmentKey); err != nil {
				return feature.SourceBindings{}, err
			}
		}
		segments = append(segments, feature.SegmentSourceBinding{
			SegmentKey: binding.SegmentKey,
			LookupPath: binding.LookupPath,
		})
	}
	bindings := feature.SourceBindings{Segments: segments}
	return bindings, bindings.Validate()
}

func buildHeaderExpressionFields(headers []feature.InputHeader) []dto.FeatureExpressionFieldResponse {
	fields := make([]dto.FeatureExpressionFieldResponse, 0, len(headers))
	for _, header := range headers {
		label := header.Label
		if label == "" {
			label = header.HeaderName
		}
		fields = append(fields, dto.FeatureExpressionFieldResponse{
			Path:        "headers." + header.ExpressionKey,
			Label:       label,
			Description: header.Description,
			Type:        string(header.Type),
			Example:     header.HeaderName,
			Group:       "headers",
		})
	}
	return fields
}

func buildRequestBodyExpressionFields(schema map[string]any, example map[string]any) []dto.FeatureExpressionFieldResponse {
	fields := make([]dto.FeatureExpressionFieldResponse, 0)
	appendSchemaFields(&fields, schema, example, "", "requestBody")
	return fields
}

func appendSchemaFields(
	fields *[]dto.FeatureExpressionFieldResponse,
	schema map[string]any,
	example map[string]any,
	prefix string,
	group string,
) {
	properties, _ := schema["properties"].(map[string]any)
	if len(properties) == 0 {
		return
	}
	for key, rawChild := range properties {
		// Dot paths cannot distinguish a literal "a.b" from nested a/b.
		if !engine.IsFieldName(key) {
			continue
		}
		child, ok := rawChild.(map[string]any)
		if !ok {
			continue
		}
		path := key
		if prefix != "" {
			path = prefix + "." + key
		}
		childType, _ := child["type"].(string)
		if childType == "object" {
			childExample, _ := example[key].(map[string]any)
			appendSchemaFields(fields, child, childExample, path, group)
			continue
		}
		*fields = append(*fields, dto.FeatureExpressionFieldResponse{
			Path:    "requestBody." + path,
			Label:   path,
			Type:    childType,
			Example: example[key],
			Group:   group,
		})
	}
}

func (h *RuleHandler) packMatches(c *gin.Context, f *feature.Feature, input map[string]any) ([]pack.Match, error) {
	if h.packSvc == nil {
		return nil, nil
	}
	matches, err := h.packSvc.Resolve(c.Request.Context(), []string{f.Key}, evaluation.PackTarget(input))
	if err != nil {
		return nil, err
	}
	return matches.ForFeature(f.Key, f.ID, f.UpdatedAt, time.Now().UTC())
}

func buildDerivedExpressionFields(matches []pack.Match) []dto.FeatureExpressionFieldResponse {
	fields := []dto.FeatureExpressionFieldResponse{
		{Path: "derived.packGranted", Label: "Pack activo", Type: "boolean", Group: "derived"},
		{Path: "derived.authenticated", Label: "Autenticado", Type: "boolean", Group: "derived"},
		{Path: "derived.bearerTokenPresent", Label: "Bearer presente", Type: "boolean", Group: "derived"},
		{Path: "derived.apiKeyPresent", Label: "API key presente", Type: "boolean", Group: "derived"},
		{Path: "derived.userId", Label: "User ID", Type: "string", Group: "derived"},
		{Path: "derived.subject", Label: "Subject", Type: "string", Group: "derived"},
		{Path: "derived.email", Label: "Email", Type: "string", Group: "derived"},
		{Path: "derived.name", Label: "Nombre", Type: "string", Group: "derived"},
	}
	fields = slices.Grow(fields, len(matches))
	for _, m := range matches {
		fields = append(fields, dto.FeatureExpressionFieldResponse{Path: "derived.packs." + m.Key, Label: "Pack · " + m.Key, Type: "boolean", Group: "derived"})
	}
	return fields
}

func featureTestContext(scenario dto.FeatureTestScenario) (map[string]any, error) {
	attrs, _ := scenario.RequestBody["context"].(map[string]any)
	evalContext := map[string]any{}
	if _, ofrep := attrs["targetingKey"]; ofrep {
		if !validTargetingKey(attrs) {
			return nil, apierror.NewBadRequest("context.targetingKey is required", "error.targetingKeyRequired")
		}
		evalContext = mapOFREPContext(attrs)
	} else {
		// As in the live API, header fallbacks must not change requestBody.
		maps.Copy(evalContext, attrs)
		for _, name := range [...]string{"tenant", "campus", "program"} {
			if fields, ok := attrs[name].(map[string]any); ok {
				evalContext[name] = maps.Clone(fields)
			}
		}
	}

	for key, value := range scenario.Headers {
		switch strings.ToLower(key) {
		case "x-tenant-id":
			mergeHeaderNamespace(evalContext, "tenant", value)
		case "x-campus-id":
			mergeHeaderNamespace(evalContext, "campus", value)
		case "x-program-id":
			mergeHeaderNamespace(evalContext, "program", value)
		}
	}
	return evalContext, evaluation.ValidateContextIDs(evalContext)
}

func buildFeatureTestInput(scenario dto.FeatureTestScenario) map[string]any {
	headers := make(map[string]any, len(scenario.Headers))
	for key, value := range scenario.Headers {
		headers[strings.ToLower(key)] = value
	}
	authorization, _ := headers["authorization"].(string)
	apiKey, _ := headers["x-api-key"].(string)
	return map[string]any{
		"headers": headers,
		"body":    scenario.RequestBody,
		"auth":    authFields(authorization, apiKey),
	}
}

func toResolvedSourceResponses(sources []evaluation.ResolvedSegmentSource) []dto.ResolvedSegmentSourceResponse {
	result := make([]dto.ResolvedSegmentSourceResponse, 0, len(sources))
	for _, source := range sources {
		result = append(result, dto.ResolvedSegmentSourceResponse{
			SegmentKey:  source.SegmentKey,
			LookupPath:  source.LookupPath,
			LookupValue: source.LookupValue,
			Found:       source.Found,
			Data:        source.Data,
		})
	}
	return result
}

func featureExpressionExplanation(
	matched bool,
	sources []evaluation.ResolvedSegmentSource,
) string {
	if matched {
		for _, source := range sources {
			if source.Found {
				return fmt.Sprintf("La regla matcheo y resolvio datos desde %s usando %s.", source.SegmentKey, source.LookupPath)
			}
		}
		return "La regla matcheo con los inputs simulados."
	}
	for _, source := range sources {
		if !source.Found {
			return fmt.Sprintf("No hubo match; no se encontro un registro en %s para %s.", source.SegmentKey, source.LookupPath)
		}
	}
	return "La regla no hizo match con los inputs simulados."
}
