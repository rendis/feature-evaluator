package pack

import (
	"fmt"
	"slices"
	"time"
)

// TargetType represents the scope of a pack activation.
type TargetType string

// Supported target types.
const (
	TargetTenant  TargetType = "tenant"
	TargetCampus  TargetType = "campus"
	TargetProgram TargetType = "program"
)

// ValidTargetType returns true if the target type is one of the supported types.
func ValidTargetType(t string) bool {
	switch TargetType(t) {
	case TargetTenant, TargetCampus, TargetProgram:
		return true
	default:
		return false
	}
}

// MaxFeaturesPerPack is the maximum number of feature keys allowed in a pack.
const MaxFeaturesPerPack = 50

// Pack represents a collection of feature flags bundled together.
type Pack struct {
	ID           string         `json:"id"`
	WorkspaceKey string         `json:"workspaceKey"`
	Key          string         `json:"key"`
	Name         string         `json:"name"`
	Description  string         `json:"description"`
	FeatureKeys  []string       `json:"featureKeys"`
	Enabled      bool           `json:"enabled"`
	Metadata     map[string]any `json:"metadata,omitempty"`
	CreatedAt    time.Time      `json:"createdAt"`
	UpdatedAt    time.Time      `json:"updatedAt"`
	CreatedBy    string         `json:"createdBy"`
	UpdatedBy    string         `json:"updatedBy"`
	TierKey      *string        `json:"tierKey,omitempty"`
	InheritsFrom []string       `json:"inheritsFrom,omitempty"`
	TrialUntil   *time.Time     `json:"trialUntil,omitempty"`
}

// Reference contains the direct membership data shown in the feature catalog.
type Reference struct {
	Key     string
	Name    string
	TierKey *string
}

type References []Reference

// TierKeys returns the tiers of direct packs in display order.
func (refs References) TierKeys() []string {
	keys := make([]string, 0, len(refs))
	for _, ref := range refs {
		if ref.TierKey != nil && *ref.TierKey != "" {
			keys = append(keys, *ref.TierKey)
		}
	}
	return keys
}

// Activation represents the activation of a pack for a specific target.
type Activation struct {
	ID           string         `json:"id"`
	WorkspaceKey string         `json:"workspaceKey"`
	PackKey      string         `json:"packKey"`
	TargetType   TargetType     `json:"targetType"`
	TargetID     string         `json:"targetId"`
	ActivatedAt  time.Time      `json:"activatedAt"`
	ActivatedBy  string         `json:"activatedBy"`
	ExpiresAt    *time.Time     `json:"expiresAt,omitempty"`
	Metadata     map[string]any `json:"metadata,omitempty"`
}

// Target identifies the scopes supplied for one evaluation.
type Target struct {
	TenantID  string
	CampusID  string
	ProgramID string
}

// Match describes an enabled pack containing a feature, directly or by inheritance.
// TrialUntil is limited to the targeted activation's lifetime.
type Match struct {
	Key     string
	TierKey *string
	Granted bool
	// A nil deadline on an active grant means at least one matching activation never expires.
	GrantUntil *time.Time
	TrialUntil *time.Time
}

// FeatureMatches preserves the identity and revision even when a feature has no enabled packs.
type FeatureMatches struct {
	FeatureID        string
	FeatureUpdatedAt time.Time
	Packs            []Match
}

// Matches maps each existing feature key to its packs, ordered by pack key.
type Matches map[string]FeatureMatches

// ForFeature checks a shared lookup against the flag and the time of this
// evaluation. Workers may reach the same snapshot on either side of expiry.
func (matches Matches) ForFeature(key, id string, updatedAt, now time.Time) ([]Match, error) {
	feature, found := matches[key]
	if !found || feature.FeatureID != id || !feature.FeatureUpdatedAt.Equal(updatedAt) {
		return nil, fmt.Errorf("feature changed during pack lookup")
	}
	source := feature.Packs
	result := source
	copied := false
	for i := range source {
		deadline := source[i].GrantUntil
		if deadline == nil || now.Before(*deadline) {
			continue
		}
		if !copied {
			result = slices.Clone(source)
			copied = true
		}
		result[i].Granted = false
		result[i].TrialUntil = nil
	}
	return result, nil
}
