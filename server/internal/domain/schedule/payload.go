package schedule

import (
	"strings"

	"github.com/rendis/feature-evaluator/internal/domain/feature"
)

type payloadError struct {
	msg string
}

func (e *payloadError) Error() string { return e.msg }

func errPayload(msg string) error { return &payloadError{msg: msg} }

// Validate the same contract when scheduling and when applying persisted changes.
func (sc *ScheduledChange) applyPayload(f *feature.Feature) error {
	if len(sc.Payload) == 0 {
		return errPayload("payload must contain a change")
	}
	for key, value := range sc.Payload {
		if !sc.allowsField(key) {
			return errPayload("unexpected field for " + string(sc.ChangeType) + ": " + key)
		}
		if err := applyField(f, key, value); err != nil {
			return err
		}
	}
	return nil
}

func (sc *ScheduledChange) allowsField(key string) bool {
	switch sc.ChangeType {
	case ChangeToggle:
		return key == "enabled"
	case ChangeDefaultVal:
		return key == "defaultValue"
	case ChangeEnvironment:
		return key == "environments"
	case ChangeUpdate:
		return true
	default:
		return false
	}
}

func applyField(f *feature.Feature, key string, value any) error {
	switch key {
	case "enabled":
		enabled, ok := value.(bool)
		if !ok {
			return errPayload("enabled must be a boolean")
		}
		f.Enabled = enabled
	case "name":
		name, ok := value.(string)
		if !ok || strings.TrimSpace(name) == "" {
			return errPayload("name must be a non-empty string")
		}
		f.Name = name
	case "description":
		description, ok := value.(string)
		if !ok {
			return errPayload("description must be a string")
		}
		f.Description = description
	case "defaultValue":
		if !f.ValueType.Accepts(value) {
			return errPayload("defaultValue must be a " + string(f.ValueType))
		}
		f.DefaultValue = value
	case "environments":
		envs, ok := toStringSlice(value)
		if !ok {
			return errPayload("environments must be an array of strings")
		}
		for _, env := range envs {
			if !feature.ValidEnvironment(env) {
				return errPayload("invalid environment: " + env)
			}
		}
		f.Environments = envs
	default:
		return errPayload("unknown update field: " + key)
	}
	return nil
}

func toStringSlice(v any) ([]string, bool) {
	switch val := v.(type) {
	case []string:
		return val, val != nil
	case []any:
		if val == nil {
			return nil, false
		}
		s := make([]string, len(val))
		for i, item := range val {
			str, ok := item.(string)
			if !ok {
				return nil, false
			}
			s[i] = str
		}
		return s, true
	default:
		return nil, false
	}
}
