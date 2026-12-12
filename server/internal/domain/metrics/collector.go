package evalmetrics

import (
	"context"
	"fmt"
	"log/slog"
	"math"
	"sort"
	"strconv"
	"sync"
	"time"

	"github.com/redis/go-redis/v9"
	"github.com/rendis/feature-evaluator/internal/domain/workspace"
	redisclient "github.com/rendis/feature-evaluator/internal/storage/redis"
)

const (
	keyPrefix     = "fe:m:"
	metricTTL     = 7 * 24 * time.Hour // 604800s
	chanCapacity  = 1000
	batchSize     = 100
	flushInterval = 1 * time.Second
	latencyCap    = 1000 // max latency samples per day
	warnThrottle  = 1 * time.Minute
)

// Event represents a single evaluation metric event.
type Event struct {
	WorkspaceKey string
	FeatureKey   string
	Reason       string
	TenantID     string
	Environment  string
	ErrorCode    string
	CacheHit     bool
	CacheMiss    bool
	SegmentKey   string

	oversizedTenant      bool
	oversizedEnvironment bool
}

// latencyEvent records external call latency.
type latencyEvent struct {
	workspaceKey string
	ms           float64
}

// cbEvent records circuit breaker state changes.
type cbEvent struct {
	workspaceKey string
	open         bool
}

// rlEvent records rate limit rejections.
type rlEvent struct {
	workspaceKey string
}

// Collector collects evaluation metrics and writes them to Redis in batches.
type Collector struct {
	rdb       *redis.Client
	available func(context.Context) bool

	events    chan Event
	latencies chan latencyEvent
	cbEvents  chan cbEvent
	rlEvents  chan rlEvent

	startOnce sync.Once
	stopOnce  sync.Once
	stop      chan struct{}
	done      chan struct{}

	mu           sync.Mutex
	lastWarnTime time.Time
}

// NewCollector creates a new metrics Collector.
func NewCollector(rdb *redisclient.Client) *Collector {
	return newCollector(rdb.Underlying(), rdb.CanUse)
}

func newCollector(rdb *redis.Client, available func(context.Context) bool) *Collector {
	return &Collector{
		rdb:       rdb,
		available: available,
		events:    make(chan Event, chanCapacity),
		latencies: make(chan latencyEvent, chanCapacity),
		cbEvents:  make(chan cbEvent, chanCapacity),
		rlEvents:  make(chan rlEvent, chanCapacity),
		stop:      make(chan struct{}),
		done:      make(chan struct{}),
	}
}

// Start begins the background flush goroutine.
func (c *Collector) Start() {
	c.startOnce.Do(func() { go c.loop() })
}

// Stop signals the background goroutine to drain and exit.
func (c *Collector) Stop() {
	c.Start()
	c.stopOnce.Do(func() { close(c.stop) })
	<-c.done
}

// Record enqueues an evaluation event. Non-blocking; drops if buffer full.
func (c *Collector) Record(e Event) {
	e.boundLabels()
	select {
	case c.events <- e:
	default:
		c.warnDrop("buffer full")
	}
}

// RecordCacheAccess records a cache hit or miss.
func (c *Collector) RecordCacheAccess(ctx context.Context, hit bool) {
	c.Record(Event{WorkspaceKey: workspace.KeyFromContext(ctx), CacheHit: hit, CacheMiss: !hit})
}

// RecordRateLimitReject records a rate limit rejection.
func (c *Collector) RecordRateLimitReject(ctx context.Context) {
	select {
	case c.rlEvents <- rlEvent{workspaceKey: workspace.KeyFromContext(ctx)}:
	default:
		c.warnDrop("buffer full")
	}
}

// RecordExternalLatency records an external call latency sample.
func (c *Collector) RecordExternalLatency(workspaceKey string, d time.Duration) {
	select {
	case c.latencies <- latencyEvent{workspaceKey: workspaceKey, ms: float64(d) / float64(time.Millisecond)}:
	default:
		c.warnDrop("buffer full")
	}
}

// RecordCircuitBreakerEvent records a circuit breaker open or close.
func (c *Collector) RecordCircuitBreakerEvent(workspaceKey string, opened bool) {
	select {
	case c.cbEvents <- cbEvent{workspaceKey: workspaceKey, open: opened}:
	default:
		c.warnDrop("buffer full")
	}
}

// RecordSegmentLookup records a segment lookup.
func (c *Collector) RecordSegmentLookup(ctx context.Context, segmentKey string) {
	c.Record(Event{WorkspaceKey: workspace.KeyFromContext(ctx), SegmentKey: segmentKey})
}

