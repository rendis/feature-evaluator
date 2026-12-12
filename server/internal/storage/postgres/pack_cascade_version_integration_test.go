package postgres

import (
	"context"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/rendis/feature-evaluator/internal/domain/feature"
	"github.com/rendis/feature-evaluator/internal/domain/pack"
	"github.com/rendis/feature-evaluator/internal/domain/workspace"
	"github.com/rendis/feature-evaluator/pkg/apierror"
	"github.com/stretchr/testify/require"
)

func TestPackVersionAfterCascadeDeletion(t *testing.T) {
	client, baseCtx := newIntegrationClient(t)
	for _, relation := range []string{"parent", "feature"} {
		t.Run(relation, func(t *testing.T) {
			ctx := withCascadeTestWorkspace(baseCtx, t, client)
			packs := pack.NewService(NewPackRepo(client), NewPackActivationRepo(client))
			features := feature.NewService(NewFeatureRepo(client))
			dependent := &pack.Pack{Key: "ampliado", Name: "Ampliado", Enabled: true}
			switch relation {
			case "parent":
				createCascadeTestPack(ctx, t, packs, "inicial")
				dependent.InheritsFrom = []string{"inicial"}
			case "feature":
				createCascadeTestFeature(ctx, t, features, "chat")
				dependent.FeatureKeys = []string{"chat"}
			}
			require.NoError(t, packs.Create(ctx, dependent))
			unrelated := createCascadeTestPack(ctx, t, packs, "other")
			stale, err := packs.GetByKey(ctx, dependent.Key)
			require.NoError(t, err)

			assertCascadeRejectsStaleSave(ctx, t, client, packs, features, relation, stale)
			fresh, err := packs.GetByKey(ctx, dependent.Key)
			require.NoError(t, err)
			require.True(t, fresh.UpdatedAt.After(stale.UpdatedAt))
			require.Equal(t, dependent.Name, fresh.Name)
			require.Empty(t, fresh.FeatureKeys)
			require.Empty(t, fresh.InheritsFrom)
			untouched, err := packs.GetByKey(ctx, unrelated.Key)
			require.NoError(t, err)
			require.True(t, untouched.UpdatedAt.Equal(unrelated.UpdatedAt))
		})
	}
}

func assertCascadeRejectsStaleSave(
	ctx context.Context, t *testing.T, client *Client, packs *pack.Service,
	features *feature.Service, relation string, stale *pack.Pack,
) {
	t.Helper()
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	tx, err := client.pool.Begin(ctx)
	require.NoError(t, err)
	defer func() { _ = tx.Rollback(context.Background()) }()
	txCtx := withTx(ctx, tx)
	switch relation {
	case "parent":
		require.NoError(t, packs.Delete(txCtx, "inicial"))
		createCascadeTestPack(txCtx, t, packs, "inicial")
	case "feature":
		require.NoError(t, features.Delete(txCtx, "chat"))
		createCascadeTestFeature(txCtx, t, features, "chat")
	}

	stale.Name = "Unrelated metadata edit"
	version := stale.UpdatedAt
	saved := make(chan error, 1)
	go func() { saved <- packs.Update(ctx, stale, &version) }()
	waitForCascadeWriteLock(ctx, t, client, tx.Conn().PgConn().PID())
	require.NoError(t, tx.Commit(ctx))

	var apiErr *apierror.APIError
	require.ErrorAs(t, <-saved, &apiErr)
	require.Equal(t, 409, apiErr.HTTPStatus)
	require.Equal(t, "error.packVersionConflict", apiErr.MessageKey)
}

func TestPackVersionWhenFeatureDeleteWaitsForAssociation(t *testing.T) {
	client, baseCtx := newIntegrationClient(t)
	ctx := withCascadeTestWorkspace(baseCtx, t, client)
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	packs := pack.NewService(NewPackRepo(client), NewPackActivationRepo(client))
	features := feature.NewService(NewFeatureRepo(client))
	p := createCascadeTestPack(ctx, t, packs, "ampliado")
	createCascadeTestFeature(ctx, t, features, "chat")

	tx, err := client.pool.Begin(ctx)
	require.NoError(t, err)
	defer func() { _ = tx.Rollback(context.Background()) }()
	p.FeatureKeys = []string{"chat"}
	version := p.UpdatedAt
	require.NoError(t, packs.Update(withTx(ctx, tx), p, &version))

	deleted := make(chan error, 1)
	go func() { deleted <- features.Delete(ctx, "chat") }()
	waitForCascadeWriteLock(ctx, t, client, tx.Conn().PgConn().PID())
	require.NoError(t, tx.Commit(ctx))
	require.NoError(t, <-deleted)

	fresh, err := packs.GetByKey(ctx, p.Key)
	require.NoError(t, err)
	require.Empty(t, fresh.FeatureKeys)
	require.True(t, fresh.UpdatedAt.After(p.UpdatedAt))
}

func withCascadeTestWorkspace(ctx context.Context, t *testing.T, client *Client) context.Context {
	t.Helper()
	ws := &workspace.Workspace{Key: "pack_cascade_" + uuid.NewString(), Name: "Pack cascade test"}
	require.NoError(t, workspace.NewService(NewWorkspaceRepo(client)).Create(ctx, ws))
	return workspace.WithKey(ctx, ws.Key)
}

func createCascadeTestPack(ctx context.Context, t *testing.T, svc *pack.Service, key string) *pack.Pack {
	t.Helper()
	p := &pack.Pack{Key: key, Name: key, Enabled: true}
	require.NoError(t, svc.Create(ctx, p))
	return p
}

func createCascadeTestFeature(ctx context.Context, t *testing.T, svc *feature.Service, key string) {
	t.Helper()
	require.NoError(t, svc.Create(ctx, &feature.Feature{
		Key: key, Name: key, Enabled: true, AccessPolicy: feature.AccessPolicyPublic,
		ValueType: feature.ValueTypeBoolean, DefaultValue: false,
	}))
}

func waitForCascadeWriteLock(ctx context.Context, t *testing.T, client *Client, pid uint32) {
	t.Helper()
	require.Eventually(t, func() bool {
		var blocked bool
		err := client.pool.QueryRow(ctx, `
			SELECT EXISTS (
				SELECT 1 FROM pg_stat_activity
				WHERE datname = current_database() AND $1 = ANY (pg_blocking_pids(pid))
			)
		`, pid).Scan(&blocked)
		return err == nil && blocked
	}, 5*time.Second, 10*time.Millisecond)
}
