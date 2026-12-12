package schedule

import (
	"context"
	"errors"
	"log/slog"
	"time"

	"github.com/rendis/feature-evaluator/internal/domain/changelog"
	"github.com/rendis/feature-evaluator/internal/domain/feature"
	"github.com/rendis/feature-evaluator/internal/domain/workspace"
	"github.com/rendis/feature-evaluator/pkg/apierror"
)

const workerInterval = 30 * time.Second

// Worker polls for pending scheduled changes and executes them.
type Worker struct {
	repo         Repository
	featureSvc   *feature.Service
	changelogSvc *changelog.Service
	invalidate   func(context.Context, string, string)
	cancel       context.CancelFunc
	doneCh       chan struct{}
}

// NewWorker creates a new schedule worker.
func NewWorker(repo Repository, featureSvc *feature.Service, changelogSvc *changelog.Service, invalidate func(context.Context, string, string)) *Worker {
	return &Worker{
		repo:         repo,
		featureSvc:   featureSvc,
		changelogSvc: changelogSvc,
		invalidate:   invalidate,
		doneCh:       make(chan struct{}),
	}
}

// Start begins the background polling loop.
func (w *Worker) Start() {
	slog.Info("schedule worker started", "interval", workerInterval)
	ctx, cancel := context.WithCancel(context.Background())
	w.cancel = cancel
	go w.run(ctx)
}

// Stop signals the worker to shut down and waits for it to finish.
func (w *Worker) Stop() {
	slog.Info("stopping schedule worker")
	w.cancel()
	<-w.doneCh
	slog.Info("schedule worker stopped")
}

func (w *Worker) run(ctx context.Context) {
	defer close(w.doneCh)

	ticker := time.NewTicker(workerInterval)
	defer ticker.Stop()

	// Run once immediately on start
	w.Poll(ctx)

	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			w.Poll(ctx)
		}
	}
}

// Poll processes due changes once, without waiting for the next tick.
func (w *Worker) Poll(ctx context.Context) {
	var skipped []string
	for ctx.Err() == nil {
		sc, err := w.processNext(ctx, skipped)
		if sc == nil {
			if err != nil && ctx.Err() == nil {
				slog.Error("claiming pending schedule", "error", err)
			}
			return
		}
		if err != nil && ctx.Err() == nil {
			slog.Error("processing pending schedule", "error", err,
				"id", sc.ID, "workspace", sc.WorkspaceKey, "feature", sc.FeatureKey)
			skipped = append(skipped, sc.ID)
		}
	}
}

// ProcessNext commits one due change, reporting false when nothing was processed.
func (w *Worker) ProcessNext(ctx context.Context) (bool, error) {
	sc, err := w.processNext(ctx, nil)
	return sc != nil && err == nil, err
}

func (w *Worker) processNext(ctx context.Context, skipped []string) (*ScheduledChange, error) {
	var sc *ScheduledChange
	err := w.repo.WithinTx(ctx, func(txCtx context.Context) error {
		var err error
		sc, err = w.repo.ClaimNextPending(txCtx, skipped...)
		if err != nil || sc == nil {
			return err
		}
		return w.execute(txCtx, sc)
	})
	if err == nil && sc != nil && sc.Status == StatusCompleted && w.invalidate != nil {
		w.invalidate(context.WithoutCancel(ctx), sc.WorkspaceKey, sc.FeatureKey)
	}
	return sc, err
}

func (w *Worker) execute(ctx context.Context, sc *ScheduledChange) error {
	ctx = workspace.WithKey(ctx, sc.WorkspaceKey)
	if err := w.applyChange(ctx, sc); err != nil {
		// Only deterministic validation errors are terminal. Storage errors
		// must roll back the claim and any partially applied feature changes.
		var payloadErr *payloadError
		var apiErr *apierror.APIError
		if !errors.As(err, &payloadErr) && (!errors.As(err, &apiErr) || apiErr.HTTPStatus >= 500) {
			return err
		}
		slog.Error("invalid scheduled change", "id", sc.ID, "error", err)
		return w.repo.SetFailed(ctx, sc.ID, err.Error())
	}
	if err := w.recordChangelog(ctx, sc); err != nil {
		return err
	}
	sc.Status = StatusCompleted
	return w.repo.SetCompleted(ctx, sc.ID)
}

func (w *Worker) applyChange(ctx context.Context, sc *ScheduledChange) error {
	if sc.ChangeType == ChangeToggle {
		var f feature.Feature
		if err := sc.applyPayload(&f); err != nil {
			return err
		}
		return w.featureSvc.Toggle(ctx, sc.FeatureKey, f.Enabled, "system:scheduler")
	}

	f, err := w.featureSvc.GetByKey(ctx, sc.FeatureKey)
	if err != nil {
		return err
	}
	if err := sc.applyPayload(f); err != nil {
		return err
	}
	f.UpdatedBy = "system:scheduler"
	return w.featureSvc.Update(ctx, f)
}

func (w *Worker) recordChangelog(ctx context.Context, sc *ScheduledChange) error {
	if w.changelogSvc == nil {
		return nil
	}

	action := changelog.ActionUpdate
	if sc.ChangeType == ChangeToggle {
		action = changelog.ActionToggle
	}

	entry := &changelog.ChangeEntry{
		EntityType: changelog.EntityFeature,
		EntityKey:  sc.FeatureKey,
		Action:     action,
		Actor:      "system:scheduler",
		ActorType:  changelog.ActorSystem,
		Metadata: map[string]any{
			"scheduleId": sc.ID,
			"changeType": sc.ChangeType,
		},
	}

	return w.changelogSvc.Record(ctx, entry)
}
