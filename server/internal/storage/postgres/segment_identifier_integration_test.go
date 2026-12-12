package postgres

import (
	"encoding/json"
	"net/http"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/rendis/feature-evaluator/internal/domain/evaluation"
	"github.com/rendis/feature-evaluator/internal/domain/feature"
	"github.com/rendis/feature-evaluator/internal/domain/segment"
	"github.com/rendis/feature-evaluator/internal/engine"
	"github.com/rendis/feature-evaluator/internal/handler"
	"github.com/stretchr/testify/require"
)

func TestSegmentIdentifiersInEvaluation(t *testing.T) {
	client, ctx := newIntegrationClient(t)
	segments := segment.NewService(NewSegmentRepo(client), NewSegmentRecordRepo(client), nil)
	segments.SetTxManager(client)
	require.NoError(t, segments.Create(ctx, &segment.Segment{Key: "beta", Name: "Beta"}))
	repo := NewFeatureRepo(client)
	features := feature.NewService(repo)
	eng, err := engine.New()
	require.NoError(t, err)
	router := gin.New()
	router.POST("/segments/:key/data/import", handler.NewSegmentHandler(segments, nil).ImportData)
	router.POST("/eval", handler.NewEvalHandler(evaluation.NewService(repo, segments, nil, eng)).Evaluate)
	integrationRequest(ctx, t, router, http.MethodPost, "/segments/beta/data/import", `{
		"mode":"replace","sourceType":"json","recordKeyPath":"id",
		"schema":{"type":"array","items":{"type":"object"}},
		"records":[{"id":1000000},{"id":"00123"},{"id":"<nil>"},{"id":"9007199254740993"},{"id":" 007 "}]
	}`, http.StatusOK)

	// An invalid replacement must leave the active dataset intact.
	integrationRequest(ctx, t, router, http.MethodPost, "/segments/beta/data/import", `{
  "mode":"replace","sourceType":"json","recordKeyPath":"id",
  "schema":{"type":"array","items":{"type":"object"}},
  "records":[{"id":9007199254740993}]
 }`, http.StatusBadRequest)
	for key, lookup := range map[string]string{"target": "derived.userId", "body": "requestBody.context.user.id"} {
		require.NoError(t, features.Create(ctx, &feature.Feature{
			Key: key, Name: key, ValueType: feature.ValueTypeBoolean, DefaultValue: false,
			Enabled: true, AccessPolicy: feature.AccessPolicyPublic,
		}))
		require.NoError(t, features.AddRule(ctx, key, &feature.Rule{
			Name: "record", Enabled: true, Priority: 1, Value: true, Expression: "beta.id != nil",
			SourceBindings: feature.SourceBindings{Segments: []feature.SegmentSourceBinding{{SegmentKey: "beta", LookupPath: lookup}}},
		}))
		require.NoError(t, features.AddRule(ctx, key, &feature.Rule{
			Name: "membership", Enabled: true, Priority: 2, Value: true, Expression: `inSegment("beta") == true`,
		}))

		for id, want := range map[string]bool{`1000000`: true, `"00123"`: true, `123`: false, `null`: false, `"<nil>"`: true,
			`"9007199254740993"`: true, `"9007199254740992"`: false, `" 007 "`: true, `"007"`: false} {
			body := `{"featureKey":"` + key + `","context":{"user":{"id":` + id + `}}}`
			raw := integrationRequest(ctx, t, router, http.MethodPost, "/eval", body, http.StatusOK)
			var got evaluation.Result
			require.NoError(t, json.Unmarshal(raw, &got))
			require.Nil(t, got.Error)
			require.Equal(t, []evaluation.SegmentResult{{Key: "beta", Member: want}}, got.Segments, body)
			require.Equal(t, want, got.Value, body)
			if want {
				require.NotNil(t, got.MatchedRule)
				require.Equal(t, "record", got.MatchedRule.Name, body)
			} else {
				require.Equal(t, evaluation.ReasonDefaultValue, got.Reason, body)
			}
		}
	}
}
