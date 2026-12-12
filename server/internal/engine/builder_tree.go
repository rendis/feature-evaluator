package engine

import (
	"fmt"
	"strconv"
	"strings"

	"github.com/expr-lang/expr/ast"
	"github.com/expr-lang/expr/parser"
	"github.com/expr-lang/expr/parser/utils"
	"github.com/google/uuid"

	"github.com/rendis/feature-evaluator/internal/domain/feature"
)

const (
	builderVersion = 2
	// ConditionsBuilderMetadataKey stores the visual rule-builder tree in rule metadata.
	ConditionsBuilderMetadataKey = "conditionsBuilder"
)

// ParseToBuilderTree converts an expression string into a builder tree compatible
// with the frontend's guided condition builder. It uses the expr-lang AST parser
// and walks the tree to produce the map structure expected by the frontend.
// Returns nil if the expression is empty, invalid, or contains unsupported constructs.
func ParseToBuilderTree(
	expression string,
	sourceBindings feature.SourceBindings,
) map[string]any {
	expression = strings.TrimSpace(expression)
	if expression == "" {
		return nil
	}

	tree, err := parser.Parse(expression)
	if err != nil {
		return nil
	}

	segmentKeys := make(map[string]string) // segmentKey → lookupPath
	for _, sb := range sourceBindings.Segments {
		segmentKeys[sb.SegmentKey] = sb.LookupPath
	}

	ctx := &parseContext{
		segmentKeys:  segmentKeys,
		usedSegments: make(map[string]bool, len(segmentKeys)),
		depth:        0,
		maxDepth:     MaxASTDepth,
	}

	root := ctx.nodeToBuilder(tree.Node)
	if root == nil || len(ctx.usedSegments) != len(sourceBindings.Segments) {
		return nil
	}

	// Ensure the root is always a group.
	if kind, _ := root["kind"].(string); kind != "group" {
		root = makeGroup("and", []any{root})
	}

	return map[string]any{
		"version": builderVersion,
		"root":    root,
	}
}

type parseContext struct {
	segmentKeys  map[string]string // segmentKey → lookupPath
	usedSegments map[string]bool
	depth        int
	maxDepth     int
}

// nodeToBuilder converts an AST node to a builder tree map.
// Returns nil for unsupported nodes.
func (ctx *parseContext) nodeToBuilder(node ast.Node) map[string]any {
	if ctx.depth > ctx.maxDepth {
		return nil
	}
	ctx.depth++
	defer func() { ctx.depth-- }()

	switch n := node.(type) {
	case *ast.BinaryNode:
		return ctx.binaryToBuilder(n)
	case *ast.UnaryNode:
		return ctx.unaryToBuilder(n)
	case *ast.CallNode:
		return callCondition(n, "", true)
	case *ast.IdentifierNode:
		return authenticatedCondition(n, true)
	default:
		return nil
	}
}

func authenticatedCondition(n *ast.IdentifierNode, expected bool) map[string]any {
	if n.Value != "authenticated" {
		return nil
	}
	return makeStaticCondition(makeInputRefTyped(n.Value, "boolean"), "==", strconv.FormatBool(expected))
}

func logicalConnector(op string) string {
	switch op {
	case "&&", "and":
		return "and"
	case "||", "or":
		return "or"
	default:
		return ""
	}
}

func (ctx *parseContext) binaryToBuilder(n *ast.BinaryNode) map[string]any {
	if connector := logicalConnector(n.Operator); connector != "" {
		items := ctx.flattenLogical(n, connector)
		if items == nil {
			return nil
		}
		return makeGroup(connector, items)
	}
	if n.Operator == "in" {
		return ctx.inOperatorToBuilder(n, false)
	}
	if call, ok := n.Left.(*ast.CallNode); ok {
		expected, ok := n.Right.(*ast.BoolNode)
		if !ok || (n.Operator != "==" && n.Operator != "!=") {
			return nil
		}
		return callCondition(call, n.Operator, expected.Value)
	}
	literal, kind := extractLiteral(n.Right)
	if kind == "" {
		return ctx.segmentInputCondition(n.Left, n.Right, n.Operator)
	}
	if !supportsComparison(n.Operator, kind, literal) {
		return nil
	}
	return ctx.fieldCondition(n.Left, n.Operator, literal, kind)
}

