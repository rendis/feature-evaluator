package postgres

import (
	"context"
	"encoding/json"
	"fmt"
	"math"
	"strings"

	"github.com/google/uuid"
	"github.com/rendis/feature-evaluator/internal/domain/workspace"
	"github.com/rendis/feature-evaluator/pkg/apierror"
)

func wsKey(ctx context.Context) string {
	return workspace.KeyFromContext(ctx)
}

func newID() (string, error) {
	id, err := uuid.NewV7()
	if err != nil {
		return "", fmt.Errorf("generate uuid v7: %w", err)
	}

	return id.String(), nil
}

func parseUUID(id string) (uuid.UUID, error) {
	parsed, err := uuid.Parse(id)
	if err != nil {
		return uuid.Nil, apierror.NewBadRequest("invalid id", "error.invalidId")
	}

	return parsed, nil
}

func jsonBytes(value any, fallback string) ([]byte, error) {
	if value == nil {
		return []byte(fallback), nil
	}

	data, err := json.Marshal(value)
	if err != nil {
		return nil, err
	}
	if string(data) == "null" {
		return []byte(fallback), nil
	}

	return data, nil
}

func decodeJSON(data []byte, target any) error {
	if len(data) == 0 {
		return nil
	}

	return json.Unmarshal(data, target)
}

func sanitizeSearch(value string) string {
	const maxLen = 200
	value = strings.TrimSpace(value)
	if len(value) > maxLen {
		return strings.ToValidUTF8(value[:maxLen], "")
	}

	return value
}

var likeEscapes = strings.NewReplacer(`\`, `\\`, `%`, `\%`, `_`, `\_`)

// containsPattern uses PostgreSQL's default LIKE escape character for literal substrings.
func containsPattern(search string) string {
	return "%" + likeEscapes.Replace(sanitizeSearch(search)) + "%"
}

// Keep a large page number from wrapping the offset into an earlier page.
func pageOffset(page, size int) int {
	if page <= 1 || size <= 0 {
		return 0
	}
	return min(page-1, math.MaxInt/size) * size
}
