package feature

import (
	"fmt"
	"strings"

	"github.com/rendis/feature-evaluator/internal/domain/externalapi"
	"github.com/rendis/feature-evaluator/pkg/apierror"
)

// ValidateMapping checks the inputs used by both the HTTP request and its response expression.
func (b ExternalAPIBinding) ValidateMapping(api *externalapi.ExternalAPI) error {
	if b.FailMode != "" && b.FailMode != FailModeOpen && b.FailMode != FailModeClosed {
		return apierror.NewBadRequest("invalid external API fail mode", "error.invalidExternalAPIParam")
	}
	mapped := make(map[string]bool, len(b.ParamMappings))
	for _, m := range b.ParamMappings {
		if mapped[m.ParamName] || strings.TrimSpace(m.ParamName) == "" || !m.validSource() {
			return apierror.NewBadRequest("invalid or duplicate external API mapping", "error.invalidExternalAPIParam")
		}
		mapped[m.ParamName] = true
	}
	for _, param := range api.Params {
		if param.Required && !mapped[param.Name] {
			return b.missingInput(param.Name)
		}
	}
	for _, variable := range api.ExpressionVariables {
		if variable.Required && !mapped[variable.Name] {
			return b.missingInput(variable.Name)
		}
	}
	return nil
}

func (m ParamMapping) validSource() bool {
	return m.Mode == "literal" || (m.Mode == "input" && strings.TrimSpace(m.InputPath) != "")
}

func (b ExternalAPIBinding) missingInput(name string) error {
	return apierror.NewBadRequest(
		fmt.Sprintf("required parameter %q of external API %q is not mapped", name, b.ExternalAPIKey),
		"error.missingRequiredParam",
	)
}
