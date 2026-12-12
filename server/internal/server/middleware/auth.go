package middleware

import (
	"context"
	"errors"
	"log/slog"
	"net/mail"
	"strings"

	"github.com/gin-gonic/gin"
	"github.com/rendis/feature-evaluator/internal/config"
	"github.com/rendis/feature-evaluator/internal/domain/apikey"
	"github.com/rendis/feature-evaluator/internal/domain/background"
	"github.com/rendis/feature-evaluator/internal/domain/member"
	"github.com/rendis/feature-evaluator/pkg/apierror"
)

// Context keys for auth information.
const (
	CtxUserEmail = "userEmail"
	CtxUserRole  = "userRole"

	CtxAuthMethod = "authMethod"

	CtxAPIKeyPermissions = "apiKeyPermissions"
)

// Auth method values.
const (
	AuthMethodJWT    = "jwt"
	AuthMethodAPIKey = "apikey"
)

// The identity used for workspace membership must have a usable email.
// A provider may omit email_verified, but an explicit negative claim is binding.
func workspaceIdentity(c *gin.Context, validator *JWTValidator, token string) *JWTClaims {
	claims, err := validator.ValidateContext(c.Request.Context(), token)
	if err == nil {
		email, parseErr := mail.ParseAddress(claims.Email)
		if parseErr == nil && email.Address == claims.Email && (claims.EmailVerified == nil || *claims.EmailVerified) {
			return claims
		}
	}
	apiErr := apierror.NewUnauthorized("invalid bearer token or workspace identity", "error.invalidToken")
	apiErr.RequestID = GetRequestID(c)
	c.AbortWithStatusJSON(apiErr.HTTPStatus, apierror.ErrorResponse{Error: apiErr})
	return nil
}

func developmentIdentity(c *gin.Context, cfg config.AuthConfig) {
	c.Set(CtxUserEmail, cfg.DevUserEmail)
	c.Set(CtxUserRole, member.Role(cfg.DevUserRole))
	c.Set(CtxAuthMethod, AuthMethodJWT)
	c.Next()
}

// AdminAuth validates authentication for admin endpoints.
// Accepts either Bearer JWT token or X-Api-Key header (admin keys only).
// JWT path: validates token, looks up member, sets role.
// API key path: validates key, checks type==admin, sets permissions context.
func AdminAuth(cfg config.AuthConfig, memberSvc *member.Service, jwtValidator *JWTValidator, apiKeySvc *apikey.Service) gin.HandlerFunc {
	return workspaceAuth(cfg, memberSvc, jwtValidator, apiKeySvc, true)
}

// ConversionAuth requires existing workspace membership or an admin API key.
// Recording an event must never claim ownership of an empty workspace.
func ConversionAuth(cfg config.AuthConfig, memberSvc *member.Service, jwtValidator *JWTValidator, apiKeySvc *apikey.Service) gin.HandlerFunc {
	return workspaceAuth(cfg, memberSvc, jwtValidator, apiKeySvc, false)
}

