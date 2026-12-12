package postgres

import (
	"context"
	"fmt"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/rendis/feature-evaluator/internal/domain/feature"
	"github.com/rendis/feature-evaluator/pkg/apierror"
)

// FeatureRepo implements feature.Repository using PostgreSQL.
type FeatureRepo struct {
	client *Client
}

// NewFeatureRepo creates a new FeatureRepo.
func NewFeatureRepo(client *Client) *FeatureRepo {
	return &FeatureRepo{client: client}
}

// Create inserts a feature and its tag/rule relations.
func (r *FeatureRepo) Create(ctx context.Context, f *feature.Feature) error { //nolint:gocognit,funlen // multi-step feature creation
	if f.ID == "" {
		id, err := newID()
		if err != nil {
			return err
		}
		f.ID = id
	}
	f.WorkspaceKey = wsKey(ctx)

	return r.client.WithinTx(ctx, func(txCtx context.Context) error {
		authProfileID, _, err := r.resolveAuthProfile(txCtx, f.AuthProfileKey, "")
		if err != nil {
			return err
		}

		defaultValueJSON, err := jsonBytes(f.DefaultValue, "null")
		if err != nil {
			return fmt.Errorf("marshal feature default value: %w", err)
		}
		inputContractJSON, err := jsonBytes(f.InputContract, "{}")
		if err != nil {
			return fmt.Errorf("marshal feature input contract: %w", err)
		}
		metadataJSON, err := jsonBytes(f.Metadata, "{}")
		if err != nil {
			return fmt.Errorf("marshal feature metadata: %w", err)
		}
		trialValueJSON, err := jsonBytes(f.TrialValue, "null")
		if err != nil {
			return fmt.Errorf("marshal feature trial value: %w", err)
		}

		err = r.client.db(txCtx).QueryRow(txCtx, `
			INSERT INTO features (
				id, workspace_key, key, name, description, enabled, eval_cache_enabled, eval_cache_ttl_seconds,
				value_type, default_value, active_from, active_until, environments, access_policy, auth_profile_id, input_contract,
				metadata, rollout_salt, created_at, updated_at, created_by, updated_by,
				trial_until, trial_value
			) VALUES (
				$1, $2, $3, $4, $5, $6, $7, $8,
				$9, $10::jsonb, $11, $12, $13, $14, $15, $16::jsonb,
				$17::jsonb, $18, $19, $20, $21, $22,
				$23, $24::jsonb
			) RETURNING created_at, updated_at
		`,
			f.ID,
			f.WorkspaceKey,
			f.Key,
			f.Name,
			f.Description,
			f.Enabled,
			f.EvalCacheEnabled,
			f.EvalCacheTTLSeconds,
			f.ValueType,
			defaultValueJSON,
			f.ActiveFrom,
			f.ActiveUntil,
			f.Environments,
			f.AccessPolicy,
			authProfileID,
			inputContractJSON,
			metadataJSON,
			f.RolloutSalt,
			f.CreatedAt,
			f.UpdatedAt,
			f.CreatedBy,
			f.UpdatedBy,
			f.TrialUntil,
			trialValueJSON,
		).Scan(&f.CreatedAt, &f.UpdatedAt)
		if isUniqueViolation(err) {
			return apierror.NewConflict(
				fmt.Sprintf("feature with key %q already exists", f.Key),
				"error.featureKeyExists",
			)
		}
		if err != nil {
			return fmt.Errorf("insert feature: %w", err)
		}

		if err := r.insertFeatureTags(txCtx, f.ID, f.Tags); err != nil {
			return err
		}
		return r.insertFeatureRules(txCtx, f.ID, f.Rules)
	})
}

// GetByKey finds a feature by key.
func (r *FeatureRepo) GetByKey(ctx context.Context, key string) (*feature.Feature, error) {
	query := featureSelect(false) + " FROM features f " + featureAuthJoin + " WHERE f.workspace_key = $1 AND f.key = $2"
	row := r.client.db(ctx).QueryRow(ctx, query, wsKey(ctx), key)
	f, err := scanFeature(row, false, nil)
	if isNoRows(err) {
		return nil, apierror.NewNotFound(fmt.Sprintf("feature %q not found", key), "error.featureNotFound")
	}
	if err != nil {
		return nil, fmt.Errorf("find feature: %w", err)
	}
	return f, nil
}

