package handler

import (
	"encoding/json"
	"log/slog"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/rendis/feature-evaluator/internal/domain/changelog"
	"github.com/rendis/feature-evaluator/internal/domain/feature"
	"github.com/rendis/feature-evaluator/internal/domain/pack"
	"github.com/rendis/feature-evaluator/internal/domain/tag"
	"github.com/rendis/feature-evaluator/internal/dto"
	"github.com/rendis/feature-evaluator/internal/server/middleware"
	"github.com/rendis/feature-evaluator/pkg/apierror"
)

const maxTagsPerFeature = 10

// FeatureHandler handles feature CRUD endpoints.
type FeatureHandler struct {
	svc          *feature.Service
	tagSvc       *tag.Service
	packSvc      *pack.Service
	changelogSvc *changelog.Service
}

// NewFeatureHandler creates a new FeatureHandler.
func NewFeatureHandler(svc *feature.Service, tagSvc *tag.Service, packSvc *pack.Service, changelogSvc *changelog.Service) *FeatureHandler {
	return &FeatureHandler{svc: svc, tagSvc: tagSvc, packSvc: packSvc, changelogSvc: changelogSvc}
}

// buildTagMap collects all unique tag keys from features, looks them up, and returns a map.
func (h *FeatureHandler) buildTagMap(c *gin.Context, features []feature.Feature) map[string]tag.Tag {
	keySet := make(map[string]struct{})
	for i := range features {
		for _, k := range features[i].Tags {
			keySet[k] = struct{}{}
		}
	}
	if len(keySet) == 0 {
		return nil
	}
	keys := make([]string, 0, len(keySet))
	for k := range keySet {
		keys = append(keys, k)
	}
	tags, err := h.tagSvc.FindByKeys(c.Request.Context(), keys)
	if err != nil {
		slog.Warn("fetching tags for enrichment", "error", err)
		return nil
	}
	m := make(map[string]tag.Tag, len(tags))
	for i := range tags {
		m[tags[i].Key] = tags[i]
	}
	return m
}

func (h *FeatureHandler) packReferences(c *gin.Context, flags []feature.Feature) map[string]pack.References {
	if h.packSvc == nil || len(flags) == 0 {
		return nil
	}
	ids := make([]string, len(flags))
	for i := range flags {
		ids[i] = flags[i].ID
	}
	refs, err := h.packSvc.ReferencesByFeature(c.Request.Context(), ids)
	if err != nil {
		slog.WarnContext(c.Request.Context(), "fetching pack references", "error", err)
		return nil
	}
	return refs
}

func (h *FeatureHandler) detailResponse(c *gin.Context, flag *feature.Feature) dto.FeatureDetailResponse {
	flags := []feature.Feature{*flag}
	return dto.ToFeatureDetailResponse(flag, h.buildTagMap(c, flags), h.packReferences(c, flags)[flag.ID])
}

