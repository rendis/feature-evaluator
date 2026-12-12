package postgres

import (
	"context"
	"fmt"
	"time"

	"github.com/rendis/feature-evaluator/internal/domain/securitypolicy"
	"github.com/rendis/feature-evaluator/pkg/apierror"
)

const securityPolicySingletonKey = "global"

// SecurityPolicyRepo implements securitypolicy.Repository using PostgreSQL.
type SecurityPolicyRepo struct {
	client *Client
}

// NewSecurityPolicyRepo creates a new SecurityPolicyRepo.
func NewSecurityPolicyRepo(client *Client) *SecurityPolicyRepo {
	return &SecurityPolicyRepo{client: client}
}

// Get returns the persisted managed security policy or nil when it has not been configured yet.
func (r *SecurityPolicyRepo) Get(ctx context.Context) (*securitypolicy.ManagedPolicy, error) {
	row := r.client.db(ctx).QueryRow(ctx, `
		SELECT cors_origins, updated_at, updated_by
		FROM system_security_policies
		WHERE singleton_key = $1
	`, securityPolicySingletonKey)

	var policy securitypolicy.ManagedPolicy
	var corsOriginsJSON []byte
	if err := row.Scan(
		&corsOriginsJSON,
		&policy.UpdatedAt,
		&policy.UpdatedBy,
	); err != nil {
		if isNoRows(err) {
			return nil, nil
		}
		return nil, fmt.Errorf("find security policy: %w", err)
	}

	if err := decodeJSON(corsOriginsJSON, &policy.CORSOrigins); err != nil {
		return nil, fmt.Errorf("decode security policy cors origins: %w", err)
	}

	return &policy, nil
}

// Upsert replaces the stored managed security policy.
func (r *SecurityPolicyRepo) Upsert(ctx context.Context, policy *securitypolicy.ManagedPolicy, expectedUpdatedAt *time.Time) error {
	corsOriginsJSON, err := jsonBytes(policy.CORSOrigins, "[]")
	if err != nil {
		return fmt.Errorf("marshal security policy cors origins: %w", err)
	}

	db := r.client.db(ctx)
	if expectedUpdatedAt != nil && !expectedUpdatedAt.IsZero() {
		// A versioned update must never recreate a missing policy.
		err = db.QueryRow(ctx, `
			UPDATE system_security_policies
			SET cors_origins = $2::jsonb, updated_by = $3,
			    updated_at = GREATEST(clock_timestamp(), updated_at + INTERVAL '1 microsecond')
			WHERE singleton_key = $1 AND updated_at = $4
			RETURNING updated_at
		`, securityPolicySingletonKey, corsOriginsJSON, policy.UpdatedBy, expectedUpdatedAt).Scan(&policy.UpdatedAt)
	} else {
		// Only unconditional callers may overwrite a concurrent first insert.
		err = db.QueryRow(ctx, `
			INSERT INTO system_security_policies AS p (singleton_key, cors_origins, updated_by)
			VALUES ($1, $2::jsonb, $3)
			ON CONFLICT (singleton_key) DO UPDATE
			SET cors_origins = EXCLUDED.cors_origins, updated_by = EXCLUDED.updated_by,
			    updated_at = GREATEST(clock_timestamp(), p.updated_at + INTERVAL '1 microsecond')
			WHERE $4
			RETURNING updated_at
		`, securityPolicySingletonKey, corsOriginsJSON, policy.UpdatedBy, expectedUpdatedAt == nil).Scan(&policy.UpdatedAt)
	}
	if isNoRows(err) {
		return apierror.NewConflict("security policy changed since it was loaded", "error.securityPolicyConflict")
	}
	if err != nil {
		return fmt.Errorf("upsert security policy: %w", err)
	}

	return nil
}