// SnapshotCurrent checks the revision without reloading rules, tags or JSON.
// A profile rename or deletion can change the effective key without touching the feature.
func (r *FeatureRepo) SnapshotCurrent(ctx context.Context, f *feature.Feature) (bool, error) {
	var current bool
	err := r.client.db(ctx).QueryRow(ctx, `
		SELECT EXISTS (
			SELECT 1 FROM features f
			LEFT JOIN auth_profiles ap ON ap.id = f.auth_profile_id AND ap.workspace_key = f.workspace_key
			WHERE f.workspace_key = $1 AND f.key = $2 AND f.id::text = $3
			  AND f.updated_at = $4 AND f.enabled = $5 AND f.eval_cache_enabled
			  AND COALESCE(ap.key, '') = $6 AND COALESCE(ap.id::text, '') = $7
		)
	`, wsKey(ctx), f.Key, f.ID, f.UpdatedAt, f.Enabled, f.AuthProfileKey, f.AuthProfileID).Scan(&current)
	if err != nil {
		return false, fmt.Errorf("check feature snapshot: %w", err)
	}
	return current, nil
}

// Update updates a feature and replaces tag mappings.
func (r *FeatureRepo) Update(ctx context.Context, f *feature.Feature) error {
	return r.client.WithinTx(ctx, func(txCtx context.Context) error {
		authProfileID, authProfileKey, err := r.resolveAuthProfile(txCtx, f.AuthProfileKey, f.AuthProfileID)
		if err != nil {
			return err
		}

		defaultValueJSON, err := jsonBytes(f.DefaultValue, "null")
		if err != nil {
			return fmt.Errorf("marshal feature default value: %w", err)
		}
		inputContractJSON, err := jsonBytes(f.InputContract, "{}")
		if err != nil {
			return fmt.Errorf("marshal feature input contract: %w", err)
		}
		metadataJSON, err := jsonBytes(f.Metadata, "{}")
		if err != nil {
			return fmt.Errorf("marshal feature metadata: %w", err)
		}
		trialValueJSON, err := jsonBytes(f.TrialValue, "null")
		if err != nil {
			return fmt.Errorf("marshal feature trial value: %w", err)
		}

		err = r.client.db(txCtx).QueryRow(txCtx, `
			UPDATE features
			SET name = $3, description = $4, enabled = $5, eval_cache_enabled = $6,
			    eval_cache_ttl_seconds = $7, value_type = $8, default_value = $9::jsonb,
			    active_from = $10, active_until = $11, environments = $12, access_policy = $13,
			    auth_profile_id = $14, input_contract = $15::jsonb, metadata = $16::jsonb,
			    updated_at = GREATEST(clock_timestamp(), updated_at + interval '1 microsecond'), updated_by = $18,
			    trial_until = $19, trial_value = $20::jsonb
			WHERE workspace_key = $1 AND key = $2 AND updated_at = $17 AND id = $21
			RETURNING updated_at
		`,
			wsKey(txCtx),
			f.Key,
			f.Name,
			f.Description,
			f.Enabled,
			f.EvalCacheEnabled,
			f.EvalCacheTTLSeconds,
			f.ValueType,
			defaultValueJSON,
			f.ActiveFrom,
			f.ActiveUntil,
			f.Environments,
			f.AccessPolicy,
			authProfileID,
			inputContractJSON,
			metadataJSON,
			f.UpdatedAt,
			f.UpdatedBy,
			f.TrialUntil,
			trialValueJSON,
			f.ID,
		).Scan(&f.UpdatedAt)
		if isNoRows(err) {
			return apierror.NewConflict("feature changed since it was loaded", "error.featureConflict")
		}
		if err != nil {
			return fmt.Errorf("update feature: %w", err)
		}
		if _, err := r.client.db(txCtx).Exec(txCtx, `DELETE FROM feature_tags WHERE feature_id = $1`, f.ID); err != nil {
			return fmt.Errorf("delete feature tags: %w", err)
		}
		if err := r.insertFeatureTags(txCtx, f.ID, f.Tags); err != nil {
			return err
		}
		f.AuthProfileKey = authProfileKey
		f.AuthProfileID = ""
		if authProfileID != nil {
			f.AuthProfileID = authProfileID.String()
		}
		return nil
	})
}

