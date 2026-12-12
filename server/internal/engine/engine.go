package engine

import (
	"fmt"

	"github.com/expr-lang/expr"
	"github.com/expr-lang/expr/ast"
	lru "github.com/hashicorp/golang-lru/v2"
)

const (
	defaultCacheSize = 10000
	// Large rules still run, but must not occupy a cache slot indefinitely.
	maxCachedRuleSource = 16 << 10
)

// Engine owns the bounded cache of validated, compiled conditions.
type Engine struct {
	cache *lru.Cache[string, *Condition]
}

func New() (*Engine, error) {
	cache, err := lru.New[string, *Condition](defaultCacheSize)
	if err != nil {
		return nil, fmt.Errorf("creating compiler cache: %w", err)
	}
	return &Engine{cache: cache}, nil
}

// Compile reports whether a validated condition was already cached. The VM
// retains its source, so the same string makes an exact key without a digest.
func (e *Engine) Compile(expression string) (*Condition, bool, error) {
	if condition, ok := e.cache.Get(expression); ok {
		return condition, true, nil
	}
	if err := validateSource(expression); err != nil {
		return nil, false, err
	}
	checks := &expressionChecks{}
	// Inspect the parsed calls before constant folding, and never use a request
	// as expr.Env: closures and attribute types vary even for identical rules.
	program, err := expr.Compile(expression, expr.AllowUndefinedVariables(), expr.AsBool(), expr.Patch(checks))
	if err != nil {
		return nil, false, fmt.Errorf("compiling expression: %w", err)
	}
	if checks.err != nil {
		return nil, false, checks.err
	}
	if id, ok := program.Node().(*ast.IdentifierNode); ok {
		switch id.Value {
		case "user", "tenant", "campus", "program", "headers", "requestBody", "derived":
			return nil, false, fmt.Errorf("a namespace is not a boolean condition")
		}
	}
	condition := &Condition{program: program, segments: checks.segments, externalAPIs: checks.externalAPIs}
	if len(expression) <= maxCachedRuleSource {
		e.cache.Add(expression, condition)
	}
	return condition, false, nil
}

// Validate checks syntax and static rule types without using caller data.
func (e *Engine) Validate(expression string) error {
	_, _, err := e.Compile(expression)
	return err
}