func (c *Collector) warnDrop(reason string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if time.Since(c.lastWarnTime) > warnThrottle {
		slog.Warn("metrics collector: dropping events", "reason", reason)
		c.lastWarnTime = time.Now()
	}
}

//nolint:cyclop // The event loop intentionally centralizes channel draining and timed flushing.
func (c *Collector) loop() {
	defer close(c.done)
	ticker := time.NewTicker(flushInterval)
	defer ticker.Stop()

	var (
		evalBuf  []Event
		latBuf   []latencyEvent
		cbBuf    []cbEvent
		rlCounts = make(map[string]int64)
	)

	flush := func() {
		if len(evalBuf) == 0 && len(latBuf) == 0 && len(cbBuf) == 0 && len(rlCounts) == 0 {
			return
		}
		c.flush(evalBuf, latBuf, cbBuf, rlCounts)
		clear(evalBuf)
		clear(latBuf)
		clear(cbBuf)
		evalBuf = evalBuf[:0]
		latBuf = latBuf[:0]
		cbBuf = cbBuf[:0]
		clear(rlCounts)
	}

	for {
		select {
		case e := <-c.events:
			evalBuf = append(evalBuf, e)
		case l := <-c.latencies:
			latBuf = append(latBuf, l)
		case cb := <-c.cbEvents:
			cbBuf = append(cbBuf, cb)
		case e := <-c.rlEvents:
			rlCounts[e.workspaceKey]++
		case <-ticker.C:
			flush()
		case <-c.stop:
			// Drain remaining
		drainLoop:
			for {
				select {
				case e := <-c.events:
					evalBuf = append(evalBuf, e)
				case l := <-c.latencies:
					latBuf = append(latBuf, l)
				case cb := <-c.cbEvents:
					cbBuf = append(cbBuf, cb)
				case e := <-c.rlEvents:
					rlCounts[e.workspaceKey]++
				default:
					break drainLoop
				}
			}
			flush()
			return
		}
		if len(evalBuf)+len(latBuf)+len(cbBuf)+len(rlCounts) >= batchSize {
			flush()
		}
	}
}

func (c *Collector) flush(events []Event, latencies []latencyEvent, cbEvents []cbEvent, rlCounts map[string]int64) {
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	if !c.available(ctx) {
		c.warnDrop("redis unavailable")
		return
	}

	now := time.Now().UTC()
	day := now.Format(time.DateOnly)
	// Keep seven UTC day buckets. Each write uses the same expiration for its bucket.
	expiresAt := now.Truncate(24 * time.Hour).Add(metricTTL)
	pipe := c.rdb.TxPipeline()

	touched := make(map[string]struct{})
	track := func(key string) string {
		touched[key] = struct{}{}
		return key
	}

	labels := make(dimensionBatch)
	for _, e := range events {
		recordEvent(ctx, pipe, labels, e, func(suffix string) string {
			return track(workspaceMetricKey(e.WorkspaceKey, day, suffix))
		})
	}

	labels.write(ctx, pipe, day, track)

	latencyKeys := make(map[string]struct{})
	for _, l := range latencies {
		key := track(workspaceMetricKey(l.workspaceKey, day, "ext:latency"))
		latencyKeys[key] = struct{}{}
		pipe.RPush(ctx, key, l.ms)
	}
	for key := range latencyKeys {
		pipe.LTrim(ctx, key, -int64(latencyCap), -1)
	}

	for _, cb := range cbEvents {
		field := "close"
		if cb.open {
			field = "open"
		}
		pipe.HIncrBy(ctx, track(workspaceMetricKey(cb.workspaceKey, day, "ext:cb")), field, 1)
	}

	for workspaceKey, count := range rlCounts {
		pipe.IncrBy(ctx, track(workspaceMetricKey(workspaceKey, day, "rl:reject")), count)
	}
	for key := range touched {
		pipe.ExpireAt(ctx, key, expiresAt)
	}

	if _, err := pipe.Exec(ctx); err != nil {
		c.mu.Lock()
		if time.Since(c.lastWarnTime) > warnThrottle {
			slog.Warn("metrics collector: redis pipeline error", "error", err)
			c.lastWarnTime = time.Now()
		}
		c.mu.Unlock()
	}
}

func workspaceMetricKey(workspaceKey, day, suffix string) string {
	if workspaceKey == "" {
		workspaceKey = workspace.DefaultKey
	}
	return fmt.Sprintf("%sws:%s:%s:{%s}", keyPrefix, workspaceKey, suffix, day)
}

