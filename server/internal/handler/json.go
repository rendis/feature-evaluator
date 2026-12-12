package handler

import (
	"bytes"
	"encoding/json"
	"errors"
	"net/http"
	"time"
	"unicode/utf8"

	"github.com/gin-gonic/gin"
	"github.com/gin-gonic/gin/binding"
	"github.com/rendis/feature-evaluator/internal/dto"
	"github.com/rendis/feature-evaluator/pkg/apierror"
)

// bindJSON consumes exactly one object through BodySizeLimit before invoking a service.
// An optional second view preserves the original keys for expressions and partial updates.
func bindJSON(c *gin.Context, dst any, original ...any) error {
	body, err := c.GetRawData()
	if err != nil {
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			return apierror.NewBadRequest("request body too large", "error.bodyTooLarge")
		}
		return apierror.NewBadRequest("cannot read JSON request", "error.badRequest")
	}

	body = bytes.TrimLeft(body, " \t\r\n")
	if len(body) == 0 || body[0] != '{' || !utf8.Valid(body) {
		return apierror.NewBadRequest("expected a JSON object", "error.badRequest")
	}
	if err := json.Unmarshal(body, dst); err != nil {
		return err
	}
	if err := binding.Validator.ValidateStruct(dst); err != nil {
		return err
	}
	for _, raw := range original {
		if err := json.Unmarshal(body, raw); err != nil {
			return err
		}
	}
	return nil
}

func expectedQueryVersion(c *gin.Context) (*time.Time, error) {
	if value, set := c.GetQuery("expectedUpdatedAt"); set {
		return dto.ParseExpectedVersion(&value)
	}
	return nil, nil
}
