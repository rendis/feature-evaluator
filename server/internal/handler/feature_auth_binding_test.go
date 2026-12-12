package handler

import (
	"encoding/json"
	"testing"

	"github.com/rendis/feature-evaluator/internal/domain/feature"
	"github.com/rendis/feature-evaluator/internal/dto"
	"github.com/stretchr/testify/require"
)

func TestFeatureUpdateAuthProfileIdentityChangesWithExplicitKey(t *testing.T) {
	for _, test := range []struct {
		name    string
		body    string
		wantID  string
		wantKey string
	}{
		{name: "omitted", body: `{"name":"renamed"}`, wantID: "bound-id", wantKey: "original"},
		{name: "same", body: `{"authProfileKey":"original"}`, wantID: "bound-id", wantKey: "original"},
		{name: "different", body: `{"authProfileKey":"replacement"}`, wantKey: "replacement"},
		{name: "cleared", body: `{"authProfileKey":""}`},
	} {
		t.Run(test.name, func(t *testing.T) {
			var request dto.UpdateFeatureRequest
			require.NoError(t, json.Unmarshal([]byte(test.body), &request))
			var fields map[string]json.RawMessage
			require.NoError(t, json.Unmarshal([]byte(test.body), &fields))

			f := feature.Feature{AuthProfileKey: "original", AuthProfileID: "bound-id"}
			applyOptionalFeatureFields(&f, request, fields, nil, nil, nil)
			require.Equal(t, test.wantID, f.AuthProfileID)
			require.Equal(t, test.wantKey, f.AuthProfileKey)
		})
	}
}