func recordEvent(ctx context.Context, pipe redis.Pipeliner, labels dimensionBatch, event Event, key func(string) string) {
	switch {
	case event.FeatureKey != "" || event.ErrorCode != "":
		pipe.Incr(ctx, key("eval:daily"))
		if event.FeatureKey != "" {
			pipe.ZIncrBy(ctx, key("eval:feature"), 1, event.FeatureKey)
		}
		if event.Reason != "" {
			pipe.HIncrBy(ctx, key("eval:reason"), event.Reason, 1)
		}
		labels.add(event)
	case event.CacheHit:
		pipe.Incr(ctx, key("cache:hit"))
	case event.CacheMiss:
		pipe.Incr(ctx, key("cache:miss"))
	case event.SegmentKey != "":
		pipe.ZIncrBy(ctx, key("seg:lookup"), 1, event.SegmentKey)
	}
}

// --- Read helpers (used by handler) ---

// DailyCount returns the total eval count for a date.
func (c *Collector) DailyCount(ctx context.Context, day string) int64 {
	val, err := c.rdb.Get(ctx, workspaceMetricKey(workspace.KeyFromContext(ctx), day, "eval:daily")).Int64()
	if err != nil {
		return 0
	}
	return val
}

// DailyEvaluationCount holds the totals for one date in a workspace.
type DailyEvaluationCount struct {
	Date   string `json:"date"`
	Total  int64  `json:"total"`
	Errors int64  `json:"errors"`
}

// ReasonBreakdown returns the reason counts for a date.
func (c *Collector) ReasonBreakdown(ctx context.Context, day string) map[string]int64 {
	return c.hgetAllInt(ctx, workspaceMetricKey(workspace.KeyFromContext(ctx), day, "eval:reason"))
}

// CacheHits returns cache hits for a date.
func (c *Collector) CacheHits(ctx context.Context, day string) int64 {
	val, err := c.rdb.Get(ctx, workspaceMetricKey(workspace.KeyFromContext(ctx), day, "cache:hit")).Int64()
	if err != nil {
		return 0
	}
	return val
}

// CacheMisses returns cache misses for a date.
func (c *Collector) CacheMisses(ctx context.Context, day string) int64 {
	val, err := c.rdb.Get(ctx, workspaceMetricKey(workspace.KeyFromContext(ctx), day, "cache:miss")).Int64()
	if err != nil {
		return 0
	}
	return val
}

// RateLimitRejects returns rate limit rejections for a date.
func (c *Collector) RateLimitRejects(ctx context.Context, day string) int64 {
	val, err := c.rdb.Get(ctx, workspaceMetricKey(workspace.KeyFromContext(ctx), day, "rl:reject")).Int64()
	if err != nil {
		return 0
	}
	return val
}

// ExternalLatencyPercentiles returns p50, p95 (ms) and the valid sample count for a date.
func (c *Collector) ExternalLatencyPercentiles(ctx context.Context, day string) (p50, p95 float64, count int) {
	vals, err := c.rdb.LRange(ctx, workspaceMetricKey(workspace.KeyFromContext(ctx), day, "ext:latency"), -latencyCap, -1).Result()
	if err != nil {
		return 0, 0, 0
	}
	return latencySummary(vals)
}

func latencySummary(vals []string) (p50, p95 float64, count int) {
	samples := make([]float64, 0, len(vals))
	for _, v := range vals {
		f, err := strconv.ParseFloat(v, 64)
		if err == nil && f >= 0 && !math.IsInf(f, 0) {
			samples = append(samples, f)
		}
	}
	sort.Float64s(samples)
	return percentile(samples, 50), percentile(samples, 95), len(samples)
}

// CircuitBreakerCounts returns open/close event counts for a date.
func (c *Collector) CircuitBreakerCounts(ctx context.Context, day string) (openCount, closeCount int64) {
	m := c.hgetAllInt(ctx, workspaceMetricKey(workspace.KeyFromContext(ctx), day, "ext:cb"))
	return m["open"], m["close"]
}

func (c *Collector) hgetAllInt(ctx context.Context, key string) map[string]int64 {
	m, err := c.rdb.HGetAll(ctx, key).Result()
	if err != nil {
		return nil
	}
	return parseCounters(m)
}

func parseCounters(m map[string]string) map[string]int64 {
	out := make(map[string]int64, len(m))
	for k, v := range m {
		n, _ := strconv.ParseInt(v, 10, 64)
		out[k] = n
	}
	return out
}

func percentile(sorted []float64, pct float64) float64 {
	if len(sorted) == 0 {
		return 0
	}
	idx := (pct / 100) * float64(len(sorted)-1)
	lower := int(math.Floor(idx))
	upper := int(math.Ceil(idx))
	if lower == upper || upper >= len(sorted) {
		return sorted[lower]
	}
	frac := idx - float64(lower)
	return sorted[lower]*(1-frac) + sorted[upper]*frac
}