// Delete removes a feature and advances revisions for packs that contained it.
func (r *FeatureRepo) Delete(ctx context.Context, key string) error {
	return withPackAssociationsLock(ctx, r.client, func(txCtx context.Context) error {
		db := r.client.db(txCtx)
		if _, err := db.Exec(txCtx, `
			UPDATE packs p
			SET updated_at = GREATEST(clock_timestamp(), p.updated_at + INTERVAL '1 microsecond')
			WHERE p.workspace_key = $1 AND EXISTS (
				SELECT 1 FROM pack_features pf
				JOIN features f ON f.id = pf.feature_id
				WHERE pf.pack_id = p.id AND f.workspace_key = $1 AND f.key = $2
			)
		`, wsKey(txCtx), key); err != nil {
			return fmt.Errorf("advance pack revisions for feature deletion: %w", err)
		}

		tag, err := db.Exec(txCtx, `
			DELETE FROM features WHERE workspace_key = $1 AND key = $2
		`, wsKey(txCtx), key)
		if err != nil {
			return fmt.Errorf("delete feature: %w", err)
		}
		if tag.RowsAffected() == 0 {
			return apierror.NewNotFound(fmt.Sprintf("feature %q not found", key), "error.featureNotFound")
		}
		return nil
	})
}

// List returns paginated features with filters.
func (r *FeatureRepo) List(ctx context.Context, params feature.ListParams) (*feature.ListResult, error) {
	predicate, args := buildFeaturePredicate(ctx, params)
	summary := params.View == feature.ListViewSummary
	order := featureListOrder(params)
	// A left join preserves the total even when the page is beyond the last row.
	query := featureSelect(summary) + `, totals.total
		FROM (SELECT COUNT(*) FROM features f WHERE ` + predicate + `) totals(total)
		LEFT JOIN (
			SELECT f.* FROM features f WHERE ` + predicate + order + `
			LIMIT $` + fmt.Sprint(len(args)+1) + ` OFFSET $` + fmt.Sprint(len(args)+2) + `
		) f ON true ` + featureAuthJoin + order
	args = append(args, params.PageSize, pageOffset(params.Page, params.PageSize))
	var total int64
	items, err := r.readFeatures(ctx, query, args, summary, &total)
	if err != nil {
		return nil, fmt.Errorf("list features: %w", err)
	}
	return &feature.ListResult{
		Data: items, Total: total, Page: params.Page, PageSize: params.PageSize,
		TotalPages: calcTotalPages(total, params.PageSize),
	}, nil
}

func featureListOrder(params feature.ListParams) string {
	field := "f.updated_at"
	switch params.SortBy {
	case "key":
		field = "f.key"
	case "name":
		field = "f.name"
	case "createdAt":
		field = "f.created_at"
	}
	order := " DESC"
	if params.SortOrder == "asc" {
		order = " ASC"
	}
	if field != "f.key" {
		order += ", f.key ASC"
	}
	return " ORDER BY " + field + order
}

// ListEnabled returns all enabled features.
func (r *FeatureRepo) ListEnabled(ctx context.Context) ([]feature.Feature, error) {
	query := featureSelect(false) + " FROM features f " + featureAuthJoin +
		" WHERE f.workspace_key = $1 AND f.enabled = TRUE ORDER BY f.key ASC"
	return r.readFeatures(ctx, query, []any{wsKey(ctx)}, false, nil)
}

func (r *FeatureRepo) readFeatures(ctx context.Context, query string, args []any, summary bool, total *int64) ([]feature.Feature, error) {
	rows, err := r.client.db(ctx).Query(ctx, query, args...)
	if err != nil {
		return nil, fmt.Errorf("query features: %w", err)
	}
	defer rows.Close()
	items := make([]feature.Feature, 0)
	for rows.Next() {
		if total != nil && rows.RawValues()[0] == nil {
			dest := make([]any, len(rows.RawValues()))
			dest[len(dest)-1] = total
			if err := rows.Scan(dest...); err != nil {
				return nil, fmt.Errorf("scan empty feature page: %w", err)
			}
			continue
		}
		item, err := scanFeature(rows, summary, total)
		if err != nil {
			return nil, fmt.Errorf("scan feature: %w", err)
		}
		items = append(items, *item)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate features: %w", err)
	}
	return items, nil
}

