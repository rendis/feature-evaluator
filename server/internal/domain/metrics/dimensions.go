package evalmetrics

import (
	"context"

	"github.com/redis/go-redis/v9"
)

const (
	tenantLimit         = 10_000
	tenantMaxBytes      = 256
	environmentLimit    = 128
	environmentMaxBytes = 128
)

func unknownFeature(code string) bool {
	return code == "FEATURE_NOT_FOUND" || code == "FEATURE_LOOKUP_FAILED"
}

// Discard untrusted, oversized labels before queuing the event. Keep their
// presence so the daily overflow counters still account for these evaluations.
func (e *Event) boundLabels() {
	if unknownFeature(e.ErrorCode) {
		e.FeatureKey = ""
	}
	if len(e.TenantID) > tenantMaxBytes {
		e.TenantID, e.oversizedTenant = "", true
	}
	if len(e.Environment) > environmentMaxBytes {
		e.Environment, e.oversizedEnvironment = "", true
	}
}

type dimensions struct {
	tenants      []any
	environments []any
}

type dimensionBatch map[string]*dimensions

func (batch dimensionBatch) add(e Event) {
	hasTenant := e.TenantID != "" || e.oversizedTenant
	hasEnv := e.Environment != "" || e.oversizedEnvironment
	if !hasTenant && !hasEnv {
		return
	}
	d := batch[e.WorkspaceKey]
	if d == nil {
		d = &dimensions{}
		batch[e.WorkspaceKey] = d
	}
	if hasTenant {
		d.tenants = append(d.tenants, e.TenantID)
	}
	if hasEnv {
		d.environments = append(d.environments, e.Environment)
	}
}

// One EVAL per workspace and dimension in the existing transaction. Redis
// checks admission across writers without evicting historical members. An
// empty argument marks an oversized label; absent labels are never queued.
const incrementLabels = `
local tenant = ARGV[1] == 'tenant'
local limit = tonumber(ARGV[2])
local size = tenant and 'ZCARD' or 'HLEN'
local lookup = tenant and 'ZSCORE' or 'HGET'
-- The entire batch usually fits, even if every label is new.
local checkLimit = redis.call(size, KEYS[1]) + #ARGV - 2 > limit
local overflow = 0
for i = 3, #ARGV do
  local label = ARGV[i]
  if label == '' or (checkLimit and redis.call(size, KEYS[1]) >= limit and not redis.call(lookup, KEYS[1], label)) then
    overflow = overflow + 1
  elseif tenant then
    redis.call('ZINCRBY', KEYS[1], 1, label)
  else
    redis.call('HINCRBY', KEYS[1], label, 1)
  end
end
if overflow > 0 then
  redis.call('HINCRBY', KEYS[2], ARGV[1], overflow)
end
return overflow
`

func (batch dimensionBatch) write(ctx context.Context, pipe redis.Pipeliner, day string, track func(string) string) {
	for ws, d := range batch {
		overflow := track(workspaceMetricKey(ws, day, "eval:overflow"))
		write := func(name string, limit int, labels []any) {
			if len(labels) == 0 {
				return
			}
			key := track(workspaceMetricKey(ws, day, "eval:"+name))
			args := append([]any{name, limit}, labels...)
			pipe.Eval(ctx, incrementLabels, []string{key, overflow}, args...)
		}
		write("tenant", tenantLimit, d.tenants)
		write("env", environmentLimit, d.environments)
	}
}
