package handler

import (
	"log/slog"
	"net/http"
	"strconv"

	"github.com/gin-gonic/gin"
	"github.com/rendis/feature-evaluator/internal/domain/changelog"
	"github.com/rendis/feature-evaluator/internal/domain/pack"
	"github.com/rendis/feature-evaluator/internal/domain/tier"
	"github.com/rendis/feature-evaluator/internal/dto"
	"github.com/rendis/feature-evaluator/internal/server/middleware"
	"github.com/rendis/feature-evaluator/pkg/apierror"
)

// PackHandler handles pack CRUD and activation endpoints.
type PackHandler struct {
	svc          *pack.Service
	changelogSvc *changelog.Service
}

// NewPackHandler creates a new PackHandler.
func NewPackHandler(svc *pack.Service, changelogSvc *changelog.Service) *PackHandler {
	return &PackHandler{svc: svc, changelogSvc: changelogSvc}
}

// buildTierRef resolves a tier ref for a pack's tier key.
func (h *PackHandler) buildTierRef(tierKey *string) *dto.TierRef {
	if tierKey == nil || *tierKey == "" {
		return nil
	}
	td := tier.FindByKey(*tierKey)
	if td == nil {
		return nil
	}
	ref := dto.ToTierRef(td)
	return &ref
}

func (h *PackHandler) detail(c *gin.Context, p *pack.Pack) dto.PackResponse {
	inherited, err := h.svc.InheritedFeatureKeys(c.Request.Context(), p)
	if err != nil {
		slog.Warn("resolving inherited pack features", "error", err, "requestId", middleware.GetRequestID(c))
	}
	response := dto.ToPackResponse(p, h.buildTierRef(p.TierKey), len(p.FeatureKeys)+len(inherited))
	response.InheritedFeatureKeys = inherited
	return response
}

// ListTiers returns the predefined tier catalog.
// @Summary List tiers
// @Tags packs
// @Produce json
// @Param X-Workspace header string false "Workspace key (defaults to default)"
// @Success 200 {object} dto.DataResponse[[]tier.Def]
// @Security BearerAuth
// @Security ApiKeyAuth
// @Router /admin/tiers [get]
func ListTiers(c *gin.Context) {
	c.JSON(http.StatusOK, gin.H{"data": tier.AllTiers})
}

func packPaging(c *gin.Context) (int, int) {
	if !c.Request.URL.Query().Has("page") && !c.Request.URL.Query().Has("pageSize") {
		return 0, 0
	}
	page, _ := strconv.Atoi(c.DefaultQuery("page", "1"))
	pageSize, _ := strconv.Atoi(c.DefaultQuery("pageSize", "20"))
	return max(1, page), pageSize
}

// List godoc
// @Summary      List packs
// @Description  Returns all matching packs unless page or pageSize is provided
// @Tags         packs
// @Produce      json
// @Param X-Workspace header string false "Workspace key (defaults to default)"
// @Param        search    query string false "Filter pack name or key"
// @Param        page      query int false "Page number (1-based)"
// @Param        pageSize  query int false "Items per page (1-100, defaults to 20 when paged)"
// @Success      200  {object}  dto.ListResponse[dto.PackResponse]
// @Failure      500  {object}  dto.ErrorResponse
// @Security     BearerAuth
// @Security     ApiKeyAuth
// @Router       /admin/packs [get]
func (h *PackHandler) List(c *gin.Context) {
	page, pageSize := packPaging(c)
	result, err := h.svc.ListPage(c.Request.Context(), c.Query("search"), page, pageSize)
	if err != nil {
		slog.Error("listing packs", "error", err, "requestId", middleware.GetRequestID(c))
		dto.RespondError(c, err)
		return
	}

	data := make([]dto.PackResponse, 0, len(result.Data))
	for i := range result.Data {
		item := &result.Data[i]
		data = append(data, dto.ToPackResponse(&item.Pack, h.buildTierRef(item.TierKey), item.ResolvedFeatureCount))
	}

	c.JSON(http.StatusOK, dto.ListResponse[dto.PackResponse]{
		Data: data,
		Pagination: dto.PaginationResponse{
			Page: result.Page, PageSize: result.PageSize,
			Total: int64(result.Total), TotalPages: result.TotalPages,
		},
	})
}

