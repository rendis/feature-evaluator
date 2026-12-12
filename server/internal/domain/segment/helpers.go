package segment

import (
	"fmt"
	"slices"
	"strconv"
	"strings"

	"github.com/google/uuid"
	"github.com/rendis/feature-evaluator/internal/domain/resourcekey"
	"github.com/rendis/feature-evaluator/pkg/apierror"
)

// NormalizeKey forces a segment key into a safe snake_case namespace.
func NormalizeKey(raw string) string {
	return resourcekey.Normalize(raw)
}

// ValidateNormalizedKey checks the persisted key shape.
func ValidateNormalizedKey(key string) error {
	if !resourcekey.IsValid(key) {
		return apierror.NewBadRequest(
			fmt.Sprintf("invalid segment key format: %s", key),
			"error.invalidSegmentKey",
		)
	}
	return nil
}

// ExtractRecordKey resolves and canonicalizes the configured record key from a JSON object.
func ExtractRecordKey(record map[string]any, path string) (string, error) {
	value, ok := ResolvePath(record, path)
	if !ok {
		return "", apierror.NewBadRequest(
			fmt.Sprintf("record key path %q not found", path),
			"error.segmentRecordKeyMissing",
		)
	}

	if !ValidIdentifier(value) {
		return "", apierror.NewBadRequest(
			fmt.Sprintf("record key path %q must resolve to text or a safe number. Quote long identifiers", path),
			"error.segmentRecordKeyInvalid",
		)
	}
	key := FormatLookupKey(value)
	if strings.TrimSpace(key) == "" {
		return "", apierror.NewBadRequest("record key cannot be empty", "error.segmentRecordKeyInvalid")
	}
	return key, nil
}

// ValidIdentifier rejects ambiguous numeric IDs before looking up another
// record. JSON decoded into any uses float64, which loses integer precision
// at 2^53. Strings and values held in exact integer types remain opaque.
func ValidIdentifier(value any) bool {
	switch v := value.(type) {
	case string, int, int8, int16, int32, int64, uint, uint8, uint16, uint32, uint64:
		return true
	case float64:
		return v > -(1<<53) && v < 1<<53
	case float32:
		return v > -(1<<24) && v < 1<<24
	default:
		return false
	}
}

// FormatLookupKey keeps numeric lookups in the same decimal form as imported
// record keys. Strings are opaque identifiers and null represents no key.
func FormatLookupKey(value any) string {
	switch v := value.(type) {
	case nil:
		return ""
	case string:
		return v
	case float32:
		return strconv.FormatFloat(float64(v), 'f', -1, 32)
	case float64:
		return strconv.FormatFloat(v, 'f', -1, 64)
	default:
		return fmt.Sprint(v)
	}
}

// ResolvePath navigates a dot-separated path over a nested JSON object.
func ResolvePath(record map[string]any, path string) (any, bool) {
	if path == "" {
		return nil, false
	}

	current := any(record)
	for part := range strings.SplitSeq(path, ".") {
		var found bool
		switch fields := current.(type) {
		case map[string]any:
			current, found = fields[part]
		case map[string]bool: // derived.packs
			current, found = fields[part]
		}
		if !found {
			return nil, false
		}
	}
	return current, true
}

// DerivePreviewFields collects a few scalar leaf paths for tabular preview.
func DerivePreviewFields(records []map[string]any) []string {
	if len(records) == 0 {
		return []string{}
	}

	fields := make([]string, 0, 4)
	var walk func(prefix string, value any)
	walk = func(prefix string, value any) {
		if len(fields) >= 4 {
			return
		}
		switch v := value.(type) {
		case map[string]any:
			keys := make([]string, 0, len(v))
			for key := range v {
				keys = append(keys, key)
			}
			slices.Sort(keys)
			for _, key := range keys {
				next := key
				if prefix != "" {
					next = prefix + "." + key
				}
				walk(next, v[key])
				if len(fields) >= 4 {
					return
				}
			}
		case string, float64, float32, int, int8, int16, int32, int64, uint, uint8, uint16, uint32, uint64:
			fields = append(fields, prefix)
		}
	}

	walk("", records[0])
	return fields
}

// NewDatasetVersion returns a new active dataset version identifier.
func NewDatasetVersion() string {
	id, err := uuid.NewV7()
	if err != nil {
		return uuid.NewString()
	}
	return id.String()
}
