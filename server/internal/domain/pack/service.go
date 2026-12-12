package pack

import (
	"context"
	"fmt"
	"strings"
	"time"

	"github.com/rendis/feature-evaluator/internal/domain/resourcekey"
	"github.com/rendis/feature-evaluator/pkg/apierror"
)

// Service handles pack business logic.
type Service struct {
	repo           Repository
	activationRepo ActivationRepository
}

// NewService creates a new pack service.
func NewService(repo Repository, activationRepo ActivationRepository) *Service {
	return &Service{
		repo:           repo,
		activationRepo: activationRepo,
	}
}

// Create creates a new pack after validation.
func (s *Service) Create(ctx context.Context, p *Pack) error {
	p.Key = resourcekey.Normalize(p.Key)
	if !resourcekey.IsValid(p.Key) {
		return apierror.NewBadRequest(
			fmt.Sprintf("invalid pack key format: %s", p.Key),
			"error.invalidPackKey",
		)
	}
	if p.Name == "" {
		return apierror.NewBadRequest("pack name is required", "error.packNameRequired")
	}
	if len(p.FeatureKeys) > MaxFeaturesPerPack {
		return apierror.NewBadRequest(
			fmt.Sprintf("a pack can have at most %d features", MaxFeaturesPerPack),
			"error.tooManyPackFeatures",
		)
	}

	now := time.Now().UTC().Truncate(time.Microsecond)
	p.CreatedAt = now
	p.UpdatedAt = now

	if p.FeatureKeys == nil {
		p.FeatureKeys = []string{}
	}
	if p.InheritsFrom == nil {
		p.InheritsFrom = []string{}
	}

	return s.withInheritance(ctx, p, func(txCtx context.Context) error {
		return s.repo.Create(txCtx, p)
	})
}

// GetByKey retrieves a pack by its unique key.
func (s *Service) GetByKey(ctx context.Context, key string) (*Pack, error) {
	p, err := s.repo.GetByKey(ctx, key)
	if err != nil {
		return nil, fmt.Errorf("getting pack %s: %w", key, err)
	}
	return p, nil
}

// Update updates an existing pack.
func (s *Service) Update(ctx context.Context, p *Pack, expectedUpdatedAt *time.Time) error {
	if p.Name == "" {
		return apierror.NewBadRequest("pack name is required", "error.packNameRequired")
	}
	if len(p.FeatureKeys) > MaxFeaturesPerPack {
		return apierror.NewBadRequest(
			fmt.Sprintf("a pack can have at most %d features", MaxFeaturesPerPack),
			"error.tooManyPackFeatures",
		)
	}

	if p.InheritsFrom == nil {
		p.InheritsFrom = []string{}
	}

	return s.withInheritance(ctx, p, func(txCtx context.Context) error {
		return s.repo.Update(txCtx, p, expectedUpdatedAt)
	})
}

// Delete removes a pack by key.
func (s *Service) Delete(ctx context.Context, key string) error {
	return s.repo.Delete(ctx, key)
}

// List returns all packs.
func (s *Service) List(ctx context.Context) ([]Pack, error) {
	return s.repo.List(ctx)
}

// Toggle enables or disables a pack.
func (s *Service) Toggle(ctx context.Context, key string, enabled bool, updatedBy string) error {
	return s.repo.Toggle(ctx, key, enabled, updatedBy)
}

// ReferencesByFeature loads direct pack and tier references for one feature page.
func (s *Service) ReferencesByFeature(ctx context.Context, ids []string) (map[string]References, error) {
	if len(ids) == 0 {
		return nil, nil
	}
	return s.repo.ReferencesByFeature(ctx, ids)
}

// Activate creates a pack activation for a target.
func (s *Service) Activate(ctx context.Context, a *Activation) error {
	if !ValidTargetType(string(a.TargetType)) {
		return apierror.NewBadRequest(
			fmt.Sprintf("invalid target type: %s", a.TargetType),
			"error.invalidTargetType",
		)
	}
	if strings.TrimSpace(a.TargetID) == "" {
		return apierror.NewBadRequest("target ID is required", "error.targetIdRequired")
	}

	a.ActivatedAt = time.Now().UTC().Truncate(time.Microsecond)
	if a.ExpiresAt != nil && !a.ExpiresAt.Truncate(time.Microsecond).After(a.ActivatedAt) {
		return apierror.NewBadRequest("expiresAt must be in the future", "error.invalidExpiresAt")
	}

	return s.activationRepo.Create(ctx, a)
}

// Deactivate returns the ID of the assignment actually removed, including for legacy callers.
func (s *Service) Deactivate(ctx context.Context, packKey string, targetType TargetType, targetID string, expectedID *string) (string, error) {
	if !ValidTargetType(string(targetType)) {
		return "", apierror.NewBadRequest("invalid target type", "error.invalidTargetType")
	}
	return s.activationRepo.Delete(ctx, packKey, targetType, targetID, expectedID)
}

// ListActivations includes expired activations so administrators can inspect them.
func (s *Service) ListActivations(ctx context.Context, key, search string, page, pageSize int) (*ActivationListResult, error) {
	return s.activationRepo.ListByPack(ctx, key, search, page, pageSize)
}

// FindByTarget returns all activations for a given target.
func (s *Service) FindByTarget(ctx context.Context, targetType TargetType, targetID string) ([]Activation, error) {
	return s.activationRepo.FindByTarget(ctx, targetType, targetID)
}

// Resolve reads current pack membership and activation state in one database snapshot.
func (s *Service) Resolve(ctx context.Context, featureKeys []string, target Target) (Matches, error) {
	if len(featureKeys) == 0 {
		return nil, nil
	}
	return s.activationRepo.Resolve(ctx, featureKeys, target)
}

// Adding edges on distinct packs can form a cycle even if both versions match.
// Keep the graph stable between validation and persistence.
func (s *Service) withInheritance(ctx context.Context, p *Pack, save func(context.Context) error) error {
	if len(p.InheritsFrom) == 0 {
		return save(ctx)
	}
	return s.repo.WithInheritanceLock(ctx, func(txCtx context.Context) error {
		if err := s.validateInheritance(txCtx, p.Key, p.InheritsFrom); err != nil {
			return err
		}
		return save(txCtx)
	})
}

// validateInheritance checks parent packs exist and that no cycle would be created.
func (s *Service) validateInheritance(ctx context.Context, packKey string, parentKeys []string) error {
	allInheritance, err := s.repo.ListAllInheritance(ctx)
	if err != nil {
		return fmt.Errorf("loading inheritance graph: %w", err)
	}

	for _, key := range parentKeys {
		if _, ok := allInheritance[key]; !ok {
			return apierror.NewBadRequest(
				fmt.Sprintf("parent pack %q does not exist", key),
				"error.packNotFound",
			)
		}
	}

	if err := DetectCycle(packKey, parentKeys, allInheritance); err != nil {
		return apierror.NewBadRequest(err.Error(), "error.packInheritanceCycle")
	}

	return nil
}

// UniqueTierKeys preserves the first occurrence of each pack tier.
func UniqueTierKeys(keys []string) []string {
	seen := make(map[string]bool, len(keys))
	result := make([]string, 0, len(keys))
	for _, k := range keys {
		if !seen[k] {
			seen[k] = true
			result = append(result, k)
		}
	}
	return result
}
