package externalapi

import (
	"context"
	"encoding/base64"
	"testing"

	"github.com/rendis/feature-evaluator/internal/domain/workspace"
	"github.com/rendis/feature-evaluator/internal/secrets"
	"github.com/stretchr/testify/require"
)

type secretTestRepository struct {
	Repository
	saved ExternalAPI
}

func (r *secretTestRepository) Create(_ context.Context, api *ExternalAPI) error {
	r.saved = *api
	return nil
}

func (r *secretTestRepository) GetByKey(_ context.Context, _ string) (*ExternalAPI, error) {
	snapshot := r.saved
	return &snapshot, nil
}

func (r *secretTestRepository) Update(_ context.Context, _ string, api *ExternalAPI) error {
	r.saved = *api
	return nil
}

func TestExternalAPIEditPreservesAndRotatesDeclaredValues(t *testing.T) {
	ctx := workspace.WithKey(t.Context(), "workspace")
	cipher, err := secrets.NewCipher(base64.StdEncoding.EncodeToString(make([]byte, 32)))
	require.NoError(t, err)
	repo := &secretTestRepository{}
	svc := NewService(repo, cipher)
	newDefinition := func(key string) *ExternalAPI {
		return &ExternalAPI{
			Key: key, Name: "Fixture", Active: true,
			Request: RequestConfig{
				Method: "GET", URLTemplate: "https://fixture.example.test/check",
				Headers: []HeaderTemplate{
					{KeyTemplate: "X-First", ValueTemplate: "{{secret.first}}"},
					{KeyTemplate: "X-Second", ValueTemplate: "{{secret.second}}"},
				},
			},
			ResponseValidation: ResponseValidation{Mode: ValidationModeHTTPCode},
		}
	}
	initial := newDefinition("initial")
	initial.ExpressionVariables = []ExpressionVariable{{Name: "sample", Type: ParamTypeString}}
	require.NoError(t, svc.Create(ctx, initial, map[string]string{"first": "original-fixture", "second": "retained-fixture"}))

	edit := newDefinition("renamed")
	require.NoError(t, svc.Update(ctx, "initial", edit, map[string]string{"first": "rotated-fixture"}, false))
	resolved, err := svc.DecryptSecrets(ctx, edit)
	require.NoError(t, err)
	require.Equal(t, map[string]string{"first": "rotated-fixture", "second": "retained-fixture"}, resolved)
	require.Equal(t, initial.ExpressionVariables, edit.ExpressionVariables)

	require.Error(t, svc.Update(ctx, "renamed", newDefinition("renamed"), map[string]string{"first": "partial-fixture"}, true))
	require.Equal(t, edit.SecretPayloadEncrypted, repo.saved.SecretPayloadEncrypted)
}
