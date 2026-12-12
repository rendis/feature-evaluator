package postgres

import (
	"context"
	"fmt"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/rendis/feature-evaluator/internal/domain/pack"
	"github.com/rendis/feature-evaluator/pkg/apierror"
)

// PackActivationRepo implements pack.ActivationRepository using PostgreSQL.
type PackActivationRepo struct {
	client *Client
}

// NewPackActivationRepo creates a new PackActivationRepo.
func NewPackActivationRepo(client *Client) *PackActivationRepo {
	return &PackActivationRepo{client: client}
}

// Create inserts a pack activation row.
func (r *PackActivationRepo) Create(ctx context.Context, a *pack.Activation) error {
	if a.ID == "" {
		id, err := newID()
		if err != nil {
			return err
		}
		a.ID = id
	}
	a.WorkspaceKey = wsKey(ctx)

	metadataJSON, err := jsonBytes(a.Metadata, "{}")
	if err != nil {
		return fmt.Errorf("marshal pack activation metadata: %w", err)
	}

	// Lock the selected pack only until the insert completes. Checking existence
	// separately could apply the activation to a replacement with the same key.
	var found, saved bool
	err = r.client.db(ctx).QueryRow(ctx, `
		WITH target AS (
			SELECT id FROM packs WHERE workspace_key = $2 AND key = $3 FOR KEY SHARE
		), saved AS (
			INSERT INTO pack_activations (
				id, workspace_key, pack_id, target_type, target_id, activated_at, activated_by, expires_at, metadata
			)
			SELECT $1, $2, id, $4, $5, $6, $7, $8, $9::jsonb FROM target
			ON CONFLICT (pack_id, target_type, target_id) DO UPDATE
			SET id = EXCLUDED.id, activated_by = EXCLUDED.activated_by, activated_at = EXCLUDED.activated_at,
			    expires_at = EXCLUDED.expires_at, metadata = EXCLUDED.metadata
			WHERE pack_activations.expires_at <= EXCLUDED.activated_at
			RETURNING id
		)
		SELECT EXISTS (SELECT 1 FROM target), EXISTS (SELECT 1 FROM saved)
	`, a.ID, a.WorkspaceKey, a.PackKey, a.TargetType, a.TargetID, a.ActivatedAt, a.ActivatedBy,
		a.ExpiresAt, metadataJSON).Scan(&found, &saved)
	if err != nil {
		return fmt.Errorf("insert pack activation: %w", err)
	}
	if !found {
		return apierror.NewNotFound("pack not found", "error.packNotFound")
	}
	if !saved {
		return apierror.NewConflict("pack is already active for this target", "error.packActivationExists")
	}
	return nil
}

// Delete removes a pack activation by pack key and target.
func (r *PackActivationRepo) Delete(ctx context.Context, packKey string, targetType pack.TargetType, targetID string, expectedID *string) (string, error) {
	var id string
	err := r.client.db(ctx).QueryRow(ctx, `
		DELETE FROM pack_activations pa
		USING packs p
		WHERE pa.pack_id = p.id
		  AND pa.workspace_key = $1
		  AND p.workspace_key = $1
		  AND p.key = $2
		  AND pa.target_type = $3
		  AND pa.target_id = $4
		  AND ($5::uuid IS NULL OR pa.id = $5)
		RETURNING pa.id
	`, wsKey(ctx), packKey, targetType, targetID, expectedID).Scan(&id)
	if isNoRows(err) {
		if expectedID != nil {
			return "", apierror.NewConflict("pack activation changed, reload before deactivating", "error.packActivationConflict")
		}
		return "", apierror.NewNotFound("pack activation not found", "error.packActivationNotFound")
	}
	if err != nil {
		return "", fmt.Errorf("delete pack activation: %w", err)
	}
	return id, nil
}

// ListByPack reads the count and page in one snapshot. A missing pack returns
// no rows, while an empty page keeps the count and a null activation ID.
func (r *PackActivationRepo) ListByPack(ctx context.Context, key, search string, page, pageSize int) (*pack.ActivationListResult, error) {
	const filter = `pa.workspace_key = $1 AND pa.pack_id = p.id
		AND ($3 = '' OR strpos(lower(pa.target_id), lower($3)) > 0)`
	const order = ` ORDER BY pa.activated_at DESC, pa.id DESC`
	var limit *int
	var offset int
	if page != 0 || pageSize != 0 {
		page, pageSize = pack.PageBounds(page, pageSize, 0)
		limit = &pageSize
		offset = pageOffset(page, pageSize)
	}
	rows, err := r.client.db(ctx).Query(ctx, `
		SELECT pa.id, pa.workspace_key, p.key, pa.target_type, pa.target_id,
		       pa.activated_at, pa.activated_by, pa.expires_at, pa.metadata, totals.total
		FROM packs p
		CROSS JOIN LATERAL (SELECT COUNT(*) FROM pack_activations pa WHERE `+filter+`) totals(total)
		LEFT JOIN LATERAL (
			SELECT pa.* FROM pack_activations pa WHERE `+filter+order+`
			LIMIT $4 OFFSET $5
		) pa ON true
		WHERE p.workspace_key = $1 AND p.key = $2`+order, wsKey(ctx), key, strings.TrimSpace(search), limit, offset)
	if err != nil {
		return nil, fmt.Errorf("list pack activations: %w", err)
	}
	defer rows.Close()

	total := int64(-1)
	items, err := scanActivations(rows, &total)
	if err != nil {
		return nil, err
	}
	if total < 0 {
		return nil, apierror.NewNotFound("pack not found", "error.packNotFound")
	}
	if limit == nil {
		page, pageSize = pack.PageBounds(0, 0, len(items))
	}
	return &pack.ActivationListResult{
		Data: items, Page: page, PageSize: pageSize, Total: total, TotalPages: calcTotalPages(total, pageSize),
	}, nil
}

