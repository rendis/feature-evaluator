package handler

import (
	"net/http"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/rendis/feature-evaluator/internal/domain/securitypolicy"
	"github.com/rendis/feature-evaluator/internal/dto"
	"github.com/rendis/feature-evaluator/internal/server/middleware"
)

// SecurityPolicyHandler handles the global security policy endpoints.
type SecurityPolicyHandler struct {
	svc *securitypolicy.Service
}

// NewSecurityPolicyHandler creates a new SecurityPolicyHandler.
func NewSecurityPolicyHandler(svc *securitypolicy.Service) *SecurityPolicyHandler {
	return &SecurityPolicyHandler{svc: svc}
}

// Get godoc
// @Summary Get global security policy
// @Description Returns inherited, managed, and effective security policy values
// @Tags security-policy
// @Produce json
// @Param X-Workspace header string false "Workspace key (defaults to default)"
// @Success 200 {object} dto.SecurityPolicyResponse
// @Failure 403 {object} dto.ErrorResponse
// @Failure 500 {object} dto.ErrorResponse
// @Security BearerAuth
// @Router /admin/system/security-policy [get]
func (h *SecurityPolicyHandler) Get(c *gin.Context) {
	// An editor reloading after a conflict may reach a different replica before its next poll.
	if err := h.svc.Load(c.Request.Context()); err != nil {
		dto.RespondError(c, err)
		return
	}
	c.JSON(http.StatusOK, toSecurityPolicyResponse(h.svc.Snapshot()))
}

// Update godoc
// @Summary Update global security policy
// @Description Replaces the app-managed origins. Set expectedUpdatedAt to the last updatedAt, or 0001-01-01T00:00:00Z for create-only. Omit for an unconditional write.
// @Tags security-policy
// @Accept json
// @Produce json
// @Param request body dto.UpdateSecurityPolicyRequest true "Security policy payload"
// @Param X-Workspace header string false "Workspace key (defaults to default)"
// @Success 200 {object} dto.SecurityPolicyResponse
// @Failure 400 {object} dto.ErrorResponse
// @Failure 403 {object} dto.ErrorResponse
// @Failure 409 {object} dto.ErrorResponse "Security policy changed since expectedUpdatedAt"
// @Failure 500 {object} dto.ErrorResponse
// @Security BearerAuth
// @Router /admin/system/security-policy [put]
func (h *SecurityPolicyHandler) Update(c *gin.Context) {
	var req dto.UpdateSecurityPolicyRequest
	if err := bindJSON(c, &req); err != nil {
		dto.RespondError(c, err)
		return
	}

	expected, err := expectedSecurityPolicyVersion(req.ExpectedUpdatedAt)
	if err != nil {
		dto.RespondError(c, err)
		return
	}

	snapshot, err := h.svc.Update(c.Request.Context(), securitypolicy.ManagedPolicy{
		CORSOrigins: req.CORSOrigins,
		UpdatedBy:   middleware.GetUserEmail(c),
	}, expected)
	if err != nil {
		dto.RespondError(c, err)
		return
	}

	c.JSON(http.StatusOK, toSecurityPolicyResponse(snapshot))
}

func expectedSecurityPolicyVersion(raw *string) (*time.Time, error) {
	if raw != nil && *raw == "0001-01-01T00:00:00Z" {
		return &time.Time{}, nil
	}
	return dto.ParseExpectedVersion(raw)
}

func toSecurityPolicyResponse(snapshot securitypolicy.Snapshot) dto.SecurityPolicyResponse {
	response := dto.SecurityPolicyResponse{
		CORSOrigins: dto.SecurityPolicyListResponse{
			Managed:   nonNilStrings(snapshot.CORSOrigins.Managed),
			Inherited: nonNilStrings(snapshot.CORSOrigins.Inherited),
			Effective: nonNilStrings(snapshot.CORSOrigins.Effective),
		},
		UpdatedBy: snapshot.UpdatedBy,
	}
	if !snapshot.UpdatedAt.IsZero() {
		formatted := snapshot.UpdatedAt.UTC().Format(time.RFC3339Nano)
		response.UpdatedAt = &formatted
	}

	return response
}

func nonNilStrings(values []string) []string {
	if values == nil {
		return []string{}
	}

	return values
}
