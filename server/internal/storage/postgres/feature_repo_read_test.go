package postgres

import (
	"context"
	"testing"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/rendis/feature-evaluator/internal/domain/feature"
	"github.com/stretchr/testify/require"
)

// Commit an edit from a second pool immediately after the first SELECT.
type featureReadTrace struct {
	reads      int
	afterFirst func()
}

func (*featureReadTrace) TraceQueryStart(ctx context.Context, _ *pgx.Conn, _ pgx.TraceQueryStartData) context.Context {
	return ctx
}

func (tr *featureReadTrace) TraceQueryEnd(_ context.Context, _ *pgx.Conn, data pgx.TraceQueryEndData) {
	if data.CommandTag.Select() {
		tr.reads++
		if tr.reads == 1 {
			tr.afterFirst()
		}
	}
}

func TestFeatureReadSnapshot(t *testing.T) {
	client, ctx := newIntegrationClient(t)
	writer := feature.NewService(NewFeatureRepo(client))
	trace := &featureReadTrace{}
	cfg := client.pool.Config()
	cfg.ConnConfig.Tracer = trace
	pool, err := pgxpool.NewWithConfig(ctx, cfg)
	require.NoError(t, err)
	defer pool.Close()
	reader := NewFeatureRepo(&Client{pool: pool})

	for _, mode := range []string{"single", "enabled", "list", "summary"} {
		t.Run(mode, func(t *testing.T) {
			f := &feature.Feature{
				Key: mode, Name: "old", Enabled: true, Environments: []string{}, Tags: []string{"old"},
				ValueType: feature.ValueTypeBoolean, DefaultValue: false, AccessPolicy: feature.AccessPolicyPublic,
			}
			require.NoError(t, writer.Create(ctx, f))
			trace.reads = 0
			trace.afterFirst = func() {
				require.NoError(t, client.WithinTx(ctx, func(txCtx context.Context) error {
					f.Name, f.Tags, f.Enabled = "new", []string{"new"}, false
					if err := writer.Update(txCtx, f); err != nil {
						return err
					}
					return writer.AddRule(txCtx, mode, &feature.Rule{Name: "new", Enabled: true, Expression: "true", Value: true})
				}))
			}
			got := readSnapshotFeature(ctx, t, reader, mode)
			require.Equal(t, "old", got.Name)
			require.Equal(t, []string{"old"}, got.Tags)
			require.Empty(t, got.Rules)
			require.Zero(t, got.RuleCount)
			require.Equal(t, 1, trace.reads)
			fresh, err := writer.GetByKey(ctx, mode)
			require.NoError(t, err)
			require.False(t, fresh.Enabled)
			require.Len(t, fresh.Rules, 1)
		})
	}
}

func readSnapshotFeature(ctx context.Context, t *testing.T, reader *FeatureRepo, mode string) *feature.Feature {
	t.Helper()
	switch mode {
	case "single":
		got, err := reader.GetByKey(ctx, mode)
		require.NoError(t, err)
		return got
	case "enabled":
		all, err := reader.ListEnabled(ctx)
		require.NoError(t, err)
		require.Len(t, all, 1)
		return &all[0]
	default:
		enabled := true
		params := feature.ListParams{Page: 1, PageSize: 1, Search: mode, Enabled: &enabled}
		if mode == "summary" {
			params.View = feature.ListViewSummary
		}
		page, err := reader.List(ctx, params)
		require.NoError(t, err)
		require.EqualValues(t, 1, page.Total)
		require.Len(t, page.Data, 1)
		return &page.Data[0]
	}
}

func TestFeatureReadPages(t *testing.T) {
	client, ctx := newIntegrationClient(t)
	svc := feature.NewService(NewFeatureRepo(client))
	for _, key := range []string{"zulu", "delta", "echo"} {
		require.NoError(t, svc.Create(ctx, &feature.Feature{
			Key: key, Name: "same", Enabled: true, Tags: []string{"second", "first"}, AccessPolicy: feature.AccessPolicyPublic,
			ValueType: feature.ValueTypeBoolean, DefaultValue: false,
			Rules: []feature.Rule{{Name: "rule", Enabled: true, Expression: "true", Value: true}},
		}))
	}
	for _, view := range []feature.ListView{feature.ListViewDefault, feature.ListViewSummary} {
		for i, want := range []string{"delta", "echo", "zulu", ""} {
			got, err := svc.List(ctx, feature.ListParams{
				View: view, SortBy: "name", SortOrder: "desc", PageSize: 1, Page: i + 1, Tags: []string{"first", "second"},
			})
			require.NoError(t, err)
			require.EqualValues(t, 3, got.Total)
			require.Equal(t, 3, got.TotalPages)
			if want == "" {
				require.Equal(t, []feature.Feature{}, got.Data)
				continue
			}
			require.Len(t, got.Data, 1)
			require.Equal(t, want, got.Data[0].Key)
			require.Equal(t, []string{"second", "first"}, got.Data[0].Tags)
			if view == feature.ListViewSummary {
				require.Equal(t, 1, got.Data[0].RuleCount)
				require.Empty(t, got.Data[0].Rules)
			} else {
				require.Len(t, got.Data[0].Rules, 1)
			}
		}
	}
}

