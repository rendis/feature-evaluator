package handler

import (
	"net/http"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/rendis/feature-evaluator/internal/domain/apikey"
	"github.com/rendis/feature-evaluator/internal/domain/member"
	"github.com/rendis/feature-evaluator/internal/dto"
	"github.com/rendis/feature-evaluator/internal/server/middleware"
	"github.com/rendis/feature-evaluator/pkg/apierror"
)

// APIKeyHandler handles API key management endpoints.
type APIKeyHandler struct {
	svc *apikey.Service
}

// NewAPIKeyHandler creates a new APIKeyHandler.
func NewAPIKeyHandler(svc *apikey.Service) *APIKeyHandler {
	return &APIKeyHandler{svc: svc}
}

// Create godoc
// @Summary Create an API key
// @Description Generates a new API key and returns the plaintext secret (shown only once)
// @Tags api-keys
// @Accept json
// @Produce json
// @Param request body dto.CreateAPIKeyRequest true "API key details. Optional expiresAt uses RFC3339."
// @Param X-Workspace header string false "Workspace key (defaults to default)"
// @Success 201 {object} dto.APIKeyCreatedResponse
// @Failure 400 {object} dto.ErrorResponse
// @Security BearerAuth
// @Router /admin/api-keys [post]
func (h *APIKeyHandler) Create(c *gin.Context) {
	var req dto.CreateAPIKeyRequest
	if err := bindJSON(c, &req); err != nil {
		dto.RespondError(c, err)
		return
	}

	expiresAt, err := dto.ParseTimePtr(req.ExpiresAt)
	if err != nil || (req.ExpiresAt != nil && expiresAt == nil) {
		dto.RespondError(c, apierror.NewBadRequest("expiresAt must be an RFC3339 timestamp", "error.invalidExpiresAt"))
		return
	}
	if expiresAt != nil && !expiresAt.After(time.Now()) {
		dto.RespondError(c, apierror.NewBadRequest("expiresAt must be in the future", "error.invalidExpiresAt"))
		return
	}

	// Collect creator's permissions from their role.
	role := middleware.GetUserRole(c)
	createdByPermissions := permissionsToStrings(member.GetPermissions(role))

	plaintext, key, err := h.svc.GenerateKey(
		c.Request.Context(),
		req.Name,
		apikey.KeyType(req.Type),
		req.Permissions,
		req.Description,
		middleware.GetUserEmail(c),
		createdByPermissions,
		expiresAt,
	)
	if err != nil {
		dto.RespondError(c, err)
		return
	}

	c.JSON(http.StatusCreated, gin.H{
		"key":         plaintext,
		"id":          key.ID,
		"name":        key.Name,
		"prefix":      key.Prefix,
		"type":        key.Type,
		"description": key.Description,
		"permissions": key.Permissions,
		"createdBy":   key.CreatedBy,
		"createdAt":   key.CreatedAt,
		"expiresAt":   key.ExpiresAt,
	})
}

// Rotate godoc
// @Summary Rotate an API key
// @Description Replaces the secret of an active API key without extending its lifetime. Returns the new plaintext once.
// @Tags api-keys
// @Produce json
// @Param id path string true "API key ID"
// @Param X-Workspace header string false "Workspace key (defaults to default)"
// @Success 200 {object} dto.APIKeyCreatedResponse
// @Failure 400 {object} dto.ErrorResponse
// @Failure 404 {object} dto.ErrorResponse
// @Security BearerAuth
// @Router /admin/api-keys/{id}/rotate [put]
func (h *APIKeyHandler) Rotate(c *gin.Context) {
	id := c.Param("id")

	plaintext, key, err := h.svc.Rotate(c.Request.Context(), id)
	if err != nil {
		dto.RespondError(c, err)
		return
	}

	c.JSON(http.StatusOK, gin.H{
		"key":         plaintext,
		"id":          key.ID,
		"name":        key.Name,
		"prefix":      key.Prefix,
		"type":        key.Type,
		"description": key.Description,
		"permissions": key.Permissions,
		"createdBy":   key.CreatedBy,
		"createdAt":   key.CreatedAt,
		"expiresAt":   key.ExpiresAt,
	})
}

// List godoc
// @Summary List API keys
// @Description Returns all API keys (without secret hashes)
// @Tags api-keys
// @Produce json
// @Param X-Workspace header string false "Workspace key (defaults to default)"
// @Success 200 {object} dto.DataResponse[[]apikey.APIKey]
// @Failure 500 {object} dto.ErrorResponse
// @Security BearerAuth
// @Router /admin/api-keys [get]
func (h *APIKeyHandler) List(c *gin.Context) {
	keys, err := h.svc.List(c.Request.Context())
	if err != nil {
		dto.RespondError(c, err)
		return
	}

	c.JSON(http.StatusOK, gin.H{"data": keys})
}

// Revoke godoc
// @Summary Revoke an API key
// @Description Marks an API key as revoked so it can no longer be used
// @Tags api-keys
// @Produce json
// @Param id path string true "API key ID"
// @Param X-Workspace header string false "Workspace key (defaults to default)"
// @Success 200 {object} dto.MessageResponse
// @Failure 404 {object} dto.ErrorResponse
// @Security BearerAuth
// @Router /admin/api-keys/{id} [delete]
func (h *APIKeyHandler) Revoke(c *gin.Context) {
	id := c.Param("id")
	if err := h.svc.Revoke(c.Request.Context(), id); err != nil {
		dto.RespondError(c, err)
		return
	}

	c.JSON(http.StatusOK, gin.H{"message": "api key revoked"})
}

// permissionsToStrings converts a slice of Permission to a slice of string.
func permissionsToStrings(perms []member.Permission) []string {
	out := make([]string, len(perms))
	for i, p := range perms {
		out[i] = string(p)
	}
	return out
}
