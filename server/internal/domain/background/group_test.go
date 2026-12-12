package background

import (
	"context"
	"sync/atomic"
	"testing"
	"time"

	"github.com/rendis/feature-evaluator/internal/domain/workspace"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestGroupDetachesCanceledRequestAndBoundsConcurrentWrites(t *testing.T) {
	type unrelatedKey struct{}
	g := NewGroup(2)
	ctx := workspace.WithKey(WithGroup(t.Context(), g), "isolated")
	ctx, cancel := context.WithCancel(context.WithValue(ctx, unrelatedKey{}, "discard"))
	cancel()

	var active, peak, completed atomic.Int32
	started, resume := make(chan struct{}, 2), make(chan struct{})
	scheduled := make(chan struct{})
	go func() {
		defer close(scheduled)
		for i := range 20 {
			Go(ctx, func(task context.Context) {
				assert.Equal(t, "isolated", workspace.KeyFromContext(task))
				assert.Nil(t, task.Value(unrelatedKey{}))
				assert.NoError(t, task.Err())
				deadline, ok := task.Deadline()
				assert.True(t, ok && time.Until(deadline) <= 2*time.Second)
				n := active.Add(1)
				for prev := peak.Load(); n > prev && !peak.CompareAndSwap(prev, n); prev = peak.Load() {
				}
				if i < 2 {
					started <- struct{}{}
				}
				<-resume
				active.Add(-1)
				completed.Add(1)
			})
		}
	}()
	<-started
	<-started
	close(resume)
	<-scheduled
	g.Wait()
	require.EqualValues(t, 2, peak.Load())
	require.EqualValues(t, 20, completed.Load())
}
