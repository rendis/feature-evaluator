package handler

import (
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"log/slog"
	"maps"
	"net/http"
	"strings"

	"github.com/gin-gonic/gin"
	"github.com/rendis/feature-evaluator/internal/domain/evaluation"
	"github.com/rendis/feature-evaluator/internal/dto"
	"github.com/rendis/feature-evaluator/internal/server/middleware"
)

// OFREPHandler handles OpenFeature Remote Evaluation Protocol endpoints.
type OFREPHandler struct {
	evalSvc *evaluation.Service
}

// NewOFREPHandler creates a new OFREPHandler.
func NewOFREPHandler(evalSvc *evaluation.Service) *OFREPHandler {
	return &OFREPHandler{evalSvc: evalSvc}
}

// EvaluateSingle godoc
// @Summary Evaluate a single flag (OFREP)
// @Description OpenFeature Remote Evaluation Protocol endpoint for evaluating a single flag. Also available at the standard root path /ofrep/v1.
// @Tags ofrep
// @Accept json
// @Produce json
// @Param key path string true "Feature flag key"
// @Param request body dto.OFREPEvalRequest true "OFREP evaluation request with context"
// @Param X-Environment header string false "Environment override"
// @Param X-Tenant-Id header string false "Tenant ID fallback (used if not in context)"
// @Param X-Campus-Id header string false "Campus ID fallback (used if not in context)"
// @Param X-Program-Id header string false "Program ID fallback (used if not in context)"
// @Param X-Workspace header string false "Workspace key (defaults to default)"
// @Success 200 {object} dto.OFREPEvalResponse
// @Failure 400 {object} dto.OFREPErrorResponse
// @Failure 401 {object} dto.OFREPErrorResponse
// @Failure 404 {object} dto.OFREPErrorResponse
// @Failure 500 {object} dto.OFREPErrorResponse
// @Security BearerAuth
// @Security ApiKeyAuth
// @Router /ofrep/v1/evaluate/flags/{key} [post]
func (h *OFREPHandler) EvaluateSingle(c *gin.Context) {
	key := c.Param("key")
	if key == "" {
		c.JSON(http.StatusBadRequest, dto.OFREPErrorResponse{
			Key:          "",
			ErrorCode:    "PARSE_ERROR",
			ErrorDetails: "missing flag key in path",
		})
		return
	}

	evalContext, ok := bindOFREP(c, key)
	if !ok {
		return
	}

	evalReq := evaluation.Request{
		FeatureKey:  key,
		Context:     evalContext.Context,
		Environment: evalContext.Environment,
	}

	result := h.evalSvc.Evaluate(c.Request.Context(), evalReq, *evalContext)

	if result.Error != nil {
		httpStatus := http.StatusInternalServerError
		errorCode := "GENERAL"
		switch result.Error.Code {
		case "FEATURE_NOT_FOUND":
			httpStatus = http.StatusNotFound
			errorCode = "FLAG_NOT_FOUND"
		case "UNAUTHORIZED":
			httpStatus = http.StatusUnauthorized
		}
		c.JSON(httpStatus, dto.OFREPErrorResponse{
			Key:          key,
			ErrorCode:    errorCode,
			ErrorDetails: result.Error.Message,
		})
		return
	}

	c.JSON(http.StatusOK, dto.ToOFREPResponse(result))
}

// EvaluateBulk godoc
// @Summary Evaluate all flags in bulk (OFREP)
// @Description OpenFeature Remote Evaluation Protocol endpoint for bulk flag evaluation. Returns all enabled flags with ETag support. Also available at the standard root path /ofrep/v1.
// @Tags ofrep
// @Accept json
// @Produce json
// @Param request body dto.OFREPBulkRequest true "OFREP bulk evaluation request with context"
// @Param If-None-Match header string false "ETag for conditional request (returns 304 if unchanged)"
// @Param X-Environment header string false "Environment override"
// @Param X-Tenant-Id header string false "Tenant ID fallback (used if not in context)"
// @Param X-Campus-Id header string false "Campus ID fallback (used if not in context)"
// @Param X-Program-Id header string false "Program ID fallback (used if not in context)"
// @Param X-Workspace header string false "Workspace key (defaults to default)"
// @Success 200 {object} dto.OFREPBulkResponse
// @Failure 304 "Not Modified"
// @Failure 400 {object} dto.OFREPBulkErrorResponse
// @Security BearerAuth
// @Security ApiKeyAuth
// @Router /ofrep/v1/evaluate/flags [post]
func (h *OFREPHandler) EvaluateBulk(c *gin.Context) {
	evalContext, ok := bindOFREP(c, "")
	if !ok {
		return
	}
	results, err := h.evalSvc.EvaluateFlags(c.Request.Context(), *evalContext)
	if err != nil {
		slog.ErrorContext(c.Request.Context(), "evaluating OFREP flags", "error", err)
		c.JSON(http.StatusInternalServerError, dto.OFREPBulkErrorResponse{
			ErrorCode: "GENERAL", ErrorDetails: "could not list flags",
		})
		return
	}

	flags := make([]any, 0, len(results))
	cacheable := true
	for _, result := range results {
		if result.Error != nil {
			cacheable = false
			flags = append(flags, dto.OFREPErrorResponse{
				Key:          result.FeatureKey,
				ErrorCode:    "GENERAL",
				ErrorDetails: result.Error.Message,
			})
		} else {
			flags = append(flags, dto.ToOFREPResponse(result))
		}
	}

	data, err := json.Marshal(dto.OFREPBulkResponse{Flags: flags})
	if err != nil {
		c.JSON(http.StatusInternalServerError, dto.OFREPBulkErrorResponse{ErrorCode: "GENERAL", ErrorDetails: "could not encode flags"})
		return
	}
	if cacheable {
		etag := computeETag(data)
		c.Header("Cache-Control", "private, no-cache")
		c.Header("ETag", etag)
		if matchesETag(c.GetHeader("If-None-Match"), etag) {
			c.Status(http.StatusNotModified)
			return
		}
	} else {
		c.Header("Cache-Control", "no-store")
	}
	c.Data(http.StatusOK, "application/json; charset=utf-8", data)
}

