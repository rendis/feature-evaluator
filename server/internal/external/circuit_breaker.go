package external

import (
	"context"
	"errors"
	"sync"
	"time"

	"github.com/hashicorp/golang-lru/v2/simplelru"
	"github.com/sony/gobreaker/v2"
)

// Keep recently used API revisions without retaining every retired API forever.
const maxCircuitBreakers = 4096

// A caller's own deadline or cancellation says nothing about the upstream.
type callerCancellation struct{ error }

func (e callerCancellation) Unwrap() error { return e.error }

// CBStateChangeFunc is called when a circuit breaker transitions state.
// opened is true when the circuit opens, false when it closes.
type CBStateChangeFunc func(workspaceKey string, opened bool)

type circuitKey struct {
	workspaceKey string
	apiKey       string
}

// CircuitBreakerManager manages separate circuit breakers for APIs in each workspace.
type CircuitBreakerManager struct {
	mu            sync.Mutex
	breakers      *simplelru.LRU[circuitKey, *gobreaker.CircuitBreaker[*httpCallResult]]
	onStateChange CBStateChangeFunc
}

// NewCircuitBreakerManager creates a new circuit breaker manager.
func NewCircuitBreakerManager() *CircuitBreakerManager {
	breakers, err := simplelru.NewLRU[circuitKey, *gobreaker.CircuitBreaker[*httpCallResult]](maxCircuitBreakers, nil)
	if err != nil {
		panic(err) // The capacity is a positive constant.
	}
	return &CircuitBreakerManager{breakers: breakers}
}

// SetOnStateChange sets the callback for circuit breaker state transitions.
func (m *CircuitBreakerManager) SetOnStateChange(fn CBStateChangeFunc) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.onStateChange = fn
}

func (m *CircuitBreakerManager) get(workspaceKey, apiKey string) *gobreaker.CircuitBreaker[*httpCallResult] {
	key := circuitKey{workspaceKey: workspaceKey, apiKey: apiKey}
	m.mu.Lock()
	defer m.mu.Unlock()

	if cb, ok := m.breakers.Get(key); ok {
		return cb
	}

	stateChangeFn := m.onStateChange
	cb := gobreaker.NewCircuitBreaker[*httpCallResult](gobreaker.Settings{
		Name:        apiKey,
		MaxRequests: 3,
		Interval:    60 * time.Second,
		Timeout:     30 * time.Second,
		ReadyToTrip: func(counts gobreaker.Counts) bool {
			return counts.ConsecutiveFailures >= 3
		},
		IsExcluded: func(err error) bool {
			_, canceled := err.(callerCancellation)
			return canceled || errors.Is(err, context.Canceled)
		},
		OnStateChange: func(_ string, _, to gobreaker.State) {
			if stateChangeFn == nil {
				return
			}
			switch to {
			case gobreaker.StateOpen:
				stateChangeFn(workspaceKey, true)
			case gobreaker.StateClosed:
				stateChangeFn(workspaceKey, false)
			}
		},
	})

	m.breakers.Add(key, cb)
	return cb
}
