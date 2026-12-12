package handler

import (
	"context"
	"errors"
	"net/http"
	"strconv"

	"github.com/gin-gonic/gin"
	"github.com/rendis/feature-evaluator/internal/domain/member"
	"github.com/rendis/feature-evaluator/internal/domain/workspace"
	"github.com/rendis/feature-evaluator/internal/dto"
	"github.com/rendis/feature-evaluator/internal/server/middleware"
	"github.com/rendis/feature-evaluator/pkg/apierror"
)

// WorkspaceHandler handles workspace CRUD endpoints.
type WorkspaceHandler struct {
	svc       *workspace.Service
	memberSvc *member.Service
	tx        workspaceTransactor
}

type workspaceTransactor interface {
	WithinTx(context.Context, func(context.Context) error) error
}

// NewWorkspaceHandler creates a new WorkspaceHandler.
func NewWorkspaceHandler(svc *workspace.Service, memberSvc *member.Service, tx workspaceTransactor) *WorkspaceHandler {
	return &WorkspaceHandler{svc: svc, memberSvc: memberSvc, tx: tx}
}

type WorkspaceListResponse struct {
	Data         []workspace.Workspace `json:"data"`
	CanBootstrap bool                  `json:"canBootstrap"`
}

// List godoc
// @Summary List workspaces
// @Description Returns the caller's workspaces and eligible onboarding workspaces without assigning roles
// @Tags workspaces
// @Produce json
// @Param includeArchived query bool false "Include archived workspaces (default false)"
// @Success 200 {object} handler.WorkspaceListResponse
// @Failure 500 {object} dto.ErrorResponse
// @Security BearerAuth
// @Router /admin/workspaces [get]
func (h *WorkspaceHandler) List(c *gin.Context) {
	includeArchived, _ := strconv.ParseBool(c.DefaultQuery("includeArchived", "false"))
	ctx := c.Request.Context()
	devRole := middleware.GetUserRole(c)
	var workspaces []workspace.Workspace
	var err error
	if devRole != "" {
		workspaces, err = h.svc.List(ctx, includeArchived)
		for i := range workspaces {
			workspaces[i].MembershipRole = string(devRole)
		}
	} else {
		workspaces, err = h.svc.ListAccessible(ctx, middleware.GetUserEmail(c), includeArchived)
	}
	if err != nil {
		dto.RespondError(c, err)
		return
	}
	response := WorkspaceListResponse{Data: workspaces, CanBootstrap: devRole == member.RoleOwner}
	if len(workspaces) == 0 && devRole == "" {
		response.CanBootstrap, err = h.svc.IsEmpty(ctx, false)
		if err != nil {
			dto.RespondError(c, err)
			return
		}
	}
	c.JSON(http.StatusOK, response)
}

// Get godoc
// @Summary Get a workspace
// @Description Returns a single workspace by key
// @Tags workspaces
// @Produce json
// @Param key path string true "Workspace key"
// @Success 200 {object} workspace.Workspace
// @Failure 404 {object} dto.ErrorResponse
// @Security BearerAuth
// @Router /admin/workspaces/{key} [get]
func (h *WorkspaceHandler) Get(c *gin.Context) {
	key := c.Param("key")
	ws, err := h.getAccessible(c.Request.Context(), c, key)
	if err != nil {
		dto.RespondError(c, err)
		return
	}
	c.JSON(http.StatusOK, ws)
}

// Create godoc
// @Summary Create a workspace
// @Description Creates a new workspace and assigns its creator as owner in the same transaction
// @Tags workspaces
// @Accept json
// @Produce json
// @Param request body dto.CreateWorkspaceRequest true "Workspace definition"
// @Param X-Workspace header string false "Workspace key (defaults to default)"
// @Success 201 {object} workspace.Workspace
// @Failure 400 {object} dto.ErrorResponse
// @Security BearerAuth
// @Router /admin/workspaces [post]
func (h *WorkspaceHandler) Create(c *gin.Context) {
	var req dto.CreateWorkspaceRequest
	if err := bindJSON(c, &req); err != nil {
		dto.RespondError(c, err)
		return
	}
	ws := &workspace.Workspace{
		Key:         req.Key,
		Name:        req.Name,
		Description: req.Description,
		CreatedBy:   middleware.GetUserEmail(c),
	}
	if err := h.tx.WithinTx(c.Request.Context(), func(ctx context.Context) error {
		if err := h.authorizeCreate(ctx, c); err != nil {
			return err
		}
		if err := h.svc.Create(ctx, ws); err != nil {
			return err
		}
		_, err := h.memberSvc.ClaimOwnership(workspace.WithKey(ctx, ws.Key), ws.CreatedBy, ws.CreatedBy)
		return err
	}); err != nil {
		dto.RespondError(c, err)
		return
	}
	ws.MembershipRole = string(member.RoleOwner)
	c.JSON(http.StatusCreated, ws)
}