func applyOptionalFeatureFields(
	existing *feature.Feature,
	req dto.UpdateFeatureRequest,
	payload map[string]json.RawMessage,
	activeFrom *time.Time,
	activeUntil *time.Time,
	trialUntil *time.Time,
) {
	applyOptionalPointerField(payload, "enabled", req.Enabled, func(value bool) {
		existing.Enabled = value
	})
	applyOptionalPointerField(payload, "evalCacheEnabled", req.EvalCacheEnabled, func(value bool) {
		existing.EvalCacheEnabled = value
	})
	applyOptionalPointerField(payload, "evalCacheTTLSeconds", req.EvalCacheTTLSeconds, func(value int) {
		existing.EvalCacheTTLSeconds = value
	})
	applyOptionalValueField(payload, "valueType", func() {
		existing.ValueType = feature.ValueType(req.ValueType)
	})
	applyOptionalValueField(payload, "defaultValue", func() {
		existing.DefaultValue = req.DefaultValue
	})
	applyOptionalValueField(payload, "activeFrom", func() {
		existing.ActiveFrom = activeFrom
	})
	applyOptionalValueField(payload, "activeUntil", func() {
		existing.ActiveUntil = activeUntil
	})
	applyOptionalValueField(payload, "environments", func() {
		existing.Environments = req.Environments
	})
	applyOptionalValueField(payload, "accessPolicy", func() {
		existing.AccessPolicy = feature.AccessPolicy(req.AccessPolicy)
	})
	applyOptionalValueField(payload, "authProfileKey", func() {
		if strings.TrimSpace(req.AuthProfileKey) != existing.AuthProfileKey {
			existing.AuthProfileID = ""
		}
		existing.AuthProfileKey = req.AuthProfileKey
	})
	applyOptionalValueField(payload, "inputContract", func() {
		existing.InputContract = toDomainInputContract(req.InputContract)
	})
	applyOptionalValueField(payload, "metadata", func() {
		existing.Metadata = req.Metadata
	})
	applyOptionalValueField(payload, "tags", func() {
		existing.Tags = req.Tags
	})
	applyOptionalValueField(payload, "trialUntil", func() {
		existing.TrialUntil = trialUntil
	})
	applyOptionalValueField(payload, "trialValue", func() {
		existing.TrialValue = req.TrialValue
	})
}

func applyOptionalValueField(payload map[string]json.RawMessage, key string, apply func()) {
	if _, ok := payload[key]; !ok {
		return
	}
	apply()
}

func applyOptionalPointerField[T any](payload map[string]json.RawMessage, key string, value *T, apply func(T)) {
	if value == nil {
		return
	}
	applyOptionalValueField(payload, key, func() {
		apply(*value)
	})
}

func toDomainInputContract(req dto.InputContractRequest) feature.InputContract {
	headers := make([]feature.InputHeader, 0, len(req.Headers))
	for _, header := range req.Headers {
		headers = append(headers, feature.InputHeader{
			HeaderName:    header.HeaderName,
			ExpressionKey: header.ExpressionKey,
			Label:         header.Label,
			Type:          feature.InputValueType(header.Type),
			Required:      header.Required,
			Description:   header.Description,
		})
	}
	return feature.InputContract{
		Headers:            headers,
		RequestBodyExample: req.RequestBodyExample,
	}
}

// List godoc
// @Summary List features
// @Description Returns a paginated list of features with optional filters
// @Tags features
// @Produce json
// @Param search query string false "Literal substring of the key or name"
// @Param sort query string false "Sort field"
// @Param order query string false "Sort order" default(desc) Enums(asc, desc)
// @Param view query string false "Response view mode" Enums(summary)
// @Param page query int false "Page number" default(1)
// @Param pageSize query int false "Items per page" default(20)
// @Param enabled query boolean false "Filter by enabled status"
// @Param valueType query string false "Filter by value type"
// @Param tags query []string false "Filter by tag keys" collectionFormat(multi)
// @Param environment query string false "Include features for this environment and features available in all environments"
// @Param X-Workspace header string false "Workspace key (defaults to default)"
// @Success 200 {object} dto.ListResponse[dto.FeatureSummaryResponse]
// @Failure 500 {object} dto.ErrorResponse
// @Security BearerAuth
// @Security ApiKeyAuth
// @Router /admin/features [get]
func (h *FeatureHandler) List(c *gin.Context) {
	params := feature.ListParams{
		Search:    c.Query("search"),
		SortBy:    c.Query("sort"),
		SortOrder: c.DefaultQuery("order", "desc"),
	}
	if c.Query("view") == string(feature.ListViewSummary) {
		params.View = feature.ListViewSummary
	}

	if page, err := strconv.Atoi(c.DefaultQuery("page", "1")); err == nil {
		params.Page = page
	}
	if ps, err := strconv.Atoi(c.DefaultQuery("pageSize", "20")); err == nil {
		params.PageSize = ps
	}
	if enabled := c.Query("enabled"); enabled != "" {
		b := enabled == "true"
		params.Enabled = &b
	}
	if vt := c.Query("valueType"); vt != "" {
		vtype := feature.ValueType(vt)
		params.ValueType = &vtype
	}
	if tags := c.QueryArray("tags"); len(tags) > 0 {
		params.Tags = tags
	}
	if env := c.Query("environment"); env != "" {
		params.Environment = env
	}

	result, err := h.svc.List(c.Request.Context(), params)
	if err != nil {
		slog.Error("listing features", "error", err, "requestId", middleware.GetRequestID(c))
		dto.RespondError(c, err)
		return
	}

	tagMap := h.buildTagMap(c, result.Data)
	if params.View == feature.ListViewSummary {
		data := make([]dto.FeatureSummaryResponse, 0, len(result.Data))
		for i := range result.Data {
			data = append(data, dto.ToFeatureSummaryResponse(&result.Data[i], tagMap))
		}

		c.JSON(http.StatusOK, dto.ListResponse[dto.FeatureSummaryResponse]{
			Data: data,
			Pagination: dto.PaginationResponse{
				Page:       result.Page,
				PageSize:   result.PageSize,
				Total:      result.Total,
				TotalPages: result.TotalPages,
			},
		})
		return
	}

	refs := h.packReferences(c, result.Data)
	data := make([]dto.FeatureResponse, 0, len(result.Data))
	for i := range result.Data {
		data = append(data, dto.ToFeatureResponse(&result.Data[i], tagMap, refs[result.Data[i].ID]))
	}

	c.JSON(http.StatusOK, dto.ListResponse[dto.FeatureResponse]{
		Data: data,
		Pagination: dto.PaginationResponse{
			Page:       result.Page,
			PageSize:   result.PageSize,
			Total:      result.Total,
			TotalPages: result.TotalPages,
		},
	})
}