// Get godoc
// @Summary      Get pack
// @Description  Returns a single pack by key
// @Tags         packs
// @Produce      json
// @Param        key  path      string  true  "Pack key"
// @Param        X-Workspace header string false "Workspace key (defaults to default)"
// @Success      200  {object}  dto.PackResponse
// @Failure      404  {object}  dto.ErrorResponse
// @Security     BearerAuth
// @Security     ApiKeyAuth
// @Router       /admin/packs/{key} [get]
func (h *PackHandler) Get(c *gin.Context) {
	key := c.Param("key")
	p, err := h.svc.GetByKey(c.Request.Context(), key)
	if err != nil {
		dto.RespondError(c, err)
		return
	}

	c.JSON(http.StatusOK, h.detail(c, p))
}

// Create godoc
// @Summary      Create pack
// @Description  Creates a new feature pack
// @Tags         packs
// @Accept       json
// @Produce      json
// @Param        body  body      dto.CreatePackRequest  true  "Pack creation payload"
// @Param        X-Workspace header string false "Workspace key (defaults to default)"
// @Success      201   {object}  dto.PackResponse
// @Failure      400   {object}  dto.ErrorResponse
// @Failure      409   {object}  dto.ErrorResponse
// @Security     BearerAuth
// @Security     ApiKeyAuth
// @Router       /admin/packs [post]
func (h *PackHandler) Create(c *gin.Context) {
	var req dto.CreatePackRequest
	if err := bindJSON(c, &req); err != nil {
		dto.RespondError(c, err)
		return
	}

	if req.TierKey != nil && *req.TierKey != "" && !tier.ValidKey(*req.TierKey) {
		dto.RespondError(c, apierror.NewBadRequest("invalid tier key", "error.invalidTierKey"))
		return
	}

	featureKeys := req.FeatureKeys
	if featureKeys == nil {
		featureKeys = []string{}
	}

	trialUntil, err := dto.ParseTimePtr(req.TrialUntil)
	if err != nil {
		dto.RespondError(c, apierror.NewBadRequest(err.Error(), "error.invalidTrialUntil"))
		return
	}

	p := &pack.Pack{
		Key:          req.Key,
		Name:         req.Name,
		Description:  req.Description,
		FeatureKeys:  featureKeys,
		Enabled:      req.Enabled,
		Metadata:     req.Metadata,
		TierKey:      req.TierKey,
		InheritsFrom: req.InheritsFrom,
		TrialUntil:   trialUntil,
		CreatedBy:    middleware.GetUserEmail(c),
		UpdatedBy:    middleware.GetUserEmail(c),
	}

	if err := h.svc.Create(c.Request.Context(), p); err != nil {
		slog.Error("creating pack", "error", err, "requestId", middleware.GetRequestID(c))
		dto.RespondError(c, err)
		return
	}

	recordChange(c, h.changelogSvc, &changelog.ChangeEntry{
		EntityType: changelog.EntityPack,
		EntityKey:  p.Key,
		Action:     changelog.ActionCreate,
	})

	c.JSON(http.StatusCreated, h.detail(c, p))
}

