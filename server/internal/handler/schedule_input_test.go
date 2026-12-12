package handler

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/require"
)

func TestScheduleRejectsInvalidDate(t *testing.T) {
	router := gin.New()
	router.POST("/features/:key/schedules", NewScheduleHandler(nil).Create)
	for _, date := range []string{`"2030-12-31T14:00"`, `1234`, `"invalid"`, `null`} {
		body := `{"changeType":"toggle","payload":{"enabled":false},"scheduledAt":` + date + `}`
		request := httptest.NewRequest(http.MethodPost, "/features/chat/schedules", strings.NewReader(body))
		request.Header.Set("Content-Type", "application/json")
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, request)
		require.Equal(t, http.StatusBadRequest, rec.Code, rec.Body.String())
		require.Contains(t, rec.Body.String(), `"messageKey":"error.`)
	}
}