// Get godoc
// @Summary Get feature detail
// @Description Returns a single feature with its rules, tags, packs, and tier references
// @Tags features
// @Produce json
// @Param key path string true "Feature key"
// @Param X-Workspace header string false "Workspace key (defaults to default)"
// @Success 200 {object} dto.FeatureDetailResponse
// @Failure 404 {object} dto.ErrorResponse
// @Security BearerAuth
// @Security ApiKeyAuth
// @Router /admin/features/{key} [get]
func (h *FeatureHandler) Get(c *gin.Context) {
	key := c.Param("key")
	f, err := h.svc.GetByKey(c.Request.Context(), key)
	if err != nil {
		dto.RespondError(c, err)
		return
	}

	c.JSON(http.StatusOK, h.detailResponse(c, f))
}

// Create godoc
// @Summary Create a feature
// @Description Creates a new feature flag with the given configuration
// @Tags features
// @Accept json
// @Produce json
// @Param request body dto.CreateFeatureRequest true "Feature creation payload"
// @Param X-Workspace header string false "Workspace key (defaults to default)"
// @Success 201 {object} dto.FeatureDetailResponse
// @Failure 400 {object} dto.ErrorResponse
// @Failure 409 {object} dto.ErrorResponse
// @Security BearerAuth
// @Security ApiKeyAuth
// @Router /admin/features [post]
func (h *FeatureHandler) Create(c *gin.Context) {
	var req dto.CreateFeatureRequest
	if err := bindJSON(c, &req); err != nil {
		dto.RespondError(c, err)
		return
	}

	activeFrom, err := dto.ParseTimePtr(req.ActiveFrom)
	if err != nil {
		dto.RespondError(c, apierror.NewBadRequest(err.Error(), "error.invalidActiveFrom"))
		return
	}
	activeUntil, err := dto.ParseTimePtr(req.ActiveUntil)
	if err != nil {
		dto.RespondError(c, apierror.NewBadRequest(err.Error(), "error.invalidActiveUntil"))
		return
	}

	if len(req.Tags) > maxTagsPerFeature {
		dto.RespondError(c, apierror.NewBadRequest("a feature can have at most 10 tags", "error.tooManyTags"))
		return
	}

	trialUntil, err := dto.ParseTimePtr(req.TrialUntil)
	if err != nil {
		dto.RespondError(c, apierror.NewBadRequest(err.Error(), "error.invalidTrialUntil"))
		return
	}

	f := &feature.Feature{
		Key:                 req.Key,
		Name:                req.Name,
		Description:         req.Description,
		Enabled:             req.Enabled,
		EvalCacheEnabled:    req.EvalCacheEnabled,
		EvalCacheTTLSeconds: req.EvalCacheTTLSeconds,
		ValueType:           feature.ValueType(req.ValueType),
		DefaultValue:        req.DefaultValue,
		ActiveFrom:          activeFrom,
		ActiveUntil:         activeUntil,
		Environments:        req.Environments,
		AccessPolicy:        feature.AccessPolicy(req.AccessPolicy),
		AuthProfileKey:      req.AuthProfileKey,
		InputContract:       toDomainInputContract(req.InputContract),
		Metadata:            req.Metadata,
		Tags:                req.Tags,
		TrialUntil:          trialUntil,
		TrialValue:          req.TrialValue,
		CreatedBy:           middleware.GetUserEmail(c),
		UpdatedBy:           middleware.GetUserEmail(c),
	}

	if err := h.svc.Create(c.Request.Context(), f); err != nil {
		slog.Error("creating feature", "error", err, "requestId", middleware.GetRequestID(c))
		dto.RespondError(c, err)
		return
	}

	recordChange(c, h.changelogSvc, &changelog.ChangeEntry{
		EntityType: changelog.EntityFeature,
		EntityKey:  f.Key,
		Action:     changelog.ActionCreate,
	})

	c.JSON(http.StatusCreated, h.detailResponse(c, f))
}

