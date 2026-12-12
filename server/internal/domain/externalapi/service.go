package externalapi

import (
	"context"
	"fmt"
	"maps"
	"strings"
	"time"

	"github.com/rendis/feature-evaluator/internal/domain/resourcekey"
	"github.com/rendis/feature-evaluator/internal/domain/workspace"
	"github.com/rendis/feature-evaluator/pkg/apierror"
)

// Service handles reusable external API business logic.
type Service struct {
	repo   Repository
	cipher SecretCipher
}

// NewService creates a new external API service.
func NewService(repo Repository, cipher SecretCipher) *Service {
	return &Service{repo: repo, cipher: cipher}
}

// Create validates and stores a new reusable external API.
func (s *Service) Create(ctx context.Context, api *ExternalAPI, secretPayload map[string]string) error {
	api.Key = resourcekey.Normalize(api.Key)
	if !resourcekey.IsValid(api.Key) {
		return apierror.NewBadRequest("invalid external api key format", "error.invalidExternalAPIKey")
	}
	if err := Validate(api); err != nil {
		return err
	}

	mergedSecrets, err := s.mergeDraftSecrets(nil, api, secretPayload, true)
	if err != nil {
		return err
	}

	api.WorkspaceKey = workspace.KeyFromContext(ctx)
	api.Version = 1
	now := time.Now().UTC()
	api.CreatedAt = now
	api.UpdatedAt = now
	if len(mergedSecrets) > 0 {
		ciphertext, encErr := s.cipher.EncryptMap(mergedSecrets, secretAAD(api.WorkspaceKey, api.Key))
		if encErr != nil {
			return fmt.Errorf("encrypting external api secret payload: %w", encErr)
		}
		api.SecretPayloadEncrypted = ciphertext
		api.HasSecrets = true
	}

	return s.repo.Create(ctx, api)
}

// GetByKey retrieves one reusable external API without exposing secrets.
func (s *Service) GetByKey(ctx context.Context, key string) (*ExternalAPI, error) {
	return s.repo.GetByKey(ctx, resourcekey.Normalize(key))
}

// List returns all reusable external APIs in the current workspace.
func (s *Service) List(ctx context.Context) ([]ExternalAPI, error) {
	return s.repo.List(ctx)
}

// Update persists changes, including key renames and secret rotation/merge.
func (s *Service) Update(
	ctx context.Context,
	currentKey string,
	api *ExternalAPI,
	secretPayload map[string]string,
	replaceSecret bool,
) error {
	currentKey = resourcekey.Normalize(currentKey)
	existing, err := s.repo.GetByKey(ctx, currentKey)
	if err != nil {
		return err
	}
	if (api.ID != "" && api.ID != existing.ID) ||
		(api.Version != 0 && api.Version != existing.Version) {
		return apierror.NewConflict("external api changed since it was loaded", "error.externalAPIConflict")
	}

	api.Key = resourcekey.Normalize(api.Key)
	if !resourcekey.IsValid(api.Key) {
		return apierror.NewBadRequest("invalid external api key format", "error.invalidExternalAPIKey")
	}
	if api.ExpressionVariables == nil {
		api.ExpressionVariables = existing.ExpressionVariables
	}
	if err := Validate(api); err != nil {
		return err
	}

	mergedSecrets, err := s.mergeDraftSecrets(existing, api, secretPayload, replaceSecret)
	if err != nil {
		return err
	}

	existing.Key = api.Key
	existing.Name = strings.TrimSpace(api.Name)
	existing.Active = api.Active
	existing.Request = api.Request
	existing.Params = api.Params
	existing.ExpressionVariables = api.ExpressionVariables
	existing.ResponseValidation = api.ResponseValidation
	existing.UpdatedAt = time.Now().UTC()
	existing.UpdatedBy = api.UpdatedBy

	if len(mergedSecrets) == 0 {
		existing.SecretPayloadEncrypted = ""
		existing.HasSecrets = false
	} else {
		ciphertext, encErr := s.cipher.EncryptMap(mergedSecrets, secretAAD(existing.WorkspaceKey, existing.Key))
		if encErr != nil {
			return fmt.Errorf("encrypting external api secret payload: %w", encErr)
		}
		existing.SecretPayloadEncrypted = ciphertext
		existing.HasSecrets = true
	}

	if err := s.repo.Update(ctx, currentKey, existing); err != nil {
		return err
	}
	*api = *existing
	return nil
}

// DecryptSecrets decrypts and returns the secret payload for the given API.
func (s *Service) DecryptSecrets(_ context.Context, api *ExternalAPI) (map[string]string, error) {
	if api.SecretPayloadEncrypted == "" {
		return nil, nil
	}
	return s.cipher.DecryptMap(api.SecretPayloadEncrypted, secretAAD(api.WorkspaceKey, api.Key))
}

// Delete removes a reusable external API when no rules reference it.
func (s *Service) Delete(ctx context.Context, key string) error {
	return s.repo.Delete(ctx, resourcekey.Normalize(key))
}

// ResolveDraftSecrets validates a draft and returns the merged plaintext secrets needed for tests.
func (s *Service) ResolveDraftSecrets(
	ctx context.Context,
	currentKey string,
	api *ExternalAPI,
	secretPayload map[string]string,
	replaceSecret bool,
) (map[string]string, error) {
	currentKey = resourcekey.Normalize(currentKey)
	api.Key = resourcekey.Normalize(api.Key)
	if !resourcekey.IsValid(api.Key) {
		return nil, apierror.NewBadRequest("invalid external api key format", "error.invalidExternalAPIKey")
	}
	if err := Validate(api); err != nil {
		return nil, err
	}
	var existing *ExternalAPI
	if currentKey != "" {
		var err error
		existing, err = s.repo.GetByKey(ctx, currentKey)
		if err != nil {
			return nil, err
		}
	}
	return s.mergeDraftSecrets(existing, api, secretPayload, replaceSecret)
}

func (s *Service) mergeDraftSecrets(
	existing, api *ExternalAPI,
	secretPayload map[string]string,
	replaceSecret bool,
) (map[string]string, error) {
	merged := map[string]string{}
	if existing != nil && existing.SecretPayloadEncrypted != "" && !replaceSecret {
		existingSecrets, err := s.cipher.DecryptMap(
			existing.SecretPayloadEncrypted,
			secretAAD(existing.WorkspaceKey, existing.Key),
		)
		if err != nil {
			return nil, fmt.Errorf("decrypting external api secret payload: %w", err)
		}
		maps.Copy(merged, existingSecrets)
	}
	for key, value := range secretPayload {
		trimmedKey := strings.TrimSpace(key)
		if trimmedKey == "" {
			continue
		}
		merged[trimmedKey] = value
	}
	if err := validateRequiredSecrets(api, merged); err != nil {
		return nil, err
	}
	return merged, nil
}

func validateRequiredSecrets(api *ExternalAPI, secrets map[string]string) error {
	_, secretRefs := CollectTemplateReferences(api.Request)
	for key := range secretRefs {
		if strings.TrimSpace(secrets[key]) == "" {
			return apierror.NewBadRequest(
				fmt.Sprintf("missing secret payload value for %q", key),
				"error.invalidExternalAPISecret",
			)
		}
	}
	return nil
}

func secretAAD(workspaceKey, apiKey string) string {
	return workspaceKey + ":" + apiKey + ":externalApi"
}
