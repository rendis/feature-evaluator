package postgres

import (
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/rendis/feature-evaluator/internal/domain/evaluation"
	"github.com/rendis/feature-evaluator/internal/domain/feature"
	"github.com/rendis/feature-evaluator/internal/domain/pack"
	"github.com/rendis/feature-evaluator/internal/engine"
	"github.com/stretchr/testify/require"
)

// No committed state has both the rule enabled and a matching grant.
func TestPackGrantDoesNotMixRuleRevisions(t *testing.T) {
	for _, mode := range []string{"single", "flags"} {
		t.Run(mode, func(t *testing.T) {
			client, ctx := newIntegrationClient(t)
			features := feature.NewService(NewFeatureRepo(client))
			require.NoError(t, features.Create(ctx, &feature.Feature{
				Key: "chat", Name: "Chat", Enabled: true, ValueType: feature.ValueTypeBoolean, DefaultValue: false, AccessPolicy: feature.AccessPolicyPublic,
			}))
			rule := &feature.Rule{Name: "grant", Enabled: true, Expression: "derived.packGranted == true", Value: true}
			require.NoError(t, features.AddRule(ctx, "chat", rule))
			packs := pack.NewService(NewPackRepo(client), NewPackActivationRepo(client))
			require.NoError(t, packs.Create(ctx, &pack.Pack{Key: "starter", Name: "Starter", Enabled: true, FeatureKeys: []string{"chat"}}))
			cfg := client.pool.Config()
			cfg.ConnConfig.Tracer = &featureReadTrace{afterFirst: func() {
				rule.Enabled = false
				require.NoError(t, features.UpdateRule(ctx, "chat", rule))
				require.NoError(t, packs.Activate(ctx, &pack.Activation{PackKey: "starter", TargetType: pack.TargetTenant, TargetID: "A"}))
			}}
			pool, err := pgxpool.NewWithConfig(ctx, cfg)
			require.NoError(t, err)
			defer pool.Close()
			eng, err := engine.New()
			require.NoError(t, err)
			ev := evaluation.NewService(NewFeatureRepo(&Client{pool: pool}), nil, nil, eng)
			ev.SetPackService(packs)
			attrs := map[string]any{"tenant": map[string]any{"id": "A"}}
			ec := evaluation.EvalContext{Context: attrs}
			run := func() evaluation.Result {
				if mode == "single" {
					return ev.Evaluate(ctx, evaluation.Request{FeatureKey: "chat", Context: attrs}, ec)
				}
				results, err := ev.EvaluateFlags(ctx, ec)
				require.NoError(t, err)
				require.Len(t, results, 1)
				return results[0]
			}
			first := run()
			require.Nil(t, first.Value)
			require.Equal(t, evaluation.ReasonError, first.Reason)
			require.NotNil(t, first.Error)
			require.Equal(t, "PACK_LOOKUP_FAILED", first.Error.Code)
			next := run()
			require.Equal(t, false, next.Value)
			require.Equal(t, evaluation.ReasonDefaultValue, next.Reason)
			require.Equal(t, "starter", next.PackGrant)
		})
	}
}

func TestFeaturePriorityTies(t *testing.T) {
	client, ctx := newIntegrationClient(t)
	repo := NewFeatureRepo(client)
	svc := feature.NewService(repo)
	require.NoError(t, svc.Create(ctx, &feature.Feature{
		Key: "sites", Name: "Sites", Enabled: true, ValueType: feature.ValueTypeNumber, DefaultValue: 0, AccessPolicy: feature.AccessPolicyPublic,
	}))
	now := time.Now().UTC()
	// Restore in reverse order, including two rows created in the same microsecond.
	add := func(id string, created time.Time, value float64) *feature.Rule {
		rule := &feature.Rule{ID: id, Name: id, Enabled: true, Expression: "true", Value: value, CreatedAt: created, UpdatedAt: created}
		require.NoError(t, repo.AddRule(ctx, "sites", rule))
		return rule
	}
	newer := add("00000000-0000-0000-0000-000000000001", now, 1)
	older := now.Add(-time.Second)
	second := add("00000000-0000-0000-0000-000000000003", older, 5)
	first := add("00000000-0000-0000-0000-000000000002", older, 10)
	eng, err := engine.New()
	require.NoError(t, err)
	ev := evaluation.NewService(repo, nil, nil, eng)
	check := func() {
		t.Helper()
		f, err := repo.GetByKey(ctx, "sites")
		require.NoError(t, err)
		require.Len(t, f.Rules, 3)
		require.Equal(t, []string{first.ID, second.ID, newer.ID}, []string{f.Rules[0].ID, f.Rules[1].ID, f.Rules[2].ID})
		res, err := ev.EvaluateFlags(ctx, evaluation.EvalContext{})
		require.NoError(t, err)
		require.Len(t, res, 1)
		require.Equal(t, float64(10), res[0].Value)
	}
	check()
	first.Name = "renamed"
	require.NoError(t, svc.UpdateRule(ctx, "sites", first))
	check()
}