// Toggle updates the enabled state of a feature.
func (r *FeatureRepo) Toggle(ctx context.Context, key string, enabled bool, updatedBy string) error {
	tag, err := r.client.db(ctx).Exec(ctx, `
		UPDATE features
		SET enabled = $3, updated_by = $4, updated_at = GREATEST(clock_timestamp(), updated_at + interval '1 microsecond')
		WHERE workspace_key = $1 AND key = $2
	`, wsKey(ctx), key, enabled, updatedBy)
	if err != nil {
		return fmt.Errorf("toggle feature: %w", err)
	}
	if tag.RowsAffected() == 0 {
		return apierror.NewNotFound(
			fmt.Sprintf("feature %q not found", key),
			"error.featureNotFound",
		)
	}

	return nil
}

// AddRule appends a rule to a feature.
func (r *FeatureRepo) AddRule(ctx context.Context, featureKey string, rule *feature.Rule) error {
	return r.client.WithinTx(ctx, func(txCtx context.Context) error {
		featureID, err := r.lockFeature(txCtx, featureKey, rule)
		if err != nil {
			return err
		}
		if err := r.insertRule(txCtx, featureID, rule); err != nil {
			return err
		}
		return r.touchFeature(txCtx, featureID)
	})
}

// UpdateRule updates a rule within a feature.
func (r *FeatureRepo) UpdateRule(ctx context.Context, featureKey string, rule *feature.Rule) error {
	return r.client.WithinTx(ctx, func(txCtx context.Context) error {
		featureID, err := r.lockFeature(txCtx, featureKey, rule)
		if err != nil {
			return err
		}

		valueJSON, err := jsonBytes(rule.Value, "null")
		if err != nil {
			return fmt.Errorf("marshal rule value: %w", err)
		}
		sourceBindingsJSON, err := jsonBytes(rule.SourceBindings, "{}")
		if err != nil {
			return fmt.Errorf("marshal rule source bindings: %w", err)
		}
		externalAPIBindingsJSON, err := r.ruleBindingsJSON(txCtx, rule.ExternalAPIBindings)
		if err != nil {
			return err
		}
		metadataJSON, err := jsonBytes(rule.Metadata, "{}")
		if err != nil {
			return fmt.Errorf("marshal rule metadata: %w", err)
		}

		err = r.client.db(txCtx).QueryRow(txCtx, `
			UPDATE feature_rules
			SET name = $3, priority = $4, enabled = $5, expression = $6, value = $7::jsonb,
			    rollout_percentage = $8, source_bindings = $9::jsonb,
			    external_validation = $10::jsonb, metadata = $11::jsonb,
			    updated_at = GREATEST(clock_timestamp(), updated_at + interval '1 microsecond')
			WHERE feature_id = $1 AND id = $2 AND updated_at = $12
			RETURNING created_at, updated_at
		`,
			featureID,
			rule.ID,
			rule.Name,
			rule.Priority,
			rule.Enabled,
			rule.Expression,
			valueJSON,
			rule.RolloutPercentage,
			sourceBindingsJSON,
			externalAPIBindingsJSON,
			metadataJSON,
			rule.UpdatedAt,
		).Scan(&rule.CreatedAt, &rule.UpdatedAt)
		if isNoRows(err) {
			if rule.UpdatedAt.IsZero() {
				return apierror.NewNotFound("rule not found", "error.ruleNotFound")
			}
			return apierror.NewConflict("rule changed since it was loaded", "error.ruleConflict")
		}
		if err != nil {
			return fmt.Errorf("update rule: %w", err)
		}

		return r.touchFeature(txCtx, featureID)
	})
}

// DeleteRule removes a rule from a feature.
func (r *FeatureRepo) DeleteRule(ctx context.Context, featureKey string, ruleID string, expectedUpdatedAt *time.Time) error {
	return r.client.WithinTx(ctx, func(txCtx context.Context) error {
		featureID, err := r.lockFeature(txCtx, featureKey, nil)
		if err != nil {
			return err
		}

		tag, err := r.client.db(txCtx).Exec(txCtx, `
			DELETE FROM feature_rules
			WHERE feature_id = $1 AND id = $2 AND ($3::timestamptz IS NULL OR updated_at = $3)
		`, featureID, ruleID, expectedUpdatedAt)
		if err != nil {
			return fmt.Errorf("delete rule: %w", err)
		}
		if tag.RowsAffected() == 0 {
			if expectedUpdatedAt != nil {
				return apierror.NewConflict("rule changed since it was loaded", "error.ruleConflict")
			}
			return apierror.NewNotFound("rule not found", "error.ruleNotFound")
		}

		return r.touchFeature(txCtx, featureID)
	})
}