// Decode only once. Auth profiles and feature input contracts can refer to
// properties of the original request outside of context.
func bindOFREP(c *gin.Context, key string) (*evaluation.EvalContext, bool) {
	reject := func(code, details string) (*evaluation.EvalContext, bool) {
		if key == "" {
			c.JSON(http.StatusBadRequest, dto.OFREPBulkErrorResponse{ErrorCode: code, ErrorDetails: details})
		} else {
			c.JSON(http.StatusBadRequest, dto.OFREPErrorResponse{Key: key, ErrorCode: code, ErrorDetails: details})
		}
		return nil, false
	}
	var raw map[string]any
	if err := bindJSON(c, &raw); err != nil {
		return reject("PARSE_ERROR", "invalid JSON request")
	}
	attrs, ok := raw["context"].(map[string]any)
	if !ok && raw["context"] != nil {
		return reject("INVALID_CONTEXT", "context must be an object")
	}
	if !validTargetingKey(attrs) {
		return reject("TARGETING_KEY_MISSING", "context.targetingKey is required")
	}
	mapped := mapOFREPContext(attrs)
	mergeHeaderFallbacks(c, mapped)
	if err := evaluation.ValidateContextIDs(mapped); err != nil {
		return reject("INVALID_CONTEXT", "Identifiers must be strings or safe numbers. Quote long identifiers.")
	}
	return &evaluation.EvalContext{
		Context:     mapped,
		Input:       buildExternalInput(c, raw),
		RequestID:   middleware.GetRequestID(c),
		Environment: resolveEnvironment(c, ""),
	}, true
}

func validTargetingKey(attrs map[string]any) bool {
	key, _ := attrs["targetingKey"].(string)
	return strings.TrimSpace(key) != ""
}

// Preserve explicit namespaces and fill missing scope IDs from the flat OFREP fields.
// User attributes may themselves contain objects, so these formats are not exclusive.
func mapOFREPContext(ctx map[string]any) map[string]any {
	result := map[string]any{}
	user := map[string]any{}
	for k, v := range ctx {
		if fields, ok := v.(map[string]any); ok {
			result[k] = maps.Clone(fields)
		}
	}
	if fields, ok := result["user"].(map[string]any); ok {
		user = fields
	}
	for k, v := range ctx {
		switch k {
		case "targetingKey", "tenantId", "campusId", "programId", "id":
			continue
		case "user", "tenant", "campus", "program":
			if _, nested := v.(map[string]any); nested {
				continue
			}
		}
		if _, exists := user[k]; !exists {
			user[k] = v
		}
	}
	result["user"] = user
	mergeFlatScopeIDs(result, ctx)
	return result
}

func mergeFlatScopeIDs(result, ctx map[string]any) {
	if value, ok := ctx["targetingKey"]; ok {
		mergeNamespaceID(result, "user", value)
	}
	if value, ok := ctx["tenantId"]; ok {
		mergeNamespaceID(result, "tenant", value)
	}
	if value, ok := ctx["campusId"]; ok {
		mergeNamespaceID(result, "campus", value)
	}
	if value, ok := ctx["programId"]; ok {
		mergeNamespaceID(result, "program", value)
	}
}

func computeETag(data []byte) string {
	sum := sha256.Sum256(data)
	return fmt.Sprintf(`"%x"`, sum)
}

func matchesETag(value, etag string) bool {
	for candidate := range strings.SplitSeq(value, ",") {
		if strings.TrimPrefix(strings.TrimSpace(candidate), "W/") == etag {
			return true
		}
	}
	return false
}
