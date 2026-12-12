package member

import (
	"context"
	"fmt"
	"log/slog"
	"strings"
	"time"

	"github.com/rendis/feature-evaluator/pkg/apierror"
)

// Service handles member business logic.
type Service struct {
	repo Repository
}

// NewService creates a new member service.
func NewService(repo Repository) *Service {
	return &Service{repo: repo}
}

func validateManagedRole(role Role) error {
	if !role.Valid() {
		return apierror.NewBadRequest("invalid member role", "error.invalidRole")
	}
	if role == RoleOwner {
		return apierror.NewForbidden("use ownership transfer to change owners", "error.forbidden")
	}
	return nil
}

// Create registers a new team member.
func (s *Service) Create(ctx context.Context, m *Member) error {
	if err := validateManagedRole(m.Role); err != nil {
		return err
	}
	m.Email = strings.ToLower(strings.TrimSpace(m.Email))
	now := time.Now().UTC()
	m.CreatedAt = now
	m.UpdatedAt = now
	return s.repo.Create(ctx, m)
}

// GetByID retrieves a member by their ID.
func (s *Service) GetByID(ctx context.Context, id string) (*Member, error) {
	m, err := s.repo.GetByID(ctx, id)
	if err != nil {
		return nil, fmt.Errorf("getting member %s: %w", id, err)
	}
	return m, nil
}

// GetByEmail retrieves a member by email.
func (s *Service) GetByEmail(ctx context.Context, email string) (*Member, error) {
	m, err := s.repo.GetByEmail(ctx, strings.ToLower(strings.TrimSpace(email)))
	if err != nil {
		return nil, fmt.Errorf("getting member by email: %w", err)
	}
	return m, nil
}

// List returns all team members.
func (s *Service) List(ctx context.Context) ([]Member, error) {
	return s.repo.List(ctx)
}

// UpdateRole changes a member's role with ownership protections.
func (s *Service) UpdateRole(ctx context.Context, id string, newRole Role, actorEmail string) error {
	if err := validateManagedRole(newRole); err != nil {
		return err
	}
	if err := s.checkManagedMember(ctx, id, actorEmail); err != nil {
		return err
	}

	return s.repo.UpdateRole(ctx, id, newRole)
}

// Delete removes a member with ownership protections.
func (s *Service) Delete(ctx context.Context, id string) error {
	if err := s.checkManagedMember(ctx, id, ""); err != nil {
		return err
	}
	return s.repo.Delete(ctx, id)
}

// Keep the specific conflict responses. The repository also guards the write
// against a transfer that promotes the target after this check.
func (s *Service) checkManagedMember(ctx context.Context, id, actorEmail string) error {
	target, err := s.GetByID(ctx, id)
	if err != nil || target.Role != RoleOwner {
		return err
	}
	if actorEmail != "" && target.Email == strings.ToLower(strings.TrimSpace(actorEmail)) {
		return apierror.NewSelfDemotion()
	}
	count, err := s.repo.CountByRole(ctx, RoleOwner)
	if err != nil {
		return fmt.Errorf("counting owners: %w", err)
	}
	if count <= 1 {
		return apierror.NewLastOwner()
	}
	return apierror.NewForbidden("owners cannot be changed through member management", "error.forbidden")
}

// ClaimOwnership creates the first member when the requester is eligible for workspace bootstrap.
func (s *Service) ClaimOwnership(ctx context.Context, email, displayName string) (*Member, error) {
	email = strings.ToLower(strings.TrimSpace(email))
	if displayName == "" {
		displayName = email
	}

	now := time.Now().UTC()
	m := &Member{
		Email:       email,
		Role:        RoleOwner,
		DisplayName: displayName,
		AddedBy:     "system",
		CreatedAt:   now,
		UpdatedAt:   now,
	}

	if err := s.repo.ClaimOwnership(ctx, m); err != nil {
		return nil, fmt.Errorf("creating owner member: %w", err)
	}

	slog.Info("first user claimed ownership", "email", email)
	return m, nil
}

// TransferOwnership transfers owner role from one member to another.
func (s *Service) TransferOwnership(ctx context.Context, fromID, toID, actorEmail string) error {
	from, err := s.repo.GetByID(ctx, fromID)
	if err != nil {
		return fmt.Errorf("getting source member %s: %w", fromID, err)
	}
	if from.Role != RoleOwner || from.Email == "" || from.Email != strings.ToLower(strings.TrimSpace(actorEmail)) {
		return apierror.NewForbidden("only owners can transfer ownership", "error.notOwner")
	}

	to, err := s.repo.GetByID(ctx, toID)
	if err != nil {
		return fmt.Errorf("getting target member %s: %w", toID, err)
	}
	if to.Role == RoleOwner {
		return apierror.NewBadRequest("target is already an owner", "error.invalidRole")
	}

	return s.repo.TransferOwnership(ctx, fromID, toID)
}