// Flatten only adjacent operators with the same logical meaning.
func (ctx *parseContext) flattenLogical(node ast.Node, connector string) []any {
	bn, ok := node.(*ast.BinaryNode)
	if !ok || logicalConnector(bn.Operator) != connector {
		item := ctx.nodeToBuilder(node)
		if item == nil {
			return nil
		}
		return []any{item}
	}

	left := ctx.flattenLogical(bn.Left, connector)
	if left == nil {
		return nil
	}
	right := ctx.flattenLogical(bn.Right, connector)
	if right == nil {
		return nil
	}
	return append(left, right...)
}

func supportsComparison(operator, kind, literal string) bool {
	switch operator {
	case "==", "!=":
		return kind != ""
	case ">", ">=", "<", "<=":
		return kind == "number"
	case "contains", "startsWith", "endsWith", "matches":
		return kind == "string" && strings.TrimSpace(literal) != ""
	default:
		return false
	}
}

// Every field operator must retain its segment lookup when one is configured.
func (ctx *parseContext) fieldCondition(left ast.Node, operator, literal, kind string) map[string]any {
	path := extractFieldPath(left)
	if path == "" {
		return nil
	}
	root, field, _ := strings.Cut(path, ".")
	if lookup, ok := ctx.segmentKeys[root]; ok {
		if field == "" || lookup == "" || strings.TrimSpace(literal) == "" {
			return nil
		}
		ctx.usedSegments[root] = true
		return makeSegmentFieldCondition(root, lookup, field, operator, literal, kind, "")
	}
	return makeStaticCondition(makeInputRefTyped(path, kind), operator, literal)
}

// The visual editor supports input comparisons on bound segment fields.
// A general field-to-field comparison still requires the advanced editor.
func (ctx *parseContext) segmentInputCondition(left, right ast.Node, operator string) map[string]any {
	segment, field, _ := strings.Cut(extractFieldPath(left), ".")
	lookup := ctx.segmentKeys[segment]
	path := extractFieldPath(right)
	if lookup == "" || field == "" || path == "" {
		return nil
	}
	if _, bound := ctx.segmentKeys[path]; bound {
		return nil
	}
	kind := "unknown"
	switch operator {
	case ">", ">=", "<", "<=":
		kind = "number"
	case "contains", "startsWith", "endsWith", "matches":
		kind = "string"
	case "==", "!=", "in", "not in":
	default:
		return nil
	}
	ctx.usedSegments[segment] = true
	return makeSegmentFieldCondition(segment, lookup, field, operator, "", kind, path)
}

// An empty operator denotes a standalone (possibly negated) externalApi call.
func callCondition(call *ast.CallNode, operator string, expected bool) map[string]any {
	name, ok := call.Callee.(*ast.IdentifierNode)
	if !ok {
		return nil
	}
	key, ok := literalKey(call)
	if !ok {
		return nil
	}
	switch name.Value {
	case "externalApi":
		if strings.ContainsAny(key, "\"\\\r\n") {
			return nil
		}
		if operator == "!=" {
			expected = !expected
		}
		return makeExternalAPICondition(key, !expected)
	case "inSegment":
		if operator != "" {
			path := fmt.Sprintf("inSegment(%q)", key)
			return makeStaticCondition(makeInputRefTyped(path, "boolean"), operator, strconv.FormatBool(expected))
		}
	}
	return nil
}

func (ctx *parseContext) inOperatorToBuilder(n *ast.BinaryNode, negate bool) map[string]any {
	arr, ok := n.Right.(*ast.ArrayNode)
	if !ok {
		op := "in"
		if negate {
			op = "not in"
		}
		return ctx.segmentInputCondition(n.Left, n.Right, op)
	}
	if len(arr.Nodes) == 0 {
		return nil
	}

	// Version 2 splits on commas, trims each element and applies one field type.
	elements := make([]string, 0, len(arr.Nodes))
	var kind string
	for _, el := range arr.Nodes {
		literal, itemKind := extractLiteral(el)
		if literal == "" || strings.Contains(literal, ",") || strings.TrimSpace(literal) != literal {
			return nil
		}
		if itemKind == "boolean" || (kind != "" && itemKind != kind) {
			return nil
		}
		kind = itemKind
		elements = append(elements, literal)
	}

	op := "in"
	if negate {
		op = "not in"
	}
	return ctx.fieldCondition(n.Left, op, strings.Join(elements, ","), kind)
}