// Update godoc
// @Summary      Update pack
// @Description  Updates an existing pack by key
// @Tags         packs
// @Accept       json
// @Produce      json
// @Param        key   path      string                 true  "Pack key"
// @Param        body  body      dto.UpdatePackRequest   true  "Pack update payload"
// @Param        X-Workspace header string false "Workspace key (defaults to default)"
// @Success      200   {object}  dto.PackResponse
// @Failure      400   {object}  dto.ErrorResponse
// @Failure      404   {object}  dto.ErrorResponse
// @Failure      409   {object}  dto.ErrorResponse "Pack changed since expectedUpdatedAt"
// @Security     BearerAuth
// @Security     ApiKeyAuth
// @Router       /admin/packs/{key} [put]
func (h *PackHandler) Update(c *gin.Context) {
	key := c.Param("key")
	var req dto.UpdatePackRequest
	if err := bindJSON(c, &req); err != nil {
		dto.RespondError(c, err)
		return
	}

	if req.TierKey != nil && *req.TierKey != "" && !tier.ValidKey(*req.TierKey) {
		dto.RespondError(c, apierror.NewBadRequest("invalid tier key", "error.invalidTierKey"))
		return
	}

	expected, err := dto.ParseExpectedVersion(req.ExpectedUpdatedAt)
	if err != nil {
		dto.RespondError(c, err)
		return
	}
	existing, err := h.svc.GetByKey(c.Request.Context(), key)
	if err != nil {
		dto.RespondError(c, err)
		return
	}

	featureKeys := req.FeatureKeys
	if featureKeys == nil {
		featureKeys = []string{}
	}

	trialUntil, err := dto.ParseTimePtr(req.TrialUntil)
	if err != nil {
		dto.RespondError(c, apierror.NewBadRequest(err.Error(), "error.invalidTrialUntil"))
		return
	}

	existing.Name = req.Name
	existing.Description = req.Description
	existing.FeatureKeys = featureKeys
	existing.Enabled = req.Enabled
	existing.Metadata = req.Metadata
	existing.TierKey = req.TierKey
	existing.InheritsFrom = req.InheritsFrom
	existing.TrialUntil = trialUntil
	existing.UpdatedBy = middleware.GetUserEmail(c)

	if err := h.svc.Update(c.Request.Context(), existing, expected); err != nil {
		slog.Error("updating pack", "error", err, "requestId", middleware.GetRequestID(c))
		dto.RespondError(c, err)
		return
	}

	recordChange(c, h.changelogSvc, &changelog.ChangeEntry{
		EntityType: changelog.EntityPack,
		EntityKey:  key,
		Action:     changelog.ActionUpdate,
	})

	c.JSON(http.StatusOK, h.detail(c, existing))
}

// Delete godoc
// @Summary      Delete pack
// @Description  Deletes a pack by key
// @Tags         packs
// @Produce      json
// @Param        key  path      string  true  "Pack key"
// @Param        X-Workspace header string false "Workspace key (defaults to default)"
// @Success      200  {object}  dto.MessageResponse
// @Failure      404  {object}  dto.ErrorResponse
// @Security     BearerAuth
// @Security     ApiKeyAuth
// @Router       /admin/packs/{key} [delete]
func (h *PackHandler) Delete(c *gin.Context) {
	key := c.Param("key")
	if err := h.svc.Delete(c.Request.Context(), key); err != nil {
		slog.Error("deleting pack", "error", err, "requestId", middleware.GetRequestID(c))
		dto.RespondError(c, err)
		return
	}

	recordChange(c, h.changelogSvc, &changelog.ChangeEntry{
		EntityType: changelog.EntityPack,
		EntityKey:  key,
		Action:     changelog.ActionDelete,
	})

	c.JSON(http.StatusOK, gin.H{"message": "pack deleted"})
}

// Toggle godoc
// @Summary      Toggle pack
// @Description  Enables or disables a pack by key
// @Tags         packs
// @Accept       json
// @Produce      json
// @Param        key   path      string                    true  "Pack key"
// @Param        body  body      dto.ToggleFeatureRequest   true  "Toggle payload"
// @Param        X-Workspace header string false "Workspace key (defaults to default)"
// @Success      200   {object}  dto.ToggleMessageResponse
// @Failure      400   {object}  dto.ErrorResponse
// @Failure      404   {object}  dto.ErrorResponse
// @Security     BearerAuth
// @Security     ApiKeyAuth
// @Router       /admin/packs/{key}/toggle [patch]
func (h *PackHandler) Toggle(c *gin.Context) {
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
		EntityType: changelog.EntityPack,
		EntityKey:  key,
		Action:     changelog.ActionToggle,
		FieldChanges: []changelog.FieldChange{
			{Field: "enabled", NewValue: req.Enabled},
		},
	})

	c.JSON(http.StatusOK, gin.H{"message": "pack toggled", "enabled": req.Enabled})
}

