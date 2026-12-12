package external

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/rendis/feature-evaluator/internal/domain/externalapi"
	"github.com/rendis/feature-evaluator/internal/domain/feature"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestExternalAPIHonorsDeclaredTypes(t *testing.T) {
	t.Setenv("ALLOW_PRIVATE_URLS", "true")
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		assert.Equal(t, "1436300002", r.URL.Query().Get("id"))
		var body map[string]any
		assert.NoError(t, json.NewDecoder(r.Body).Decode(&body))
		assert.Equal(t, map[string]any{"limit": 12.5, "include": false, "label": "001"}, body)
		_, _ = w.Write([]byte(`{"score":15}`))
	}))
	t.Cleanup(server.Close)
	api := &externalapi.ExternalAPI{
		Key: "check",
		Request: externalapi.RequestConfig{
			Method:      http.MethodPost,
			URLTemplate: server.URL + "?id={{account}}",
			BodyTemplate: map[string]any{
				"limit": "{{limit}}", "include": "{{include}}", "label": "{{label}}",
			},
		},
		Params: []externalapi.Param{
			{Name: "account", Type: externalapi.ParamTypeNumber},
			{Name: "limit", Type: externalapi.ParamTypeNumber},
			{Name: "include", Type: externalapi.ParamTypeBool},
			{Name: "label", Type: externalapi.ParamTypeString},
		},
		ExpressionVariables: []externalapi.ExpressionVariable{
			{Name: "minimum", Type: externalapi.ParamTypeNumber, Required: true},
			{Name: "enabled", Type: externalapi.ParamTypeBool, Required: true},
		},
		ResponseValidation: externalapi.ResponseValidation{
			Mode: externalapi.ValidationModeResponseBody,
			Body: externalapi.BodyValidation{
				Expression: "response.body.score >= vars.minimum && vars.enabled && !vars.include && vars.limit == 12.5",
			},
		},
	}
	caller := NewCaller(nil, nil)
	values := map[string]any{
		"account": "1436300002", "limit": "12.5", "include": "false",
		"label": "001", "minimum": "10", "enabled": "true",
	}
	result, err := caller.CallExternalAPI(t.Context(), api, feature.ExternalAPIBinding{}, values, nil)
	require.NoError(t, err)
	assert.True(t, result.Passed)
	preview, _, err := caller.TestExternalAPI(t.Context(), api, values, nil)
	require.NoError(t, err)
	assert.True(t, preview.Passed)
	assert.Equal(t, "10", values["minimum"])
	dynamic := map[string]any{
		"account": float64(1436300002), "limit": 12.5, "include": false,
		"label": "001", "minimum": float64(10), "enabled": true,
	}
	result, err = caller.CallExternalAPI(t.Context(), api, feature.ExternalAPIBinding{}, dynamic, nil)
	require.NoError(t, err)
	assert.True(t, result.Passed)
	values["minimum"] = "16"
	result, err = caller.CallExternalAPI(t.Context(), api, feature.ExternalAPIBinding{}, values, nil)
	require.NoError(t, err)
	assert.False(t, result.Passed)
}

func TestExternalValueConversionPreservesOpaqueInputs(t *testing.T) {
	for _, raw := range []string{"", "not a number", "NaN", "-Inf", "1e500"} {
		require.Equal(t, raw, typedExternalValue(raw, externalapi.ParamTypeNumber))
	}
	require.Equal(t, "invalid", typedExternalValue("invalid", externalapi.ParamTypeBool))
	require.Equal(t, "true", typedExternalValue("true", externalapi.ParamTypeAny))
	require.Equal(t, "0001", typedExternalValue("0001", externalapi.ParamTypeString))
	require.Equal(t, int64(9007199254740993), typedExternalValue("9007199254740993", externalapi.ParamTypeNumber))
}
