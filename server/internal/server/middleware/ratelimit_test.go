package middleware

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/go-redis/redis_rate/v10"
)

func TestRateLimiterSkipsRedisDuringCooldown(t *testing.T) {
	t.Parallel()

	gin.SetMode(gin.TestMode)

	now := time.Date(2026, time.March, 8, 12, 0, 0, 0, time.UTC)
	allowCalls := 0

	rl := &RateLimiter{
		now:      func() time.Time { return now },
		cooldown: 30 * time.Second,
	}
	rl.allow = func(_ *gin.Context, _ string, _ int) (*redis_rate.Result, error) {
		allowCalls++
		if allowCalls == 1 {
			return nil, errors.New("redis unavailable")
		}
		return &redis_rate.Result{Allowed: 1}, nil
	}

	router := gin.New()
	router.Use(rl.Limit("fe:rl:test:", 10, func(_ *gin.Context) string { return "tester" }))
	router.GET("/limited", func(c *gin.Context) {
		c.Status(http.StatusNoContent)
	})

	req := httptest.NewRequest(http.MethodGet, "/limited", nil)
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, req)

	if rec.Code != http.StatusNoContent {
		t.Fatalf("first response status = %d, want %d", rec.Code, http.StatusNoContent)
	}
	if allowCalls != 1 {
		t.Fatalf("allow calls after first request = %d, want 1", allowCalls)
	}

	rec = httptest.NewRecorder()
	router.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/limited", nil))

	if rec.Code != http.StatusNoContent {
		t.Fatalf("second response status = %d, want %d", rec.Code, http.StatusNoContent)
	}
	if allowCalls != 1 {
		t.Fatalf("allow calls during cooldown = %d, want 1", allowCalls)
	}

	now = now.Add(31 * time.Second)

	rec = httptest.NewRecorder()
	router.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/limited", nil))

	if rec.Code != http.StatusNoContent {
		t.Fatalf("third response status = %d, want %d", rec.Code, http.StatusNoContent)
	}
	if allowCalls != 2 {
		t.Fatalf("allow calls after cooldown = %d, want 2", allowCalls)
	}
}

func TestRateLimiterPseudonymizesIdentifiersAndRoundsRetryAfterUp(t *testing.T) {
	const identifier = "owner@example.test"
	var observed []string
	limiter := &RateLimiter{
		now: time.Now,
		allow: func(_ *gin.Context, key string, _ int) (*redis_rate.Result, error) {
			observed = append(observed, key)
			return &redis_rate.Result{RetryAfter: 1100 * time.Millisecond}, nil
		},
	}
	router := gin.New()
	router.GET("/limited", limiter.Limit("admin:", 10, func(_ *gin.Context) string { return identifier }))
	for range 2 {
		resp := httptest.NewRecorder()
		router.ServeHTTP(resp, httptest.NewRequest(http.MethodGet, "/limited", nil))
		if resp.Code != http.StatusTooManyRequests || resp.Header().Get("Retry-After") != "2" {
			t.Fatalf("unexpected rate limit response: %d, %q", resp.Code, resp.Header().Get("Retry-After"))
		}
	}
	if len(observed) != 2 || observed[0] != observed[1] || !strings.HasPrefix(observed[0], "admin:") || strings.Contains(observed[0], identifier) {
		t.Fatal("rate limit keys should be stable, scoped and free of plaintext identifiers")
	}
}

func TestCancelledCallerDoesNotBypassRateLimitForOtherRequests(t *testing.T) {
	rl := &RateLimiter{
		now:      time.Now,
		cooldown: defaultRateLimiterCooldown,
		allow: func(c *gin.Context, _ string, _ int) (*redis_rate.Result, error) {
			if err := c.Request.Context().Err(); err != nil {
				return nil, err
			}
			return &redis_rate.Result{RetryAfter: time.Second}, nil
		},
	}
	r := gin.New()
	r.GET("/limited", rl.Limit("review:", 1, func(*gin.Context) string { return "caller" }))
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	r.ServeHTTP(httptest.NewRecorder(), httptest.NewRequestWithContext(ctx, http.MethodGet, "/limited", nil))
	resp := httptest.NewRecorder()
	r.ServeHTTP(resp, httptest.NewRequest(http.MethodGet, "/limited", nil))
	if resp.Code != http.StatusTooManyRequests {
		t.Fatalf("status=%d after cancellation", resp.Code)
	}
}