// Activate godoc
// @Summary      Activate pack
// @Description  Creates a pack activation for a target (tenant, campus, or program)
// @Tags         packs
// @Accept       json
// @Produce      json
// @Param        key   path      string                    true  "Pack key"
// @Param        body  body      dto.ActivatePackRequest    true  "Activation payload"
// @Param        X-Workspace header string false "Workspace key (defaults to default)"
// @Success      201   {object}  dto.ActivationResponse
// @Failure      400   {object}  dto.ErrorResponse
// @Failure      404   {object}  dto.ErrorResponse
// @Security     BearerAuth
// @Security     ApiKeyAuth
// @Failure      409   {object}  dto.ErrorResponse "An active assignment already exists for the target"
// @Router       /admin/packs/{key}/activate [post]
func (h *PackHandler) Activate(c *gin.Context) {
	key := c.Param("key")
	var req dto.ActivatePackRequest
	if err := bindJSON(c, &req); err != nil {
		dto.RespondError(c, err)
		return
	}

	expiresAt, err := dto.ParseTimePtr(req.ExpiresAt)
	if err != nil || (req.ExpiresAt != nil && expiresAt == nil) {
		dto.RespondError(c, apierror.NewBadRequest("expiresAt must be RFC3339", "error.invalidExpiresAt"))
		return
	}

	a := &pack.Activation{
		PackKey:     key,
		TargetType:  pack.TargetType(req.TargetType),
		TargetID:    req.TargetID,
		ActivatedBy: middleware.GetUserEmail(c),
		ExpiresAt:   expiresAt,
		Metadata:    req.Metadata,
	}

	if err := h.svc.Activate(c.Request.Context(), a); err != nil {
		slog.Error("activating pack", "error", err, "requestId", middleware.GetRequestID(c))
		dto.RespondError(c, err)
		return
	}

	// A history reader may not have packs.read. Correlate by assignment ID
	// without duplicating target identifiers or user-provided metadata.
	recordChange(c, h.changelogSvc, &changelog.ChangeEntry{
		EntityType: changelog.EntityPack, EntityKey: key, Action: changelog.ActionUpdate,
		FieldChanges: []changelog.FieldChange{{Field: "activation", NewValue: a.ID}},
	})
	c.JSON(http.StatusCreated, dto.ToActivationResponse(a))
}

// Deactivate godoc
// @Summary      Deactivate pack
// @Description  Removes a pack activation for a target. Pass expectedId to revoke only the displayed activation.
// @Tags         packs
// @Accept       json
// @Produce      json
// @Param        key   path      string                      true  "Pack key"
// @Param        body  body      dto.DeactivatePackRequest    true  "Deactivation payload"
// @Param        X-Workspace header string false "Workspace key (defaults to default)"
// @Success      200   {object}  dto.MessageResponse
// @Failure      400   {object}  dto.ErrorResponse
// @Failure      404   {object}  dto.ErrorResponse
// @Failure      409   {object}  dto.ErrorResponse "Activation no longer matches expectedId"
// @Security     BearerAuth
// @Security     ApiKeyAuth
// @Router       /admin/packs/{key}/activate [delete]
func (h *PackHandler) Deactivate(c *gin.Context) {
	key := c.Param("key")
	var req dto.DeactivatePackRequest
	if err := bindJSON(c, &req); err != nil {
		dto.RespondError(c, err)
		return
	}

	id, err := h.svc.Deactivate(c.Request.Context(), key, pack.TargetType(req.TargetType), req.TargetID, req.ExpectedID)
	if err != nil {
		slog.Error("deactivating pack", "error", err, "requestId", middleware.GetRequestID(c))
		dto.RespondError(c, err)
		return
	}

	recordChange(c, h.changelogSvc, &changelog.ChangeEntry{
		EntityType: changelog.EntityPack, EntityKey: key, Action: changelog.ActionUpdate,
		FieldChanges: []changelog.FieldChange{{Field: "activation", OldValue: id}},
	})
	c.JSON(http.StatusOK, gin.H{"message": "pack deactivated"})
}