func TestFeatureReadTypes(t *testing.T) {
	client, ctx := newIntegrationClient(t)
	cfg := client.pool.Config()
	cfg.ConnConfig.DefaultQueryExecMode = pgx.QueryExecModeSimpleProtocol
	pool, err := pgxpool.NewWithConfig(ctx, cfg)
	require.NoError(t, err)
	defer pool.Close()
	svc := feature.NewService(NewFeatureRepo(client))
	simple := NewFeatureRepo(&Client{pool: pool})
	for kind, value := range map[feature.ValueType]any{
		feature.ValueTypeBoolean: false, feature.ValueTypeString: "42", feature.ValueTypeNumber: 42.5,
		feature.ValueTypeJSON: map[string]any{"enabled": true, "threshold": 3.25},
	} {
		key := string(kind)
		rollout := 25
		bindings := feature.SourceBindings{Segments: []feature.SegmentSourceBinding{{SegmentKey: "students", LookupPath: "user.id"}}}
		require.NoError(t, svc.Create(ctx, &feature.Feature{
			Key: key, Name: key, Enabled: true, AccessPolicy: feature.AccessPolicyPublic,
			ValueType: kind, DefaultValue: value, TrialValue: value,
			Rules: []feature.Rule{
				{Name: "late", Priority: 2, Enabled: true, Expression: "true", Value: value},
				{Name: "early", Priority: 1, Enabled: true, Expression: "true", Value: value, RolloutPercentage: &rollout, SourceBindings: bindings},
			},
		}))
		for _, reader := range []*FeatureRepo{NewFeatureRepo(client), simple} {
			f, err := reader.GetByKey(ctx, key)
			require.NoError(t, err)
			require.Equal(t, value, f.DefaultValue)
			require.Equal(t, value, f.TrialValue)
			require.Len(t, f.Rules, 2)
			require.Equal(t, "early", f.Rules[0].Name)
			require.Equal(t, value, f.Rules[0].Value)
			require.Equal(t, &rollout, f.Rules[0].RolloutPercentage)
			require.Equal(t, bindings, f.Rules[0].SourceBindings)
		}
	}
}

func TestFeatureSearchByNameAndEffectiveEnvironment(t *testing.T) {
	client, ctx := newIntegrationClient(t)
	svc := feature.NewService(NewFeatureRepo(client))
	for key, envs := range map[string][]string{"all_scopes": nil, "selected": {"dev", "production"}, "other": {"uat"}} {
		require.NoError(t, svc.Create(ctx, &feature.Feature{
			Key: key, Name: "Cobertura 100%_Activa", Enabled: true, Environments: envs,
			ValueType: feature.ValueTypeBoolean, DefaultValue: false, AccessPolicy: feature.AccessPolicyPublic,
		}))
	}
	for _, view := range []feature.ListView{feature.ListViewSummary, feature.ListViewDefault} {
		for _, test := range []struct {
			search, env string
			keys        []string
		}{
			{"", "production", []string{"all_scopes", "selected"}},
			{"COBERtura", "", []string{"all_scopes", "other", "selected"}},
			{"100%_aC", "uat", []string{"all_scopes", "other"}},
			{"SELECTED", "dev", []string{"selected"}},
			{"cob%", "", nil},
		} {
			page, err := svc.List(ctx, feature.ListParams{View: view, Environment: test.env, Search: test.search})
			require.NoError(t, err)
			keys := make([]string, 0, len(page.Data))
			for _, flag := range page.Data {
				keys = append(keys, flag.Key)
			}
			require.ElementsMatch(t, test.keys, keys, "view=%s env=%s search=%q", view, test.env, test.search)
			require.EqualValues(t, len(test.keys), page.Total)
		}
	}
}
