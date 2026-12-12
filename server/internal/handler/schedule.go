package handler

import (
	"net/http"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/rendis/feature-evaluator/internal/domain/schedule"
	"github.com/rendis/feature-evaluator/internal/dto"
	"github.com/rendis/feature-evaluator/internal/server/middleware"
	"github.com/rendis/feature-evaluator/pkg/apierror"
)

// ScheduleHandler handles scheduled change endpoints.
type ScheduleHandler struct {
	svc *schedule.Service
}

// NewScheduleHandler creates a new ScheduleHandler.
func NewScheduleHandler(svc *schedule.Service) *ScheduleHandler {
	return &ScheduleHandler{svc: svc}
}

// Create godoc
// @Summary Create a scheduled change
// @Description Creates a new scheduled change for a feature to be applied at a future time
// @Tags schedules
// @Accept json
// @Produce json
// @Param key path string true "Feature key"
// @Param request body dto.CreateScheduleRequest true "Scheduled change payload"
// @Param X-Workspace header string false "Workspace key (defaults to default)"
// @Success 201 {object} schedule.ScheduledChange
// @Failure 400 {object} dto.ErrorResponse
// @Failure 404 {object} dto.ErrorResponse
// @Security BearerAuth
// @Security ApiKeyAuth
// @Router /admin/features/{key}/schedules [post]
func (h *ScheduleHandler) Create(c *gin.Context) {
	featureKey := c.Param("key")

	var req dto.CreateScheduleRequest
	if err := bindJSON(c, &req); err != nil {
		dto.RespondError(c, err)
		return
	}

	scheduledAt, err := time.Parse(time.RFC3339Nano, req.ScheduledAt)
	if err != nil {
		dto.RespondError(c, apierror.NewBadRequest("scheduledAt must include a time zone and use RFC3339", "error.invalidScheduledAt"))
		return
	}
	sc := &schedule.ScheduledChange{
		FeatureKey:  featureKey,
		ChangeType:  schedule.ChangeType(req.ChangeType),
		Payload:     req.Payload,
		ScheduledAt: scheduledAt.UTC(),
		CreatedBy:   middleware.GetUserEmail(c),
	}

	if err := h.svc.Create(c.Request.Context(), sc); err != nil {
		dto.RespondError(c, err)
		return
	}

	c.JSON(http.StatusCreated, sc)
}

// List godoc
// @Summary List scheduled changes
// @Description Returns all scheduled changes for a feature
// @Tags schedules
// @Produce json
// @Param key path string true "Feature key"
// @Param X-Workspace header string false "Workspace key (defaults to default)"
// @Success 200 {object} dto.DataResponse[[]schedule.ScheduledChange]
// @Failure 404 {object} dto.ErrorResponse
// @Security BearerAuth
// @Security ApiKeyAuth
// @Router /admin/features/{key}/schedules [get]
func (h *ScheduleHandler) List(c *gin.Context) {
	featureKey := c.Param("key")

	changes, err := h.svc.ListByFeature(c.Request.Context(), featureKey)
	if err != nil {
		dto.RespondError(c, err)
		return
	}

	c.JSON(http.StatusOK, gin.H{"data": changes})
}

// Cancel godoc
// @Summary Cancel a scheduled change
// @Description Cancels a pending scheduled change by its ID
// @Tags schedules
// @Produce json
// @Param id path string true "Schedule ID"
// @Param X-Workspace header string false "Workspace key (defaults to default)"
// @Success 200 {object} dto.MessageResponse
// @Failure 404 {object} dto.ErrorResponse
// @Security BearerAuth
// @Security ApiKeyAuth
// @Router /admin/schedules/{id} [delete]
func (h *ScheduleHandler) Cancel(c *gin.Context) {
	id := c.Param("id")

	if err := h.svc.Cancel(c.Request.Context(), id); err != nil {
		dto.RespondError(c, err)
		return
	}

	c.JSON(http.StatusOK, gin.H{"message": "schedule cancelled"})
}