func workspaceAuth(cfg config.AuthConfig, memberSvc *member.Service, jwtValidator *JWTValidator, apiKeySvc *apikey.Service, allowClaim bool) gin.HandlerFunc {
	return func(c *gin.Context) {
		if cfg.Disabled {
			developmentIdentity(c, cfg)
			return
		}

		authHeader := c.GetHeader("Authorization")
		apiKeyHeader := c.GetHeader("X-Api-Key")

		// JWT path.
		if authHeader != "" && strings.HasPrefix(authHeader, "Bearer ") {
			token := strings.TrimPrefix(authHeader, "Bearer ")
			claims := workspaceIdentity(c, jwtValidator, token)
			if claims == nil {
				return
			}

			m := lookupMember(c, memberSvc, claims.Email, claims.Name, allowClaim)
			if m == nil {
				return
			}

			c.Set(CtxUserEmail, m.Email)
			c.Set(CtxUserRole, m.Role)

			c.Set(CtxAuthMethod, AuthMethodJWT)

			c.Next()
			return
		}

		// API key path.
		if apiKeyHeader != "" {
			key, err := apiKeySvc.Validate(c.Request.Context(), apiKeyHeader)
			if err != nil {
				slog.Warn("admin API key validation failed", "error", err)
				apiErr := apierror.NewUnauthorized("invalid api key", "error.invalidApiKey")
				apiErr.RequestID = GetRequestID(c)
				c.AbortWithStatusJSON(apiErr.HTTPStatus, apierror.ErrorResponse{Error: apiErr})
				return
			}

			if key.Type != apikey.KeyTypeAdmin {
				//nolint:gosec // Structured logging here records validated API-key metadata, not executable input.
				slog.Warn("eval key used on admin endpoint", "keyID", key.ID, "keyName", key.Name)
				apiErr := apierror.NewForbidden("eval keys cannot access admin endpoints", "error.evalKeyForbidden")
				apiErr.RequestID = GetRequestID(c)
				c.AbortWithStatusJSON(apiErr.HTTPStatus, apierror.ErrorResponse{Error: apiErr})
				return
			}

			c.Set(CtxAuthMethod, AuthMethodAPIKey)

			c.Set(CtxAPIKeyPermissions, key.Permissions)
			c.Set(CtxUserEmail, "apikey:"+key.Name)

			keyID := key.ID
			background.Go(c.Request.Context(), func(ctx context.Context) {
				apiKeySvc.UpdateLastUsed(ctx, keyID)
			})

			c.Next()
			return
		}

		apiErr := apierror.NewUnauthorized(
			"authorization required: provide Bearer token or X-Api-Key header",
			"error.adminUnauthorized",
		)
		apiErr.RequestID = GetRequestID(c)
		c.AbortWithStatusJSON(apiErr.HTTPStatus, apierror.ErrorResponse{Error: apiErr})
	}
}

func lookupMember(c *gin.Context, memberSvc *member.Service, email, displayName string, allowClaim bool) *member.Member {
	m, err := memberSvc.GetByEmail(c.Request.Context(), email)
	if err == nil {
		return m
	}

	// Check if the error is a "not found" error.
	var apiErr *apierror.APIError
	if !errors.As(err, &apiErr) || apiErr.Code != apierror.CodeNotFound {
		// Unexpected error during lookup.
		slog.Error("member lookup failed", "email", email, "error", err)
		respErr := apierror.NewInternal("member lookup failed", "error.internal")
		respErr.RequestID = GetRequestID(c)
		c.AbortWithStatusJSON(respErr.HTTPStatus, apierror.ErrorResponse{Error: respErr})
		return nil
	}

	if !allowClaim {
		denied := apierror.NewForbidden("workspace membership required", "error.forbidden")
		denied.RequestID = GetRequestID(c)
		c.AbortWithStatusJSON(denied.HTTPStatus, apierror.ErrorResponse{Error: denied})
		return nil
	}

	// Member not found — attempt first-user auto-claim.
	claimed, claimErr := memberSvc.ClaimOwnership(c.Request.Context(), email, displayName)
	if claimErr != nil {
		var claimAPIErr *apierror.APIError
		if errors.As(claimErr, &claimAPIErr) {
			claimAPIErr.RequestID = GetRequestID(c)
			c.AbortWithStatusJSON(claimAPIErr.HTTPStatus, apierror.ErrorResponse{Error: claimAPIErr})
		} else {
			slog.Error("ownership claim failed", "email", email, "error", claimErr)
			respErr := apierror.NewInternal("ownership claim failed", "error.internal")
			respErr.RequestID = GetRequestID(c)
			c.AbortWithStatusJSON(respErr.HTTPStatus, apierror.ErrorResponse{Error: respErr})
		}
		return nil
	}

	return claimed
}

// GetUserEmail returns the authenticated user's email from context.
func GetUserEmail(c *gin.Context) string {
	if v, ok := c.Get(CtxUserEmail); ok {
		return v.(string)
	}
	return ""
}

// GetUserRole returns the authenticated user's role from context.
func GetUserRole(c *gin.Context) member.Role {
	if v, ok := c.Get(CtxUserRole); ok {
		return v.(member.Role)
	}
	return ""
}

// GetAuthMethod returns the authentication method used for the request.
func GetAuthMethod(c *gin.Context) string {
	if v, ok := c.Get(CtxAuthMethod); ok {
		return v.(string)
	}
	return ""
}

// GetAPIKeyPermissions returns the API key permissions from context.
func GetAPIKeyPermissions(c *gin.Context) []string {
	if v, ok := c.Get(CtxAPIKeyPermissions); ok {
		return v.([]string)
	}
	return nil
}
