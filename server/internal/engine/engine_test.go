package engine

import (
	"slices"
	"strings"
	"sync"
	"testing"

	"github.com/rendis/feature-evaluator/internal/domain/feature"
)

func TestCompileValidatesRuleCallsBeforeFolding(t *testing.T) {
	t.Parallel()
	eng, err := New()
	if err != nil {
		t.Fatal(err)
	}
	for _, expr := range []string{
		`user`, `123`, `externalApi(123)`, `inSegment()`, `false && inSegment(user.id)`,
		`externalApi(" ")`, `dateAfter("x,y")`, `dateBefore("a", "b", "c")`,
		`"` + strings.Repeat("x", MaxStringLitLength+1) + `" == user.name`,
		strings.Repeat(`inSegment("x") || `, MaxInSegmentCalls) + `inSegment("x")`,
	} {
		if condition, hit, err := eng.Compile(expr); err == nil || hit || condition != nil {
			t.Errorf("invalid expression accepted: %.64s", expr)
		}
	}
	if eng.cache.Len() != 0 {
		t.Fatal("invalid expressions cached")
	}
	for _, expr := range []string{`dateAfter("a,b", now())`, `user.id == "inSegment(123)"`, `dateBefore("a\"b,c", now())`} {
		if err := eng.Validate(expr); err != nil {
			t.Errorf("%s: %v", expr, err)
		}
	}
	large := strings.Repeat(" ", maxCachedRuleSource) + `true`
	for range 2 {
		if _, hit, err := eng.Compile(large); err != nil || hit {
			t.Fatalf("large expression hit=%v, err=%v", hit, err)
		}
	}
}

func TestSegmentKeysUseParsedLiteralsWithoutWarmingCache(t *testing.T) {
	t.Parallel()
	eng, err := New()
	if err != nil {
		t.Fatal(err)
	}
	expr := "inSegment(`staff`) || " + `inSegment('go\u006Cd') || user.note == 'inSegment("ignored")'`
	want := []string{"staff", "gold"}
	for _, warm := range []bool{false, true} {
		got := eng.SegmentKeys(expr)
		if !slices.Equal(got, want) {
			t.Fatalf("got keys=%q, want %q", got, want)
		}
		got[0] = "mutated"
		condition, hit, err := eng.Compile(expr)
		if err != nil || hit != warm || !slices.Equal(condition.SegmentKeys(), want) {
			t.Fatalf("cache hit=%v, want %v, err=%v", hit, warm, err)
		}
	}
}

func TestCachedConditionIsIndependentOfCaller(t *testing.T) {
	t.Parallel()
	eng, err := New()
	if err != nil {
		t.Fatal(err)
	}
	const expr = `inSegment("staff") && externalApi("approved") && user.age >= tenant.minimum`
	if err := eng.Validate(expr); err != nil {
		t.Fatal(err)
	}
	var wg sync.WaitGroup
	for i := range 64 {
		wg.Go(func() {
			approved, member, minor := i%2 == 0, i%3 == 0, i%5 == 0
			context := map[string]any{"user": map[string]any{"age": 17 + i%5}, "tenant": map[string]any{"minimum": 18}}
			env := BuildEnv(context, ExpressionInputData{}, false, func(k string) bool { return k == "staff" && member }, func(k string) bool { return k == "approved" && approved })
			condition, hit, err := eng.Compile(expr)
			if err != nil || !hit {
				t.Errorf("compile: %v, cache hit=%v", err, hit)
				return
			}
			got, err := condition.Run(env)
			if err != nil || got != (approved && member && !minor) {
				t.Errorf("caller %d: got %v, err=%v", i, got, err)
			}
		})
	}
	wg.Wait()
}

func TestConditionRequiresDistinctBindings(t *testing.T) {
	t.Parallel()
	eng, err := New()
	if err != nil {
		t.Fatal(err)
	}
	c, _, err := eng.Compile(`externalApi("one") && (!externalApi("two") || externalApi("one"))`)
	if err != nil {
		t.Fatal(err)
	}
	for _, keys := range [][]string{{"one", "one"}, {"one", "two"}, {"one", "three"}, {}, {"two", "one"}} {
		var bindings []feature.ExternalAPIBinding
		for _, key := range keys {
			bindings = append(bindings, feature.ExternalAPIBinding{ExternalAPIKey: key})
		}
		if err := c.ValidateBindings(bindings); (err == nil) != (slices.Contains(keys, "one") && slices.Contains(keys, "two")) {
			t.Errorf("keys %v, err=%v", keys, err)
		}
	}
}
