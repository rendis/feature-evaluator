// Package background tracks short persistence tasks spawned by HTTP handlers.
package background

import (
	"context"
	"sync"
	"time"

	"github.com/rendis/feature-evaluator/internal/domain/workspace"
)

type groupKey struct{}

// Group limits concurrent writes and waits for them after HTTP has drained.
type Group struct {
	slots chan struct{}
	wg    sync.WaitGroup
}

// NewGroup creates a group with backpressure instead of dropping writes.
func NewGroup(limit int) *Group {
	return &Group{slots: make(chan struct{}, max(1, limit))}
}

// WithGroup attaches a server's group to the base context of its requests.
func WithGroup(ctx context.Context, g *Group) context.Context {
	return context.WithValue(ctx, groupKey{}, g)
}

// Go detaches the task from the request, retaining only its workspace.
// Callers outside a server run inline so no untracked tasks outlive them.
func Go(ctx context.Context, write func(context.Context)) {
	key := workspace.KeyFromContext(ctx)
	run := func() {
		taskCtx, cancel := context.WithTimeout(workspace.WithKey(context.Background(), key), 2*time.Second)
		defer cancel()
		write(taskCtx)
	}
	g, _ := ctx.Value(groupKey{}).(*Group)
	if g == nil {
		run()
		return
	}
	g.slots <- struct{}{}
	g.wg.Go(func() {
		defer func() { <-g.slots }()
		run()
	})
}

// Wait must be called only once the server has stopped accepting work.
func (g *Group) Wait() { g.wg.Wait() }
