package middleware

import (
	"strings"

	"github.com/gin-gonic/gin"
	"github.com/rendis/feature-evaluator/internal/config"
	"github.com/rendis/feature-evaluator/pkg/apierror"
)

// WorkspaceReadAuth authenticates the identity independently of the selected workspace.
// Target-specific authorization is performed by the workspace handler.
func WorkspaceReadAuth(cfg config.AuthConfig, jwtValidator *JWTValidator) gin.HandlerFunc {
	return func(c *gin.Context) {
		if cfg.Disabled {
			developmentIdentity(c, cfg)
			return
		}

		authHeader := c.GetHeader("Authorization")
		if authHeader == "" || !strings.HasPrefix(authHeader, "Bearer ") {
			apiErr := apierror.NewUnauthorized("missing or invalid authorization header", "error.unauthorized")
			apiErr.RequestID = GetRequestID(c)
			c.AbortWithStatusJSON(apiErr.HTTPStatus, apierror.ErrorResponse{Error: apiErr})
			return
		}

		token := strings.TrimPrefix(authHeader, "Bearer ")
		claims := workspaceIdentity(c, jwtValidator, token)
		if claims == nil {
			return
		}

		c.Set(CtxUserEmail, claims.Email)

		c.Set(CtxAuthMethod, AuthMethodJWT)
		c.Next()
	}
}
