package external

import (
	"fmt"
	"math"
	"strconv"
	"strings"

	"github.com/rendis/feature-evaluator/internal/domain/externalapi"
	"github.com/rendis/feature-evaluator/pkg/apierror"
)

func buildExternalAPIExpressionVars(
	api *externalapi.ExternalAPI,
	paramValues map[string]any,
) (map[string]any, error) {
	if api == nil {
		return map[string]any{}, nil
	}

	vars := make(map[string]any, len(api.Params)+len(api.ExpressionVariables))

	for _, param := range api.Params {
		if value, ok := paramValues[param.Name]; ok && value != nil {
			vars[param.Name] = typedExternalValue(value, param.Type)
		}
	}

	for _, variable := range api.ExpressionVariables {
		value, ok := paramValues[variable.Name]
		if ok && value != nil {
			vars[variable.Name] = typedExternalValue(value, variable.Type)
			continue
		}
		if variable.Required {
			return nil, apierror.NewBadRequest(
				fmt.Sprintf("missing required expression variable %q", variable.Name),
				"error.invalidExternalAPIParam",
			)
		}
	}

	return vars, nil
}

// Rule literals and some dynamic inputs arrive as text. Leave unparseable
// values intact so a bad input cannot trigger infrastructure fail-open behavior.
func typedExternalValue(value any, kind externalapi.ParamType) any {
	text, ok := value.(string)
	if !ok {
		return value
	}
	raw := strings.TrimSpace(text)
	switch kind {
	case externalapi.ParamTypeBool:
		if parsed, err := strconv.ParseBool(raw); err == nil {
			return parsed
		}
	case externalapi.ParamTypeNumber:
		if integer, err := strconv.ParseInt(raw, 10, 64); err == nil {
			return integer
		}
		if number, err := strconv.ParseFloat(raw, 64); err == nil && !math.IsNaN(number) && !math.IsInf(number, 0) {
			return number
		}
	}
	return value
}
