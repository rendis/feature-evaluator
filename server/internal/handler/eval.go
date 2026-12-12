package handler

import (
	"log/slog"
	"net/http"
	"strings"

	"github.com/gin-gonic/gin"
	"github.com/rendis/feature-evaluator/internal/domain/evaluation"
	"github.com/rendis/feature-evaluator/internal/dto"
	"github.com/rendis/feature-evaluator/internal/server/middleware"
	"github.com/rendis/feature-evaluator/pkg/apierror"
)

// swagger type resolution
var _ dto.ErrorResponse

// EvalHandler handles feature evaluation endpoints.
type EvalHandler struct {
	svc *evaluation.Service
}

// NewEvalHandler creates a new EvalHandler.
func NewEvalHandler(svc *evaluation.Service) *EvalHandler {
	return &EvalHandler{svc: svc}
}

// Evaluate godoc
// @Summary Evaluate a single feature
// @Description Evaluates a feature flag for the given context and returns the result value
// @Tags evaluation
// @Accept json
// @Produce json
// @Param request body evaluation.Request true "Evaluation request with feature key and context"
// @Param X-Environment header string false "Environment override (takes precedence over body)"
// @Param X-Tenant-Id header string false "Tenant ID fallback (used if not in context)"
// @Param X-Campus-Id header string false "Campus ID fallback (used if not in context)"
// @Param X-Program-Id header string false "Program ID fallback (used if not in context)"
// @Param X-Workspace header string false "Workspace key (defaults to default)"
// @Success 200 {object} evaluation.Result
// @Failure 400 {object} dto.ErrorResponse
// @Failure 401 {object} dto.ErrorResponse
// @Failure 500 {object} dto.ErrorResponse
// @Security BearerAuth
// @Security ApiKeyAuth
// @Router /eval [post]
func (h *EvalHandler) Evaluate(c *gin.Context) {
	var req evaluation.Request
	var rawBody map[string]any
	if err := bindJSON(c, &req, &rawBody); err != nil {
		dto.RespondError(c, err)
		return
	}
	if err := normalizeEvalRequest(c, &req); err != nil {
		dto.RespondError(c, err)
		return
	}
	evalCtx := evaluation.EvalContext{
		Context: req.Context, Input: buildExternalInput(c, rawBody),
		RequestID: middleware.GetRequestID(c), Environment: req.Environment,
	}

	result := h.svc.Evaluate(c.Request.Context(), req, evalCtx)
	if result.Error != nil {
		switch result.Error.Code {
		case "UNAUTHORIZED":
			c.JSON(http.StatusUnauthorized, gin.H{"error": result.Error})
			return
		case "FEATURE_LOOKUP_FAILED", "AUTH_VALIDATION_FAILED", "PACK_LOOKUP_FAILED", "INVALID_FLAG_VALUE":
			c.JSON(http.StatusInternalServerError, gin.H{"error": result.Error})
			return
		}
	}
	c.JSON(http.StatusOK, result)
}

// BulkEvaluate godoc
// @Summary Evaluate multiple features
// @Description Evaluates multiple feature flags in a single request and returns all results
// @Tags evaluation
// @Accept json
// @Produce json
// @Param request body evaluation.BulkRequest true "Evaluation requests with a feature key and context per entry"
// @Param X-Environment header string false "Environment override (takes precedence over body)"
// @Param X-Tenant-Id header string false "Tenant ID fallback (used if not in context)"
// @Param X-Campus-Id header string false "Campus ID fallback (used if not in context)"
// @Param X-Program-Id header string false "Program ID fallback (used if not in context)"
// @Param X-Workspace header string false "Workspace key (defaults to default)"
// @Success 200 {object} evaluation.BulkResult
// @Failure 400 {object} dto.ErrorResponse
// @Security BearerAuth
// @Security ApiKeyAuth
// @Router /eval/bulk [post]
func (h *EvalHandler) BulkEvaluate(c *gin.Context) {
	var req evaluation.BulkRequest
	var rawBody map[string]any
	if err := bindJSON(c, &req, &rawBody); err != nil {
		dto.RespondError(c, err)
		return
	}
	if len(req.Features) == 0 {
		dto.RespondError(c, apierror.NewBadRequest("features must not be empty", "error.featuresRequired"))
		return
	}

	for i := range req.Features {
		if err := normalizeEvalRequest(c, &req.Features[i]); err != nil {
			dto.RespondError(c, err)
			return
		}
	}
	evalCtx := evaluation.EvalContext{
		ReadOnlyResults: true,
		Input:           buildExternalInput(c, rawBody),
		RequestID:       middleware.GetRequestID(c),
	}

	result := h.svc.BulkEvaluate(c.Request.Context(), req, evalCtx)
	c.JSON(http.StatusOK, result)
}