// ReorderRules reorders a feature's rules using the provided rule list.
func (r *FeatureRepo) ReorderRules(ctx context.Context, featureKey string, ruleIDs []string, expectedUpdatedAt *time.Time) error {
	return r.client.WithinTx(ctx, func(txCtx context.Context) error {
		featureID, err := r.lockFeatureAtVersion(txCtx, featureKey, nil, expectedUpdatedAt)
		if err != nil {
			return err
		}

		// A reorder must be a permutation of the current set. Never replace rows
		// from a client snapshot, which may predate other additions or edits.
		var count int
		if err := r.client.db(txCtx).QueryRow(txCtx, `
			SELECT count(*) FROM feature_rules WHERE feature_id = $1
		`, featureID).Scan(&count); err != nil {
			return fmt.Errorf("count rules for reorder: %w", err)
		}
		if count != len(ruleIDs) {
			return apierror.NewConflict("rule set changed since it was loaded", "error.ruleConflict")
		}
		tag, err := r.client.db(txCtx).Exec(txCtx, `
			UPDATE feature_rules r
			SET priority = input.pos, updated_at = GREATEST(clock_timestamp(), r.updated_at + interval '1 microsecond')
			FROM unnest($2::text[]) WITH ORDINALITY AS input(id, pos)
			WHERE r.feature_id = $1 AND r.id::text = input.id
		`, featureID, ruleIDs)
		if err != nil {
			return fmt.Errorf("reorder rules: %w", err)
		}
		if tag.RowsAffected() != int64(count) {
			return apierror.NewBadRequest("rule IDs must be unique and belong to this feature", "error.ruleNotFound")
		}
		return r.touchFeature(txCtx, featureID)
	})
}

func buildFeaturePredicate(ctx context.Context, params feature.ListParams) (string, []any) {
	where := []string{"f.workspace_key = $1"}
	args := []any{wsKey(ctx)}
	arg := 2

	search := containsPattern(params.Search)
	if search != "%%" {
		where = append(where, fmt.Sprintf("(f.key ILIKE $%[1]d OR f.name ILIKE $%[1]d)", arg))
		args = append(args, search)
		arg++
	}
	if params.Enabled != nil {
		where = append(where, fmt.Sprintf("f.enabled = $%d", arg))
		args = append(args, *params.Enabled)
		arg++
	}
	if params.ValueType != nil {
		where = append(where, fmt.Sprintf("f.value_type = $%d", arg))
		args = append(args, *params.ValueType)
		arg++
	}
	if params.Environment != "" {
		where = append(where, fmt.Sprintf("(COALESCE(cardinality(f.environments), 0) = 0 OR $%d = ANY(f.environments))", arg))
		args = append(args, params.Environment)
		arg++
	}
	if len(params.Tags) > 0 {
		where = append(where, fmt.Sprintf(`
			f.id IN (
				SELECT ft.feature_id
				FROM feature_tags ft
				JOIN features tf ON tf.id = ft.feature_id
				WHERE tf.workspace_key = $1
				  AND ft.tag_key = ANY($%d)
				GROUP BY ft.feature_id
				HAVING COUNT(DISTINCT ft.tag_key) = $%d
			)
		`, arg, arg+1))
		args = append(args, params.Tags, len(params.Tags))
	}

	return strings.Join(where, " AND "), args
}

const featureAuthJoin = " LEFT JOIN auth_profiles ap ON ap.id = f.auth_profile_id AND ap.workspace_key = f.workspace_key "