// Update godoc
// @Summary Update a feature
// @Description Updates an existing feature flag. Pass its last updatedAt as expectedUpdatedAt to reject stale edits.
// @Tags features
// @Accept json
// @Produce json
// @Param key path string true "Feature key"
// @Param request body dto.UpdateFeatureRequest true "Feature update payload"
// @Param X-Workspace header string false "Workspace key (defaults to default)"
// @Success 200 {object} dto.FeatureDetailResponse
// @Failure 400 {object} dto.ErrorResponse
// @Failure 404 {object} dto.ErrorResponse
// @Failure 409 {object} dto.ErrorResponse "Feature changed since expectedUpdatedAt"
// @Security BearerAuth
// @Security ApiKeyAuth
// @Router /admin/features/{key} [put]
func (h *FeatureHandler) Update(c *gin.Context) {
	key := c.Param("key")
	var req dto.UpdateFeatureRequest
	var payload map[string]json.RawMessage
	if err := bindJSON(c, &req, &payload); err != nil {
		dto.RespondError(c, err)
		return
	}
	expected, err := dto.ParseExpectedUpdatedAt(req.ExpectedUpdatedAt)
	if err != nil {
		dto.RespondError(c, err)
		return
	}

	existing, err := h.svc.GetByKey(c.Request.Context(), key)
	if err != nil {
		dto.RespondError(c, err)
		return
	}
	if !expected.IsZero() && !existing.UpdatedAt.Equal(expected) {
		dto.RespondError(c, apierror.NewConflict("feature changed since it was loaded", "error.featureConflict"))
		return
	}

	activeFrom, err := dto.ParseTimePtr(req.ActiveFrom)
	if err != nil {
		dto.RespondError(c, apierror.NewBadRequest(err.Error(), "error.invalidActiveFrom"))
		return
	}
	activeUntil, err := dto.ParseTimePtr(req.ActiveUntil)
	if err != nil {
		dto.RespondError(c, apierror.NewBadRequest(err.Error(), "error.invalidActiveUntil"))
		return
	}

	if len(req.Tags) > maxTagsPerFeature {
		dto.RespondError(c, apierror.NewBadRequest("a feature can have at most 10 tags", "error.tooManyTags"))
		return
	}

	trialUntil, err := dto.ParseTimePtr(req.TrialUntil)
	if err != nil {
		dto.RespondError(c, apierror.NewBadRequest(err.Error(), "error.invalidTrialUntil"))
		return
	}

	// Snapshot for diff before mutation.
	oldSnapshot := *existing

	existing.Name = req.Name
	existing.Description = req.Description
	applyOptionalFeatureFields(existing, req, payload, activeFrom, activeUntil, trialUntil)
	existing.UpdatedBy = middleware.GetUserEmail(c)

	if err := h.svc.Update(c.Request.Context(), existing); err != nil {
		slog.Error("updating feature", "error", err, "requestId", middleware.GetRequestID(c))
		dto.RespondError(c, err)
		return
	}

	recordChange(c, h.changelogSvc, &changelog.ChangeEntry{
		EntityType:   changelog.EntityFeature,
		EntityKey:    existing.Key,
		Action:       changelog.ActionUpdate,
		FieldChanges: changelog.ComputeDiff(oldSnapshot, *existing),
	})

	c.JSON(http.StatusOK, h.detailResponse(c, existing))
}

