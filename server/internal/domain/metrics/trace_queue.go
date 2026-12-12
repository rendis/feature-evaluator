package evalmetrics

import (
	"context"
	"log/slog"
	"sync"
	"sync/atomic"
	"time"

	"github.com/rendis/feature-evaluator/internal/domain/observability"
)

const (
	traceQueueCapacity = 512
	traceBatchSize     = 16
)

// A single lazy worker bounds both queue memory and concurrent database writes.
type traceQueue struct {
	mu      sync.Mutex
	pending chan observability.EvaluationTrace
	done    chan struct{}
	cancel  context.CancelFunc
	stopped bool

	dropped          atomic.Uint64
	redisFailures    atomic.Uint64
	postgresFailures atomic.Uint64
	reported         uint64 // worker only
}

func (s *ObservabilityService) enqueue(trace observability.EvaluationTrace) {
	if s.rdb == nil && s.traceRepo == nil {
		return
	}
	q := &s.queue
	q.mu.Lock()
	defer q.mu.Unlock()
	if q.stopped {
		q.dropped.Add(1)
		return
	}
	if q.pending == nil {
		ctx, cancel := context.WithCancel(context.Background())
		q.cancel = cancel
		q.pending = make(chan observability.EvaluationTrace, traceQueueCapacity)
		q.done = make(chan struct{})
		go s.writeTraces(ctx)
	}
	select {
	case q.pending <- trace:
	default:
		q.dropped.Add(1)
	}
}

// Stop drains accepted traces. On deadline, cancel the current batch and discard the backlog.
func (s *ObservabilityService) Stop(ctx context.Context) error {
	q := &s.queue
	q.mu.Lock()
	if !q.stopped && q.pending != nil {
		close(q.pending)
	}
	q.stopped = true
	done, cancel := q.done, q.cancel
	q.mu.Unlock()
	if done == nil {
		return nil
	}
	select {
	case <-done:
		return nil
	case <-ctx.Done():
		cancel()
		<-done
		return ctx.Err()
	}
}

func (s *ObservabilityService) writeTraces(ctx context.Context) {
	q := &s.queue
	defer close(q.done)
	defer q.cancel()
	defer q.reportLosses()
	lastReport := time.Now()
	var batch [traceBatchSize]observability.EvaluationTrace
	for first := range q.pending {
		if ctx.Err() != nil {
			q.dropped.Add(1)
			continue
		}
		batch[0] = first
		n := 1
		for n < len(batch) && len(q.pending) > 0 {
			batch[n] = <-q.pending
			n++
		}
		s.recordTraces(ctx, batch[:n])
		clear(batch[:n])
		if time.Since(lastReport) >= warnThrottle {
			q.reportLosses()
			lastReport = time.Now()
		}
	}
}

func (q *traceQueue) reportLosses() {
	dropped, redisFailed, postgresFailed := q.dropped.Load(), q.redisFailures.Load(), q.postgresFailures.Load()
	if total := dropped + redisFailed + postgresFailed; total > q.reported {
		q.reported = total
		slog.Warn("evaluation trace losses since startup", "dropped", dropped, "redisFailed", redisFailed, "postgresFailed", postgresFailed)
	}
}