// EvaluateAll godoc
// @Summary Evaluate all enabled features
// @Description Evaluates all enabled feature flags and returns only the active ones
// @Tags evaluation
// @Accept json
// @Produce json
// @Param request body evaluation.AllRequest true "Context for evaluating all features"
// @Param X-Environment header string false "Environment override (takes precedence over body)"
// @Param X-Tenant-Id header string false "Tenant ID fallback (used if not in context)"
// @Param X-Campus-Id header string false "Campus ID fallback (used if not in context)"
// @Param X-Program-Id header string false "Program ID fallback (used if not in context)"
// @Param X-Workspace header string false "Workspace key (defaults to default)"
// @Success 200 {object} evaluation.AllResult
// @Failure 400 {object} dto.ErrorResponse
// @Failure 500 {object} dto.ErrorResponse
// @Security BearerAuth
// @Security ApiKeyAuth
// @Router /eval/active [post]
func (h *EvalHandler) EvaluateAll(c *gin.Context) {
	var req evaluation.AllRequest
	var rawBody map[string]any
	if err := bindJSON(c, &req, &rawBody); err != nil {
		dto.RespondError(c, err)
		return
	}

	if req.Context == nil {
		req.Context = map[string]any{}
	}

	mergeHeaderFallbacks(c, req.Context)
	if err := evaluation.ValidateContextIDs(req.Context); err != nil {
		dto.RespondError(c, err)
		return
	}

	evalCtx := evaluation.EvalContext{
		Context:     req.Context,
		Input:       buildExternalInput(c, rawBody),
		RequestID:   middleware.GetRequestID(c),
		Environment: resolveEnvironment(c, req.Environment),
	}

	result, err := h.svc.EvaluateAll(c.Request.Context(), req, evalCtx)
	if err != nil {
		slog.ErrorContext(c.Request.Context(), "evaluating active features", "error", err)
		c.JSON(http.StatusInternalServerError, gin.H{"error": gin.H{"code": "INTERNAL_ERROR", "message": "could not list features"}})
		return
	}
	c.JSON(http.StatusOK, result)
}

func normalizeEvalRequest(c *gin.Context, req *evaluation.Request) error {
	if strings.TrimSpace(req.FeatureKey) == "" {
		return apierror.NewBadRequest("featureKey is required", "error.featureKeyRequired")
	}
	if req.NormalizeContext() {
		slog.Warn("deprecated eval request format: 'user' field should be moved to 'context.user'", "requestId", middleware.GetRequestID(c))
	}
	mergeHeaderFallbacks(c, req.Context)
	req.Environment = resolveEnvironment(c, req.Environment)
	return evaluation.ValidateContextIDs(req.Context)
}

// mergeHeaderFallbacks merges tenant/campus/program from request headers
// into the context map if not already present.
func mergeHeaderFallbacks(c *gin.Context, ctx map[string]any) {
	mergeHeaderNamespace(ctx, "tenant", middleware.GetTenantID(c))
	mergeHeaderNamespace(ctx, "campus", middleware.GetCampusID(c))
	mergeHeaderNamespace(ctx, "program", middleware.GetProgramID(c))
}

func mergeHeaderNamespace(ctx map[string]any, namespace, headerValue string) {
	if headerValue != "" {
		mergeNamespaceID(ctx, namespace, headerValue)
	}
}

// Preserve additional attributes and explicit IDs (including null).
func mergeNamespaceID(ctx map[string]any, namespace string, id any) {
	value, exists := ctx[namespace]
	if !exists {
		ctx[namespace] = map[string]any{"id": id}
		return
	}
	if fields, ok := value.(map[string]any); ok {
		if _, set := fields["id"]; !set {
			fields["id"] = id
		}
	}
}

// resolveEnvironment returns the environment: header X-Environment takes
// precedence, then the body field value.
func resolveEnvironment(c *gin.Context, bodyEnv string) string {
	if h := c.GetHeader("X-Environment"); h != "" {
		return h
	}
	return bodyEnv
}