// ListActivations godoc
// @Summary      List pack activations
// @Description  Includes expired activations. Returns all matches unless page or pageSize is provided.
// @Tags         packs
// @Produce      json
// @Param        key  path      string  true  "Pack key"
// @Param        X-Workspace header string false "Workspace key (defaults to default)"
// @Param        search   query string false "Case-insensitive substring of targetId"
// @Param        page     query int false "Page number (1-based)"
// @Param        pageSize query int false "Items per page (1-100, defaults to 20 when paged)"
// @Success      200  {object}  dto.ListResponse[dto.ActivationResponse]
// @Failure      404  {object}  dto.ErrorResponse
// @Security     BearerAuth
// @Security     ApiKeyAuth
// @Router       /admin/packs/{key}/activations [get]
func (h *PackHandler) ListActivations(c *gin.Context) {
	key := c.Param("key")
	page, pageSize := packPaging(c)
	result, err := h.svc.ListActivations(c.Request.Context(), key, c.Query("search"), page, pageSize)
	if err != nil {
		slog.Error("listing pack activations", "error", err, "requestId", middleware.GetRequestID(c))
		dto.RespondError(c, err)
		return
	}

	data := make([]dto.ActivationResponse, 0, len(result.Data))
	for i := range result.Data {
		data = append(data, dto.ToActivationResponse(&result.Data[i]))
	}

	c.JSON(http.StatusOK, dto.ListResponse[dto.ActivationResponse]{
		Data: data,
		Pagination: dto.PaginationResponse{
			Page: result.Page, PageSize: result.PageSize,
			Total: result.Total, TotalPages: result.TotalPages,
		},
	})
}

// ByTarget godoc
// @Summary      Get activations by target
// @Description  Returns all pack activations for a given target type and ID
// @Tags         packs
// @Produce      json
// @Param        type  query     string  true  "Target type (tenant, campus, program)"
// @Param        id    query     string  true  "Target ID"
// @Param        X-Workspace header string false "Workspace key (defaults to default)"
// @Success      200   {object}  dto.DataResponse[[]dto.ActivationResponse]
// @Failure      400   {object}  dto.ErrorResponse
// @Security     BearerAuth
// @Security     ApiKeyAuth
// @Router       /admin/packs/by-target [get]
func (h *PackHandler) ByTarget(c *gin.Context) {
	targetType := c.Query("type")
	targetID := c.Query("id")

	if !pack.ValidTargetType(targetType) {
		dto.RespondError(c, apierror.NewBadRequest("invalid target type", "error.invalidTargetType"))
		return
	}
	if targetID == "" {
		dto.RespondError(c, apierror.NewBadRequest("target ID is required", "error.targetIdRequired"))
		return
	}

	activations, err := h.svc.FindByTarget(c.Request.Context(), pack.TargetType(targetType), targetID)
	if err != nil {
		slog.Error("finding pack activations by target", "error", err, "requestId", middleware.GetRequestID(c))
		dto.RespondError(c, err)
		return
	}

	data := make([]dto.ActivationResponse, 0, len(activations))
	for i := range activations {
		data = append(data, dto.ToActivationResponse(&activations[i]))
	}

	c.JSON(http.StatusOK, gin.H{"data": data})
}
