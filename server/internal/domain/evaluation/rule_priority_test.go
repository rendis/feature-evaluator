package evaluation

import (
	"slices"
	"testing"
	"time"

	"github.com/rendis/feature-evaluator/internal/domain/feature"
	"github.com/stretchr/testify/require"
)

func TestSortRulesByPriorityTies(t *testing.T) {
	rules := []feature.Rule{
		{Priority: 1, CreatedAt: time.Unix(10, 0), ID: "z"},
		{Priority: 1, CreatedAt: time.Unix(9, 0), ID: "b"},
		{Priority: 1, CreatedAt: time.Unix(9, 0), ID: "a"},
		{Priority: 0, CreatedAt: time.Unix(11, 0), ID: "c"},
	}
	original := slices.Clone(rules)
	sorted := sortRulesByPriority(rules)
	require.Equal(t, original, rules)
	require.Equal(t, []feature.Rule{rules[3], rules[2], rules[1], rules[0]}, sorted)
}
