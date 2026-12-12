package postgres

import (
	"context"
	"fmt"

	"github.com/rendis/feature-evaluator/internal/domain/externalapi"
	"github.com/rendis/feature-evaluator/internal/domain/feature"
	"github.com/rendis/feature-evaluator/pkg/apierror"
)

// JSON bindings have no foreign key. Lock the definitions in a stable order
// through rule commit, including rules created by copying a feature.
func (r *FeatureRepo) ruleBindingsJSON(ctx context.Context, bindings []feature.ExternalAPIBinding) ([]byte, error) {
	if len(bindings) == 0 {
		return []byte("[]"), nil
	}
	keys := make([]string, len(bindings))
	byKey := make(map[string]feature.ExternalAPIBinding, len(bindings))
	for i, b := range bindings {
		if _, duplicate := byKey[b.ExternalAPIKey]; duplicate {
			return nil, apierror.NewBadRequest("duplicate external API binding", "error.invalidExternalAPIParam")
		}
		keys[i] = b.ExternalAPIKey
		byKey[b.ExternalAPIKey] = b
	}
	rows, err := r.client.db(ctx).Query(ctx, `
		SELECT key, params, expression_variables FROM external_apis
		WHERE workspace_key = $1 AND key = ANY($2)
		ORDER BY key FOR SHARE
	`, wsKey(ctx), keys)
	if err != nil {
		return nil, fmt.Errorf("lock rule external APIs: %w", err)
	}
	defer rows.Close()
	for rows.Next() {
		var api externalapi.ExternalAPI
		if err := rows.Scan(&api.Key, &api.Params, &api.ExpressionVariables); err != nil {
			return nil, fmt.Errorf("read external API inputs: %w", err)
		}
		if err := byKey[api.Key].ValidateMapping(&api); err != nil {
			return nil, err
		}
		delete(byKey, api.Key)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("read rule external APIs: %w", err)
	}
	if len(byKey) > 0 {
		return nil, apierror.NewBadRequest("external API not found", "error.externalApiNotFound")
	}
	return jsonBytes(bindings, "[]")
}

// Wait for in-flight rule writes, then use a fresh READ COMMITTED snapshot.
// Combining these statements would miss writes committed while waiting for the lock.
func (r *ExternalAPIRepo) checkRuleReferences(ctx context.Context, key string, next *externalapi.ExternalAPI) error {
	if err := r.lockReferenceTarget(ctx, key, next); err != nil {
		return err
	}
	rows, err := r.client.db(ctx).Query(ctx, `
		SELECT fr.external_validation FROM feature_rules fr
		JOIN features f ON f.id = fr.feature_id
		WHERE f.workspace_key = $1
		  AND fr.external_validation @> jsonb_build_array(jsonb_build_object('externalApiKey', $2::text))
	`, wsKey(ctx), key)
	if err != nil {
		return fmt.Errorf("list external API references: %w", err)
	}
	defer rows.Close()
	for rows.Next() {
		if next == nil || next.Key != key {
			return apierror.NewConflict("external API is used by rules", "error.externalApiInUse")
		}
		var bindings []feature.ExternalAPIBinding
		if err := rows.Scan(&bindings); err != nil {
			return fmt.Errorf("read external API bindings: %w", err)
		}
		for _, b := range bindings {
			if b.ExternalAPIKey == key && b.ValidateMapping(next) != nil {
				return apierror.NewConflict("update rule mappings before requiring new external API inputs", "error.externalApiInUse")
			}
		}
	}
	return rows.Err()
}

func (r *ExternalAPIRepo) lockReferenceTarget(ctx context.Context, key string, next *externalapi.ExternalAPI) error {
	var id string
	var version int
	err := r.client.db(ctx).QueryRow(ctx, `
		SELECT id, version FROM external_apis
		WHERE workspace_key = $1 AND key = $2 FOR UPDATE
	`, wsKey(ctx), key).Scan(&id, &version)
	if isNoRows(err) && next == nil {
		return apierror.NewNotFound("external api not found", "error.externalAPINotFound")
	}
	if err != nil && !isNoRows(err) {
		return fmt.Errorf("lock external API: %w", err)
	}
	if next != nil && (isNoRows(err) || id != next.ID || version != next.Version) {
		return apierror.NewConflict("external api changed since it was loaded", "error.externalAPIConflict")
	}
	return nil
}
