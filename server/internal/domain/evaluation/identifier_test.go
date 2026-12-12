package evaluation

import (
	"testing"

	"github.com/rendis/feature-evaluator/internal/domain/feature"
	"github.com/rendis/feature-evaluator/internal/domain/segment"
	"github.com/stretchr/testify/require"
)

func TestIdentifierFormats(t *testing.T) {
	for _, tc := range []struct {
		id   any
		want string
	}{
		{nil, ""},
		{0.0, "0"},
		{1000000.0, "1000000"},
		{float32(1000000), "1000000"},
		{1e-7, "0.0000001"},
		{9007199254740991.0, "9007199254740991"},
		{"9007199254740993", "9007199254740993"},
		{"001000000", "001000000"},
		{" 007 ", " 007 "},
		{"1e+06", "1e+06"},
	} {
		ns := map[string]any{"id": tc.id}
		req := Request{Context: map[string]any{"user": ns, "tenant": ns}}
		require.NoError(t, ValidateContextIDs(req.Context))
		require.Equal(t, tc.want, req.GetContextString("user", "id"))
		require.Equal(t, tc.want, PackTarget(req.Context).TenantID)
		input := PrepareExpressionInput(feature.InputContract{}, nil, AuthValidationResult{}, req.Context)
		key, err := segment.ExtractRecordKey(ns, "id")
		if tc.id == nil {
			require.Error(t, err)
			require.NotContains(t, input.Derived, "userId")
			continue
		}
		require.NoError(t, err)
		require.Equal(t, tc.want, key)
		require.Equal(t, tc.want, input.Derived["userId"])
	}
}