func (ctx *parseContext) unaryToBuilder(n *ast.UnaryNode) map[string]any {
	if n.Operator != "!" && n.Operator != "not" {
		return nil
	}

	switch inner := n.Node.(type) {
	case *ast.IdentifierNode:
		return authenticatedCondition(inner, false)
	case *ast.CallNode:
		return callCondition(inner, "", false)
	case *ast.BinaryNode:
		switch inner.Operator {
		case "in":
			return ctx.inOperatorToBuilder(inner, true)
		case "==", "!=":
			inverted := *inner
			inverted.Operator = "!="
			if inner.Operator == "!=" {
				inverted.Operator = "=="
			}
			return ctx.binaryToBuilder(&inverted)
		}
	}
	return nil
}

// IsFieldName identifies fields that can be addressed in the guided editor.
func IsFieldName(key string) bool {
	return key != "" && utils.IsValidIdentifier(key)
}

// The builder writes paths using dot notation. Dynamic indexes and optional
// chains cannot be reconstructed from those paths.
func extractFieldPath(node ast.Node) string {
	switch n := node.(type) {
	case *ast.IdentifierNode:
		return n.Value
	case *ast.MemberNode:
		prop, ok := n.Property.(*ast.StringNode)
		if !ok || n.Optional || n.Method || !IsFieldName(prop.Value) {
			return ""
		}
		if base := extractFieldPath(n.Node); base != "" {
			return base + "." + prop.Value
		}
	}
	return ""
}

// An empty kind marks an unsupported node. The empty string is a valid literal.
func extractLiteral(node ast.Node) (value, kind string) {
	sign := ""
	if unary, ok := node.(*ast.UnaryNode); ok && unary.Operator == "-" {
		sign = "-"
		node = unary.Node
	}
	switch n := node.(type) {
	case *ast.IntegerNode:
		return sign + strconv.Itoa(n.Value), "number"
	case *ast.FloatNode:
		return sign + strconv.FormatFloat(n.Value, 'g', -1, 64), "number"
	case *ast.StringNode:
		if sign == "" {
			return n.Value, "string"
		}
	case *ast.BoolNode:
		if sign == "" {
			return strconv.FormatBool(n.Value), "boolean"
		}
	}
	return "", ""
}

// inferCategory determines the builder input category from a field path.
func inferCategory(path string) string {
	if strings.HasPrefix(path, "headers.") || path == "headers" {
		return "headers"
	}
	if strings.HasPrefix(path, "requestBody.") || path == "requestBody" {
		return "requestBody"
	}
	return "derived"
}

// ---------------------------------------------------------------------------
// Builder tree constructors
// ---------------------------------------------------------------------------

func newID() string {
	return uuid.New().String()
}

func makeGroup(connector string, items []any) map[string]any {
	return map[string]any{
		"id":        newID(),
		"kind":      "group",
		"connector": connector,
		"items":     items,
	}
}

func makeStaticCondition(left map[string]any, operator string, rightLiteral string) map[string]any {
	return map[string]any{
		"id":            newID(),
		"kind":          "condition",
		"conditionKind": "static",
		"left":          left,
		"operator":      operator,
		"rightLiteral":  rightLiteral,
	}
}

func makeInputRefTyped(path string, fieldType string) map[string]any {
	return map[string]any{
		"refKind":  "input",
		"category": inferCategory(path),
		"path":     path,
		"label":    path,
		"type":     fieldType,
	}
}

func makeExternalAPICondition(key string, negate bool) map[string]any {
	return map[string]any{
		"id":             newID(),
		"kind":           "condition",
		"conditionKind":  "externalApi",
		"externalApiKey": key,
		"paramMappings":  []any{},
		"negate":         negate,
	}
}

func makeSegmentFieldCondition(segmentKey, lookupPath, fieldPath, operator, rightLiteral, fieldType, rightPath string) map[string]any {
	mode := "literal"
	var input any
	if rightPath != "" {
		mode = "input"
		input = makeInputRefTyped(rightPath, fieldType)
	}
	return map[string]any{
		"id":             newID(),
		"kind":           "condition",
		"conditionKind":  "segment",
		"segmentKey":     segmentKey,
		"lookupInputRef": makeInputRefTyped(lookupPath, "string"),
		"fieldOps": []any{
			map[string]any{
				"id":            newID(),
				"fieldLabel":    fieldPath,
				"fieldPath":     fieldPath,
				"fieldType":     fieldType,
				"operator":      operator,
				"rightMode":     mode,
				"rightLiteral":  rightLiteral,
				"rightInputRef": input,
			},
		},
		"fieldOpsConnector": "and",
	}
}