// A single statement keeps rules, tags and metadata on the same PostgreSQL
// snapshot, even inside an existing READ COMMITTED transaction.
func featureSelect(summary bool) string {
	const fields = `
		SELECT f.id, f.workspace_key, f.key, f.name, f.description, f.enabled, f.eval_cache_enabled,
		       f.eval_cache_ttl_seconds, f.value_type, f.active_from, f.active_until, f.environments,
		       f.access_policy, COALESCE(ap.key, ''), COALESCE(ap.id::text, ''), f.created_at, f.updated_at, f.created_by, f.updated_by, f.trial_until,
		       ARRAY(SELECT tag_key FROM feature_tags WHERE feature_id = f.id ORDER BY position, tag_key), `
	if summary {
		return fields + `
		       (SELECT COUNT(*) FROM feature_rules WHERE feature_id = f.id),
		       ARRAY(SELECT COALESCE(p.tier_key, '') FROM pack_features pf JOIN packs p ON p.id = pf.pack_id
                   WHERE pf.feature_id = f.id AND p.workspace_key = f.workspace_key
                   ORDER BY p.updated_at DESC, p.key)`
	}
	return fields + `
		       f.default_value, f.input_contract, f.metadata, f.rollout_salt, f.trial_value,
		       COALESCE((SELECT json_agg(rule) FROM (
		           SELECT id, name, priority, enabled, expression, value,
		                  rollout_percentage AS "rolloutPercentage", source_bindings AS "sourceBindings",
		                  NULLIF(external_validation, '[]'::jsonb) AS "externalApiBindings", metadata,
		                  created_at AS "createdAt", updated_at AS "updatedAt"
		           FROM feature_rules WHERE feature_id = f.id ORDER BY priority, created_at, id
		       ) rule), '[]'::json)`
}

// resolveAuthProfile obtains the referenced identity and holds it until the feature write commits.
func (r *FeatureRepo) resolveAuthProfile(ctx context.Context, key, id string) (*uuid.UUID, string, error) {
	key = strings.TrimSpace(key)
	if key == "" {
		return nil, "", nil
	}

	var authProfileID uuid.UUID
	var currentKey string
	const lookup = `SELECT id, key FROM auth_profiles WHERE workspace_key = $1`
	query, value := lookup+` AND key = $2 FOR KEY SHARE`, key
	if id != "" {
		query, value = lookup+` AND id = $2 FOR KEY SHARE`, id
	}
	if err := r.client.db(ctx).QueryRow(ctx, query, wsKey(ctx), value).Scan(&authProfileID, &currentKey); err != nil {
		if isNoRows(err) {
			return nil, "", apierror.NewNotFound(
				fmt.Sprintf("auth profile %q not found", key),
				"error.authProfileNotFound",
			)
		}
		return nil, "", fmt.Errorf("resolve auth profile id: %w", err)
	}

	return &authProfileID, currentKey, nil
}

// Serialize rule changes against each other and changes to their parent feature.
func (r *FeatureRepo) lockFeature(ctx context.Context, key string, rule *feature.Rule) (uuid.UUID, error) {
	return r.lockFeatureAtVersion(ctx, key, rule, nil)
}

func (r *FeatureRepo) lockFeatureAtVersion(
	ctx context.Context, key string, rule *feature.Rule, expectedUpdatedAt *time.Time,
) (uuid.UUID, error) {
	var featureID uuid.UUID
	var updatedAt time.Time
	var valueType feature.ValueType
	if err := r.client.db(ctx).QueryRow(ctx, `
		SELECT id, value_type, updated_at
		FROM features
		WHERE workspace_key = $1 AND key = $2
		FOR UPDATE
	`, wsKey(ctx), key).Scan(&featureID, &valueType, &updatedAt); err != nil {
		if isNoRows(err) {
			return uuid.Nil, apierror.NewNotFound(
				fmt.Sprintf("feature %q not found", key),
				"error.featureNotFound",
			)
		}
		return uuid.Nil, fmt.Errorf("resolve feature id: %w", err)
	}

	if expectedUpdatedAt != nil && !updatedAt.Equal(*expectedUpdatedAt) {
		return uuid.Nil, apierror.NewConflict("feature changed since the rule order was loaded", "error.ruleConflict")
	}
	if rule != nil && !valueType.Accepts(rule.Value) {
		return uuid.Nil, apierror.NewConflict("feature type changed since validation", "error.featureConflict")
	}
	return featureID, nil
}

func (r *FeatureRepo) insertFeatureTags(ctx context.Context, featureID string, tagKeys []string) error {
	if len(tagKeys) == 0 {
		return nil
	}
	if _, err := r.client.db(ctx).Exec(ctx, `
		INSERT INTO feature_tags (feature_id, tag_key, position)
		SELECT $1, key, pos - 1 FROM unnest($2::text[]) WITH ORDINALITY AS input(key, pos)
	`, featureID, tagKeys); err != nil {
		return fmt.Errorf("insert feature tags: %w", err)
	}
	return nil
}

