package engine

import (
	"fmt"
	"slices"
	"strings"

	"github.com/expr-lang/expr"
	"github.com/expr-lang/expr/vm"
	"github.com/rendis/feature-evaluator/internal/domain/feature"
)

// Condition holds only immutable program data. Context, credentials and
// function closures are supplied afresh by the caller for each evaluation.
type Condition struct {
	program      *vm.Program
	segments     []string
	externalAPIs map[string]struct{}
}

// Run executes one rule and rejects dynamically typed non-boolean results.
func (c *Condition) Run(env map[string]any) (bool, error) {
	result, err := expr.Run(c.program, env)
	if err != nil {
		return false, fmt.Errorf("running expression: %w", err)
	}
	matched, ok := result.(bool)
	if !ok {
		return false, fmt.Errorf("expression returned non-boolean: %T", result)
	}
	return matched, nil
}

// ValidateBindings requires a one-to-one mapping between the distinct API
// keys in the expression and the configured calls, including negated calls.
func (c *Condition) ValidateBindings(bindings []feature.ExternalAPIBinding) error {
	if len(bindings) != len(c.externalAPIs) {
		return fmt.Errorf("external API bindings do not match the expression")
	}
	used := make(map[string]struct{}, len(bindings))
	for i := range bindings {
		key := bindings[i].ExternalAPIKey
		if _, ok := c.externalAPIs[key]; !ok {
			return fmt.Errorf("unexpected external API binding")
		}
		used[key] = struct{}{}
	}
	if len(used) != len(bindings) {
		return fmt.Errorf("duplicate external API binding")
	}
	return nil
}

// SegmentKeys exposes the parsed references to the rule simulators.
func (c *Condition) SegmentKeys() []string {
	return slices.Clone(c.segments)
}

// SegmentKeys returns the literal keys needed before evaluating a rule. The
// preliminary lookup must not warm the compiler cache or change hit metrics.
func (e *Engine) SegmentKeys(expression string) []string {
	if !strings.Contains(expression, "inSegment") {
		return nil
	}
	if condition, ok := e.cache.Peek(expression); ok {
		return condition.SegmentKeys()
	}
	return ExtractInSegmentKeys(expression)
}
