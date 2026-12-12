package engine

import (
	"fmt"
	"strings"

	"github.com/expr-lang/expr/ast"
	"github.com/expr-lang/expr/parser"
)

// Security limits for expression evaluation.
const (
	MaxASTDepth        = 10
	MaxInSegmentCalls  = 5
	MaxStringLitLength = 1000
)

// denyList contains patterns that are forbidden in expressions.
var denyList = []string{
	"exec", "system", "import", "require",
	"__proto__", "constructor", "prototype",
	"eval", "Function", "process",
}

// ValidateExpression checks an expression before a caller compiles it with a
// specialized environment, such as an external API response.
func ValidateExpression(expression string) error {
	_, err := inspectExpression(expression)
	return err
}

func validateSource(expression string) error {
	lower := strings.ToLower(expression)
	for _, pattern := range denyList {
		if strings.Contains(lower, strings.ToLower(pattern)) {
			return fmt.Errorf("expression contains forbidden pattern: %s", pattern)
		}
	}
	return nil
}

// expressionChecks inspects syntax nodes, never textual lookalikes in
// comments or strings. It can be used by the compiler or a standalone parse.
type expressionChecks struct {
	segments     []string
	externalAPIs map[string]struct{}
	err          error
}

func (v *expressionChecks) Visit(node *ast.Node) {
	if v.err != nil {
		return
	}
	switch n := (*node).(type) {
	case *ast.StringNode:
		if len(n.Value) > MaxStringLitLength {
			v.err = fmt.Errorf("string literal exceeds %d bytes", MaxStringLitLength)
		}
	case *ast.CallNode:
		v.visitCall(n)
	}
}

func (v *expressionChecks) visitCall(n *ast.CallNode) {
	id, ok := n.Callee.(*ast.IdentifierNode)
	if !ok {
		return
	}
	name := id.Value
	switch name {
	case "dateBefore", "dateAfter":
		if len(n.Arguments) != 2 {
			v.err = fmt.Errorf("%s requires exactly two arguments", name)
		}
	case "inSegment", "externalApi":
		key, ok := literalKey(n)
		if !ok {
			v.err = fmt.Errorf("%s requires one non-empty string literal", name)
			return
		}
		if name == "inSegment" {
			v.segments = append(v.segments, key)
			if len(v.segments) > MaxInSegmentCalls {
				v.err = fmt.Errorf("expression exceeds the maximum of %d inSegment() calls", MaxInSegmentCalls)
			}
		} else {
			if v.externalAPIs == nil {
				v.externalAPIs = make(map[string]struct{})
			}
			v.externalAPIs[key] = struct{}{}
		}
	}
}

func literalKey(n *ast.CallNode) (string, bool) {
	if len(n.Arguments) != 1 {
		return "", false
	}
	key, ok := n.Arguments[0].(*ast.StringNode)
	if !ok || strings.TrimSpace(key.Value) == "" {
		return "", false
	}
	return key.Value, true
}

func inspectExpression(expression string) (*expressionChecks, error) {
	if err := validateSource(expression); err != nil {
		return nil, err
	}
	tree, err := parser.Parse(expression)
	if err != nil {
		return nil, fmt.Errorf("parsing expression: %w", err)
	}
	checks := &expressionChecks{}
	ast.Walk(&tree.Node, checks)
	return checks, checks.err
}

// ExtractInSegmentKeys reads literal keys from the same syntax as the VM.
func ExtractInSegmentKeys(expression string) []string {
	if !strings.Contains(expression, "inSegment") {
		return nil
	}
	checks, err := inspectExpression(expression)
	if err != nil {
		return nil
	}
	return checks.segments
}