// Update godoc
// @Summary Update a workspace
// @Description Updates a workspace's name and description by key
// @Tags workspaces
// @Accept json
// @Produce json
// @Param key path string true "Workspace key"
// @Param request body dto.UpdateWorkspaceRequest true "Updated workspace fields"
// @Success 200 {object} workspace.Workspace
// @Failure 400 {object} dto.ErrorResponse
// @Failure 404 {object} dto.ErrorResponse
// @Security BearerAuth
// @Failure 409 {object} dto.ErrorResponse "Workspace changed since expectedUpdatedAt"
// @Router /admin/workspaces/{key} [put]
func (h *WorkspaceHandler) Update(c *gin.Context) {
	key := c.Param("key")
	var req dto.UpdateWorkspaceRequest
	if err := bindJSON(c, &req); err != nil {
		dto.RespondError(c, err)
		return
	}
	ws, err := h.authorizeTarget(c.Request.Context(), c, key, false)
	if err != nil {
		dto.RespondError(c, err)
		return
	}
	expected, err := dto.ParseExpectedVersion(req.ExpectedUpdatedAt)
	if err != nil {
		dto.RespondError(c, err)
		return
	}
	ws.Name = req.Name
	ws.Description = req.Description
	if err := h.svc.Update(c.Request.Context(), ws, expected); err != nil {
		dto.RespondError(c, err)
		return
	}
	c.JSON(http.StatusOK, ws)
}

// Archive godoc
// @Summary Archive a workspace
// @Description Archives a workspace by key, making it inactive
// @Tags workspaces
// @Produce json
// @Param key path string true "Workspace key"
// @Success 200 {object} dto.MessageResponse
// @Failure 404 {object} dto.ErrorResponse
// @Security BearerAuth
// @Router /admin/workspaces/{key}/archive [post]
func (h *WorkspaceHandler) Archive(c *gin.Context) {
	key := c.Param("key")
	ctx := c.Request.Context()
	if _, err := h.authorizeTarget(ctx, c, key, false); err != nil {
		dto.RespondError(c, err)
		return
	}
	if err := h.svc.Archive(ctx, key, middleware.GetUserEmail(c)); err != nil {
		dto.RespondError(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"message": "workspace archived"})
}

// Restore godoc
// @Summary Restore a workspace
// @Description Restores an archived workspace by key
// @Tags workspaces
// @Produce json
// @Param key path string true "Workspace key"
// @Success 200 {object} dto.MessageResponse
// @Failure 404 {object} dto.ErrorResponse
// @Security BearerAuth
// @Router /admin/workspaces/{key}/restore [post]
func (h *WorkspaceHandler) Restore(c *gin.Context) {
	key := c.Param("key")
	if err := h.tx.WithinTx(c.Request.Context(), func(ctx context.Context) error {
		ws, err := h.authorizeTarget(ctx, c, key, true)
		if err != nil {
			return err
		}
		if ws.BootstrapAvailable {
			if _, err := h.memberSvc.ClaimOwnership(workspace.WithKey(ctx, key), middleware.GetUserEmail(c), ""); err != nil {
				return err
			}
		}
		return h.svc.Restore(ctx, key)
	}); err != nil {
		dto.RespondError(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"message": "workspace restored"})
}

// Delete godoc
// @Summary Delete a workspace
// @Description Archives a workspace for backwards compatibility (same as Archive)
// @Tags workspaces
// @Produce json
// @Param key path string true "Workspace key"
// @Success 200 {object} dto.MessageResponse
// @Failure 404 {object} dto.ErrorResponse
// @Security BearerAuth
// @Router /admin/workspaces/{key} [delete]
func (h *WorkspaceHandler) Delete(c *gin.Context) {
	h.Archive(c)
}

func (h *WorkspaceHandler) getAccessible(ctx context.Context, c *gin.Context, key string) (*workspace.Workspace, error) {
	if role := middleware.GetUserRole(c); role != "" {
		ws, err := h.svc.GetByKey(ctx, key)
		if err == nil {
			ws.MembershipRole = string(role)
		}
		return ws, err
	}
	return h.svc.GetAccessible(ctx, middleware.GetUserEmail(c), key)
}

func (h *WorkspaceHandler) authorizeTarget(ctx context.Context, c *gin.Context, key string, allowBootstrap bool) (*workspace.Workspace, error) {
	ws, err := h.getAccessible(ctx, c, key)
	if err != nil {
		return nil, err
	}
	if ws.MembershipRole == string(member.RoleOwner) || (allowBootstrap && ws.BootstrapAvailable) {
		return ws, nil
	}
	return nil, workspaceOwnerRequired()
}

func (h *WorkspaceHandler) authorizeCreate(ctx context.Context, c *gin.Context) error {
	if role := middleware.GetUserRole(c); role != "" {
		if role == member.RoleOwner {
			return nil
		}
		return workspaceOwnerRequired()
	}
	ws, err := h.getAccessible(ctx, c, middleware.GetWorkspaceKey(c))
	if err == nil {
		if !ws.IsArchived() && ws.MembershipRole == string(member.RoleOwner) {
			return nil
		}
		return workspaceOwnerRequired()
	}
	var apiErr *apierror.APIError
	if !errors.As(err, &apiErr) || apiErr.Code != apierror.CodeNotFound {
		return err
	}
	empty, err := h.svc.IsEmpty(ctx, true)
	if err != nil {
		return err
	}
	if !empty {
		return workspaceOwnerRequired()
	}
	return nil
}

func workspaceOwnerRequired() error {
	return apierror.NewForbidden("workspace owner role is required", "error.insufficientPermissions")
}