// FindByTarget returns activations for a target.
func (r *PackActivationRepo) FindByTarget(ctx context.Context, targetType pack.TargetType, targetID string) ([]pack.Activation, error) {
	rows, err := r.client.db(ctx).Query(ctx, `
		SELECT pa.id, pa.workspace_key, p.key, pa.target_type, pa.target_id,
		       pa.activated_at, pa.activated_by, pa.expires_at, pa.metadata
		FROM pack_activations pa
		JOIN packs p ON p.id = pa.pack_id
		WHERE pa.workspace_key = $1 AND pa.target_type = $2 AND pa.target_id = $3
		ORDER BY pa.activated_at DESC
	`, wsKey(ctx), targetType, targetID)
	if err != nil {
		return nil, fmt.Errorf("find pack activations by target: %w", err)
	}
	defer rows.Close()

	return scanActivations(rows, nil)
}

// Resolve walks from features to their packs and then to enabled descendants.
// UNION collapses diamonds and prevents cycles from visiting a pair twice.
func (r *PackActivationRepo) Resolve(ctx context.Context, featureKeys []string, target pack.Target) (pack.Matches, error) {
	return r.resolveAt(ctx, featureKeys, target, time.Now().UTC())
}

// Use the application clock for both activation expiry and the trial it caps.
func (r *PackActivationRepo) resolveAt(ctx context.Context, featureKeys []string, target pack.Target, now time.Time) (pack.Matches, error) {
	rows, err := r.client.db(ctx).Query(ctx, `
  WITH RECURSIVE selected AS (
   SELECT id, key, updated_at FROM features WHERE workspace_key = $1 AND key = ANY($2::text[])
  ), membership(feature_id, pack_id) AS (
   SELECT f.id, p.id
   FROM selected f
   JOIN pack_features pf ON pf.feature_id = f.id
   JOIN packs p ON p.id = pf.pack_id
   WHERE p.workspace_key = $1 AND p.enabled
   UNION
   SELECT m.feature_id, child.id
   FROM membership m
   JOIN pack_inheritance i ON i.parent_pack_id = m.pack_id
   JOIN packs child ON child.id = i.pack_id
   WHERE child.workspace_key = $1 AND child.enabled
  )
  SELECT f.key, f.id, f.updated_at, p.key, p.tier_key, count(a.id) > 0,
         CASE WHEN bool_and(a.expires_at IS NOT NULL) THEN max(a.expires_at) END,
         max(least(p.trial_until, a.expires_at)) FILTER (WHERE a.id IS NOT NULL AND p.trial_until IS NOT NULL)
  FROM selected f
  LEFT JOIN membership m ON f.id = m.feature_id
  LEFT JOIN packs p ON p.id = m.pack_id
  LEFT JOIN pack_activations a ON a.pack_id = p.id AND a.workspace_key = $1
   AND (a.expires_at IS NULL OR a.expires_at > $6)
   AND ((a.target_type = 'tenant' AND a.target_id = NULLIF($3, ''))
     OR (a.target_type = 'campus' AND a.target_id = NULLIF($4, ''))
     OR (a.target_type = 'program' AND a.target_id = NULLIF($5, '')))
  GROUP BY f.id, f.key, f.updated_at, p.id
  ORDER BY f.key, p.key
 `, wsKey(ctx), featureKeys, target.TenantID, target.CampusID, target.ProgramID, now)
	if err != nil {
		return nil, fmt.Errorf("resolve pack activations: %w", err)
	}
	defer rows.Close()
	matches := make(pack.Matches, len(featureKeys))
	for rows.Next() {
		var key, id string
		var updatedAt time.Time
		var packKey *string
		var match pack.Match
		if err := rows.Scan(&key, &id, &updatedAt, &packKey, &match.TierKey, &match.Granted, &match.GrantUntil, &match.TrialUntil); err != nil {
			return nil, fmt.Errorf("scan pack activation: %w", err)
		}
		item := matches[key]
		item.FeatureID, item.FeatureUpdatedAt = id, updatedAt
		if packKey != nil {
			match.Key = *packKey
			item.Packs = append(item.Packs, match)
		}
		matches[key] = item
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate pack activations: %w", err)
	}
	return matches, nil
}

func scanActivations(rows pgx.Rows, total *int64) ([]pack.Activation, error) {
	activations := make([]pack.Activation, 0)
	for rows.Next() {
		if total != nil && rows.RawValues()[0] == nil {
			dest := make([]any, len(rows.RawValues()))
			dest[len(dest)-1] = total
			if err := rows.Scan(dest...); err != nil {
				return nil, fmt.Errorf("scan empty activation page: %w", err)
			}
			continue
		}
		var activation pack.Activation
		var metadataJSON []byte
		dest := []any{
			&activation.ID,
			&activation.WorkspaceKey,
			&activation.PackKey,
			&activation.TargetType,
			&activation.TargetID,
			&activation.ActivatedAt,
			&activation.ActivatedBy,
			&activation.ExpiresAt,
			&metadataJSON,
		}
		if total != nil {
			dest = append(dest, total)
		}
		if err := rows.Scan(dest...); err != nil {
			return nil, fmt.Errorf("scan pack activation: %w", err)
		}
		if err := decodeJSON(metadataJSON, &activation.Metadata); err != nil {
			return nil, fmt.Errorf("decode pack activation metadata: %w", err)
		}
		activations = append(activations, activation)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate pack activations: %w", err)
	}

	return activations, nil
}
