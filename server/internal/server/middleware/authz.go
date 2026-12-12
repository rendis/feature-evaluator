package middleware

import (
	"slices"

	"github.com/gin-gonic/gin"
	"github.com/rendis/feature-evaluator/internal/domain/member"
	"github.com/rendis/feature-evaluator/pkg/apierror"
)

// RequirePermission checks that the authenticated user has the required permission.
// Supports both JWT (role-based) and API key (permissions array) auth methods.
func RequirePermission(perm member.Permission) gin.HandlerFunc {
	return func(c *gin.Context) {
		if apiErr := CheckPermission(c, perm); apiErr != nil {
			apiErr.RequestID = GetRequestID(c)
			c.AbortWithStatusJSON(apiErr.HTTPStatus, apierror.ErrorResponse{Error: apiErr})
			return
		}
		c.Next()
	}
}

// CheckPermission applies the same access checks to optional operations
// within a route as RequirePermission applies at the route boundary.
func CheckPermission(c *gin.Context, perm member.Permission) *apierror.APIError {
	if GetAuthMethod(c) == AuthMethodAPIKey {
		if !slices.Contains(GetAPIKeyPermissions(c), string(perm)) {
			return apierror.NewForbidden("api key lacks required permission", "error.insufficientKeyPermission")
		}
		return nil
	}
	role := GetUserRole(c)
	if role == "" {
		return apierror.NewForbidden("no role assigned", "error.noRole")
	}
	if !member.HasPermission(role, perm) {
		return apierror.NewForbidden("insufficient permissions", "error.forbidden")
	}
	return nil
}