func (r *FeatureRepo) insertFeatureRules(ctx context.Context, featureID string, rules []feature.Rule) error {
	parsedFeatureID, err := parseUUID(featureID)
	if err != nil {
		return fmt.Errorf("parse feature id for rules: %w", err)
	}
	for _, rule := range rules {
		rule := rule
		if err := r.insertRule(ctx, parsedFeatureID, &rule); err != nil {
			return err
		}
	}
	return nil
}

func (r *FeatureRepo) insertRule(ctx context.Context, featureID uuid.UUID, rule *feature.Rule) error {
	if rule.ID == "" {
		id, err := newID()
		if err != nil {
			return err
		}
		rule.ID = id
	}

	valueJSON, err := jsonBytes(rule.Value, "null")
	if err != nil {
		return fmt.Errorf("marshal rule value: %w", err)
	}
	sourceBindingsJSON, err := jsonBytes(rule.SourceBindings, "{}")
	if err != nil {
		return fmt.Errorf("marshal rule source bindings: %w", err)
	}
	externalAPIBindingsJSON, err := r.ruleBindingsJSON(ctx, rule.ExternalAPIBindings)
	if err != nil {
		return err
	}
	metadataJSON, err := jsonBytes(rule.Metadata, "{}")
	if err != nil {
		return fmt.Errorf("marshal rule metadata: %w", err)
	}

	err = r.client.db(ctx).QueryRow(ctx, `
		INSERT INTO feature_rules (
			id, feature_id, name, priority, enabled, expression, value,
			rollout_percentage, source_bindings, external_validation, metadata, created_at, updated_at
		) VALUES (
			$1, $2, $3, $4, $5, $6, $7::jsonb,
			$8, $9::jsonb, $10::jsonb, $11::jsonb, $12, $13
		) RETURNING created_at, updated_at
	`,
		rule.ID,
		featureID,
		rule.Name,
		rule.Priority,
		rule.Enabled,
		rule.Expression,
		valueJSON,
		rule.RolloutPercentage,
		sourceBindingsJSON,
		externalAPIBindingsJSON,
		metadataJSON,
		rule.CreatedAt,
		rule.UpdatedAt,
	).Scan(&rule.CreatedAt, &rule.UpdatedAt)
	if err != nil {
		return fmt.Errorf("insert feature rule: %w", err)
	}

	return nil
}

func (r *FeatureRepo) touchFeature(ctx context.Context, featureID uuid.UUID) error {
	if _, err := r.client.db(ctx).Exec(ctx, `
		UPDATE features
		SET updated_at = GREATEST(clock_timestamp(), updated_at + interval '1 microsecond')
		WHERE id = $1
	`, featureID); err != nil {
		return fmt.Errorf("touch feature: %w", err)
	}

	return nil
}

type featureScanner interface {
	Scan(dest ...any) error
}

func scanFeature(scanner featureScanner, summary bool, total *int64) (*feature.Feature, error) {
	var f feature.Feature
	dest := []any{
		&f.ID, &f.WorkspaceKey, &f.Key, &f.Name, &f.Description, &f.Enabled, &f.EvalCacheEnabled,
		&f.EvalCacheTTLSeconds, &f.ValueType, &f.ActiveFrom, &f.ActiveUntil, &f.Environments,
		&f.AccessPolicy, &f.AuthProfileKey, &f.AuthProfileID, &f.CreatedAt, &f.UpdatedAt, &f.CreatedBy, &f.UpdatedBy,
		&f.TrialUntil, &f.Tags,
	}
	if summary {
		f.Rules = []feature.Rule{}
		dest = append(dest, &f.RuleCount, &f.PackTierKeys)
	} else {
		dest = append(dest, &f.DefaultValue, &f.InputContract, &f.Metadata, &f.RolloutSalt, &f.TrialValue, &f.Rules)
	}
	if total != nil {
		dest = append(dest, total)
	}
	if err := scanner.Scan(dest...); err != nil {
		return nil, err
	}
	if summary {
		f.PackCount = len(f.PackTierKeys)
	}
	return &f, nil
}