// Delete godoc
// @Summary Delete a feature
// @Description Permanently removes a feature flag and all its rules
// @Tags features
// @Produce json
// @Param key path string true "Feature key"
// @Param X-Workspace header string false "Workspace key (defaults to default)"
// @Success 200 {object} dto.MessageResponse
// @Failure 404 {object} dto.ErrorResponse
// @Security BearerAuth
// @Security ApiKeyAuth
// @Router /admin/features/{key} [delete]
func (h *FeatureHandler) Delete(c *gin.Context) {
	key := c.Param("key")
	if err := h.svc.Delete(c.Request.Context(), key); err != nil {
		dto.RespondError(c, err)
		return
	}

	recordChange(c, h.changelogSvc, &changelog.ChangeEntry{
		EntityType: changelog.EntityFeature,
		EntityKey:  key,
		Action:     changelog.ActionDelete,
	})

	c.JSON(http.StatusOK, gin.H{"message": "feature deleted"})
}

// ListEnvironments godoc
// @Summary List environments
// @Description Returns the static list of valid environments
// @Tags features
// @Produce json
// @Param X-Workspace header string false "Workspace key (defaults to default)"
// @Success 200 {array} string
// @Security BearerAuth
// @Security ApiKeyAuth
// @Router /admin/environments [get]
func (h *FeatureHandler) ListEnvironments(c *gin.Context) {
	c.JSON(http.StatusOK, feature.AllEnvironments())
}

// Toggle godoc
// @Summary Toggle a feature
// @Description Enables or disables a feature flag
// @Tags features
// @Accept json
// @Produce json
// @Param key path string true "Feature key"
// @Param request body dto.ToggleFeatureRequest true "Toggle payload with enabled flag"
// @Param X-Workspace header string false "Workspace key (defaults to default)"
// @Success 200 {object} dto.ToggleMessageResponse
// @Failure 400 {object} dto.ErrorResponse
// @Failure 404 {object} dto.ErrorResponse
// @Security BearerAuth
// @Security ApiKeyAuth
// @Router /admin/features/{key}/toggle [patch]
func (h *FeatureHandler) Toggle(c *gin.Context) {
	key := c.Param("key")
	var req dto.ToggleFeatureRequest
	if err := bindJSON(c, &req); err != nil {
		dto.RespondError(c, err)
		return
	}

	if err := h.svc.Toggle(c.Request.Context(), key, req.Enabled, middleware.GetUserEmail(c)); err != nil {
		dto.RespondError(c, err)
		return
	}

	recordChange(c, h.changelogSvc, &changelog.ChangeEntry{
		EntityType: changelog.EntityFeature,
		EntityKey:  key,
		Action:     changelog.ActionToggle,
		FieldChanges: []changelog.FieldChange{
			{Field: "enabled", NewValue: req.Enabled},
		},
	})

	c.JSON(http.StatusOK, gin.H{"message": "feature toggled", "enabled": req.Enabled})
}
