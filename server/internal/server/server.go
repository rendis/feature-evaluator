package server

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"strconv"
	"sync"
	"time"

	"github.com/gin-gonic/gin"
	swaggerFiles "github.com/swaggo/files"
	ginSwagger "github.com/swaggo/gin-swagger"

	_ "github.com/rendis/feature-evaluator/docs" // swagger generated docs
	"github.com/rendis/feature-evaluator/internal/config"
	"github.com/rendis/feature-evaluator/internal/domain/apikey"
	"github.com/rendis/feature-evaluator/internal/domain/audit"
	"github.com/rendis/feature-evaluator/internal/domain/authprofile"
	"github.com/rendis/feature-evaluator/internal/domain/background"
	"github.com/rendis/feature-evaluator/internal/domain/changelog"
	"github.com/rendis/feature-evaluator/internal/domain/evaluation"
	"github.com/rendis/feature-evaluator/internal/domain/experiment"
	"github.com/rendis/feature-evaluator/internal/domain/externalapi"
	"github.com/rendis/feature-evaluator/internal/domain/feature"
	"github.com/rendis/feature-evaluator/internal/domain/member"
	evalmetrics "github.com/rendis/feature-evaluator/internal/domain/metrics"
	"github.com/rendis/feature-evaluator/internal/domain/pack"
	"github.com/rendis/feature-evaluator/internal/domain/schedule"
	"github.com/rendis/feature-evaluator/internal/domain/securitypolicy"
	"github.com/rendis/feature-evaluator/internal/domain/segment"
	"github.com/rendis/feature-evaluator/internal/domain/tag"
	"github.com/rendis/feature-evaluator/internal/domain/workspace"
	"github.com/rendis/feature-evaluator/internal/engine"
	"github.com/rendis/feature-evaluator/internal/external"
	"github.com/rendis/feature-evaluator/internal/handler"
	"github.com/rendis/feature-evaluator/internal/incomingauth"
	"github.com/rendis/feature-evaluator/internal/secrets"
	"github.com/rendis/feature-evaluator/internal/server/middleware"
	"github.com/rendis/feature-evaluator/internal/storage/postgres"
	redisclient "github.com/rendis/feature-evaluator/internal/storage/redis"
)

// Server holds all dependencies and the HTTP server.
type Server struct {
	cfg              *config.Config
	httpServer       *http.Server
	observability    *evalmetrics.ObservabilityService
	metricsCollector *evalmetrics.Collector
	scheduleWorker   *schedule.Worker
	securityPolicy   *securitypolicy.Service
}

// New creates a new Server with all routes configured.
//
//nolint:funlen // Wiring all repositories, services, handlers, and routes is inherently a large composition root.
func New(ctx context.Context, cfg *config.Config, postgresDB *postgres.Client, redis *redisclient.Client, secretCipher *secrets.Cipher) (*Server, error) {
	if cfg.Log.Format == "json" {
		gin.SetMode(gin.ReleaseMode)
	}

	router := gin.New()
	if err := router.SetTrustedProxies(cfg.Server.TrustedProxies); err != nil {
		return nil, fmt.Errorf("setting trusted proxies: %w", err)
	}

	securityPolicyRepo := postgres.NewSecurityPolicyRepo(postgresDB)
	securityPolicySvc := securitypolicy.NewService(securityPolicyRepo, securitypolicy.ManagedPolicy{
		CORSOrigins: cfg.CORS.AllowOrigins,
	})
	loadCtx, cancel := context.WithTimeout(ctx, cfg.Postgres.ConnectTimeout)
	defer cancel()
	if err := securityPolicySvc.Load(loadCtx); err != nil {
		return nil, fmt.Errorf("loading security policy: %w", err)
	}

	// Global middleware
	router.Use(
		middleware.Recovery(),
		middleware.RequestID(),
		middleware.BodySizeLimit(1<<20), // 1MB global default
		middleware.Logging(),
		middleware.CORS(securityPolicySvc),
		middleware.TenantExtractor(),
		middleware.WorkspaceResolver(),
	)

	// Repositories
	memberRepo := postgres.NewMemberRepo(postgresDB)
	baseFeatureRepo := postgres.NewFeatureRepo(postgresDB)
	featureRepo := redisclient.NewCachedFeatureRepo(baseFeatureRepo, redis)
	segmentRepo := postgres.NewSegmentRepo(postgresDB)
	segmentRecordRepo := postgres.NewSegmentRecordRepo(postgresDB)
	evalErrorRepo := postgres.NewEvalErrorRepo(postgresDB)
	evalTraceRepo := postgres.NewEvalTraceRepo(postgresDB)
	apiKeyRepo := postgres.NewAPIKeyRepo(postgresDB)
	authProfileRepo := postgres.NewAuthProfileRepo(postgresDB)
	externalAPIRepo := postgres.NewExternalAPIRepo(postgresDB)
	tagRepo := postgres.NewTagRepo(postgresDB)
	packRepo := postgres.NewPackRepo(postgresDB)
	packActivationRepo := postgres.NewPackActivationRepo(postgresDB)
	changelogRepo := postgres.NewChangelogRepo(postgresDB)
	workspaceRepo := postgres.NewWorkspaceRepo(postgresDB)
	scheduleRepo := postgres.NewScheduleRepo(postgresDB)
	experimentRepo := postgres.NewExperimentRepo(postgresDB)
	exposureRepo := postgres.NewExposureRepo(postgresDB)
	conversionRepo := postgres.NewConversionRepo(postgresDB)

	// Engine
	exprEngine, err := engine.New()
	if err != nil {
		return nil, fmt.Errorf("creating expression engine: %w", err)
	}

	// Services
	memberSvc := member.NewService(memberRepo)
	featureSvc := feature.NewService(featureRepo)
	segmentCache := redisclient.NewSegmentCache(redis)
	segmentSvc := segment.NewService(segmentRepo, segmentRecordRepo, segmentCache)
	segmentSvc.SetTxManager(postgresDB)
	auditSvc := audit.NewService(evalErrorRepo)
	apiKeySvc := apikey.NewService(apiKeyRepo)
	authProfileSvc := authprofile.NewService(authProfileRepo, secretCipher)
	externalAPISvc := externalapi.NewService(externalAPIRepo, secretCipher)
	tagSvc := tag.NewService(tagRepo)
	packSvc := pack.NewService(packRepo, packActivationRepo)
	changelogSvc := changelog.NewService(changelogRepo)
	workspaceSvc := workspace.NewService(workspaceRepo)
	// Read the locked PostgreSQL row during execution and invalidate Redis only after commit.
	scheduleFeatures := feature.NewService(baseFeatureRepo)
	scheduleSvc := schedule.NewService(scheduleRepo, scheduleFeatures)
	experimentCache := redisclient.NewExperimentCache(redis)
	experimentSvc := experiment.NewService(experimentRepo, exposureRepo, conversionRepo, featureSvc, experimentCache)
	experimentSvc.SetTxManager(postgresDB)
	evalSvc := evaluation.NewService(featureRepo, segmentSvc, auditSvc, exprEngine)
	evalSvc.SetPackService(packSvc)
	evalSvc.SetExperimentService(experimentSvc)
	authValidator := incomingauth.NewValidator(redis, authProfileSvc)
	evalSvc.SetAuthValidator(authValidator)

	// External caller (created early so resolver can reference it)
	extCaller := external.NewCaller(redis, secretCipher)
	extAPIResolver := external.NewAPIResolver(externalAPISvc, extCaller)
	evalSvc.SetExternalAPIResolver(extAPIResolver)
	metricsCollector := evalmetrics.NewCollector(redis)
	observabilitySvc := evalmetrics.NewObservabilityService(redis, evalTraceRepo, metricsCollector)
	evalSvc.SetObserver(observabilitySvc)

	// Schedule worker
	scheduleWorker := schedule.NewWorker(scheduleRepo, scheduleFeatures, changelogSvc, func(ctx context.Context, ws, key string) {
		_ = redis.Del(ctx, redisclient.FeatureWorkspaceKey(ws, key))
	})

	// Hook: cache access metrics
	redis.OnCacheAccess = metricsCollector.RecordCacheAccess

	// Hook: segment lookup metrics
	evalSvc.SetOnSegmentLookup(metricsCollector.RecordSegmentLookup)

	// External caller metrics hooks
	extCaller.SetOnLatency(metricsCollector.RecordExternalLatency)
	extCaller.CBManager().SetOnStateChange(metricsCollector.RecordCircuitBreakerEvent)
	// JWT validator
	jwtValidator := middleware.NewJWTValidator(cfg.OIDC.Issuer, cfg.OIDC.Audience)

	// Rate limiter
	rateLimiter := middleware.NewRateLimiter(redis.Underlying())
	rateLimiter.SetOnReject(metricsCollector.RecordRateLimitReject)

	// Handlers
	healthHandler := handler.NewHealthHandler(postgresDB, redis)
	memberHandler := handler.NewMemberHandler(memberSvc)
	authProfileHandler := handler.NewAuthProfileHandler(authProfileSvc, authValidator, extCaller)
	externalAPIHandler := handler.NewExternalAPIHandler(externalAPISvc, extCaller)
	featureHandler := handler.NewFeatureHandler(featureSvc, tagSvc, packSvc, changelogSvc)
	tagHandler := handler.NewTagHandler(tagSvc)
	packHandler := handler.NewPackHandler(packSvc, changelogSvc)
	ruleHandler := handler.NewRuleHandler(featureSvc, segmentSvc, packSvc, externalAPISvc, extAPIResolver, exprEngine, changelogSvc)
	changelogHandler := handler.NewChangelogHandler(changelogSvc)
	evalHandler := handler.NewEvalHandler(evalSvc)
	ofrepHandler := handler.NewOFREPHandler(evalSvc)
	segmentHandler := handler.NewSegmentHandler(segmentSvc, changelogSvc)
	auditHandler := handler.NewAuditHandler(auditSvc)
	featureObservabilityHandler := handler.NewFeatureObservabilityHandler(observabilitySvc)
	dashboardHandler := handler.NewDashboardHandler(postgres.NewDashboardRepo(postgresDB), metricsCollector, postgresDB, redis)
	apiKeyHandler := handler.NewAPIKeyHandler(apiKeySvc)
	metricsHandler := handler.NewMetricsHandler(metricsCollector)
	workspaceHandler := handler.NewWorkspaceHandler(workspaceSvc, memberSvc, postgresDB)
	securityPolicyHandler := handler.NewSecurityPolicyHandler(securityPolicySvc)
	scheduleHandler := handler.NewScheduleHandler(scheduleSvc)
	experimentHandler := handler.NewExperimentHandler(experimentSvc, changelogSvc)

	// Routes under /features base path
	base := router.Group("/features")

	// Swagger UI (config-gated, no auth)
	if cfg.Server.SwaggerUI {
		base.GET("/swagger/*any", ginSwagger.WrapHandler(swaggerFiles.Handler))
	}

	// Health endpoints (no auth)
	base.GET("/healthz", healthHandler.Liveness)
	base.GET("/readyz", healthHandler.Readiness)

	// Inbound credentials are validated by the feature's configured auth profile.
	evalMiddleware := []gin.HandlerFunc{
		middleware.RequireActiveWorkspace(workspaceSvc),
		rateLimiter.Limit("fe:rl:eval:", cfg.RateLimit.EvalPerSecond, (*gin.Context).ClientIP),
	}
	evalGroup := base.Group("", evalMiddleware...)
	evalGroup.POST("/eval", evalHandler.Evaluate)
	evalGroup.POST("/eval/bulk", evalHandler.BulkEvaluate)
	evalGroup.POST("/eval/active", evalHandler.EvaluateAll)
	evalGroup.POST("/eval/conversions",
		middleware.ConversionAuth(cfg.Auth, memberSvc, jwtValidator, apiKeySvc),
		middleware.RequirePermission(member.PermExperimentsWrite),
		experimentHandler.RecordConversion,
	)

	// OFREP clients use the root path. OpenAPI clients share the configured /features base.
	for _, root := range []*gin.RouterGroup{&router.RouterGroup, base} {
		ofrep := root.Group("/ofrep/v1", evalMiddleware...)
		ofrep.POST("/evaluate/flags/:key", ofrepHandler.EvaluateSingle)
		ofrep.POST("/evaluate/flags", ofrepHandler.EvaluateBulk)
	}

	// Admin routes (require auth via JWT or admin API key) + rate limit
	admin := base.Group("/admin")
	admin.Use(middleware.RequireActiveWorkspace(workspaceSvc))
	admin.Use(middleware.AdminAuth(cfg.Auth, memberSvc, jwtValidator, apiKeySvc))
	admin.Use(rateLimiter.Limit("fe:rl:admin:", cfg.RateLimit.AdminPerSecond, func(c *gin.Context) string {
		return middleware.GetUserEmail(c)
	}))

	// Members
	admin.GET("/members/me", memberHandler.GetMe)

	membersRead := admin.Group("/members")
	membersRead.Use(middleware.RequirePermission(member.PermMembersRead))
	membersRead.GET("", memberHandler.List)

	membersManage := admin.Group("/members")
	membersManage.Use(middleware.RequirePermission(member.PermMembersManage))
	membersManage.POST("", memberHandler.Create)
	membersManage.PUT("/:id/role", memberHandler.UpdateRole)
	membersManage.DELETE("/:id", memberHandler.Delete)

	ownerOnly := admin.Group("/members")
	ownerOnly.Use(middleware.RequirePermission(member.PermOwnershipTransfer))
	ownerOnly.POST("/:id/transfer-ownership", memberHandler.TransferOwnership)

	// API Keys (admin-level)
	apiKeysGroup := admin.Group("/api-keys")
	apiKeysGroup.Use(middleware.RequirePermission(member.PermMembersManage))
	apiKeysGroup.POST("", apiKeyHandler.Create)
	apiKeysGroup.GET("", apiKeyHandler.List)
	apiKeysGroup.PUT("/:id/rotate", apiKeyHandler.Rotate)
	apiKeysGroup.DELETE("/:id", apiKeyHandler.Revoke)

	// Environments (static list for frontend dropdowns)
	admin.GET("/environments", featureHandler.ListEnvironments)

	// Tags
	tagsRead := admin.Group("/tags")
	tagsRead.Use(middleware.RequirePermission(member.PermFeaturesRead))
	tagsRead.GET("", tagHandler.List)

	authProfilesRead := admin.Group("/auth-profiles")
	authProfilesRead.Use(middleware.RequirePermission(member.PermFeaturesRead))
	authProfilesRead.GET("", authProfileHandler.List)
	authProfilesRead.GET("/:key", authProfileHandler.Get)

	externalAPIsRead := admin.Group("/external-apis")
	externalAPIsRead.Use(middleware.RequirePermission(member.PermFeaturesRead))
	externalAPIsRead.GET("", externalAPIHandler.List)
	externalAPIsRead.GET("/expression-profile", externalAPIHandler.ExpressionProfile)
	externalAPIsRead.GET("/:key", externalAPIHandler.Get)
	externalAPIsRead.POST("/expression/validate", externalAPIHandler.ValidateExpression)

	tagsWrite := admin.Group("/tags")
	tagsWrite.Use(middleware.RequirePermission(member.PermFeaturesWrite))
	tagsWrite.POST("", tagHandler.Create)
	tagsWrite.PUT("/:key", tagHandler.Update)
	tagsWrite.DELETE("/:key", tagHandler.Delete)

	// Tiers (read-only, hardcoded catalog)
	tiersRead := admin.Group("/tiers")
	tiersRead.Use(middleware.RequirePermission(member.PermFeaturesRead))
	tiersRead.GET("", handler.ListTiers)

	authProfilesWrite := admin.Group("/auth-profiles")
	authProfilesWrite.Use(middleware.RequirePermission(member.PermSettingsManage))
	authProfilesWrite.POST("", authProfileHandler.Create)
	authProfilesWrite.POST("/test", authProfileHandler.Test)
	authProfilesWrite.PUT("/:key", authProfileHandler.Update)
	authProfilesWrite.DELETE("/:key", authProfileHandler.Delete)

	externalAPIsWrite := admin.Group("/external-apis")
	externalAPIsWrite.Use(middleware.RequirePermission(member.PermSettingsManage))
	externalAPIsWrite.POST("", externalAPIHandler.Create)
	externalAPIsWrite.POST("/test", externalAPIHandler.Test)
	externalAPIsWrite.PUT("/:key", externalAPIHandler.Update)
	externalAPIsWrite.DELETE("/:key", externalAPIHandler.Delete)

	systemGroup := admin.Group("/system")
	systemGroup.Use(middleware.RequirePermission(member.PermSecurityManage))
	systemGroup.GET("/security-policy", securityPolicyHandler.Get)
	systemGroup.PUT("/security-policy", securityPolicyHandler.Update)

	// Packs
	packsRead := admin.Group("/packs")
	packsRead.Use(middleware.RequirePermission(member.PermPacksRead))
	packsRead.GET("", packHandler.List)
	packsRead.GET("/:key", packHandler.Get)
	packsRead.GET("/:key/activations", packHandler.ListActivations)
	packsRead.GET("/by-target", packHandler.ByTarget)

	packsWrite := admin.Group("/packs")
	packsWrite.Use(middleware.RequirePermission(member.PermPacksWrite))
	packsWrite.POST("", packHandler.Create)
	packsWrite.PUT("/:key", packHandler.Update)
	packsWrite.DELETE("/:key", packHandler.Delete)
	packsWrite.PATCH("/:key/toggle", packHandler.Toggle)
	packsWrite.POST("/:key/activate", packHandler.Activate)
	packsWrite.DELETE("/:key/activate", packHandler.Deactivate)

	// Features
	featuresRead := admin.Group("/features")
	featuresRead.Use(middleware.RequirePermission(member.PermFeaturesRead))
	featuresRead.GET("", featureHandler.List)
	featuresRead.GET("/:key", featureHandler.Get)
	featuresRead.GET("/:key/rules", ruleHandler.List)
	featuresRead.GET("/:key/expression-schema", ruleHandler.FeatureExpressionSchema)

	featuresWrite := admin.Group("/features")
	featuresWrite.Use(middleware.RequirePermission(member.PermFeaturesWrite))
	featuresWrite.POST("", featureHandler.Create)
	featuresWrite.PUT("/:key", featureHandler.Update)
	featuresWrite.DELETE("/:key", featureHandler.Delete)
	featuresWrite.PATCH("/:key/toggle", featureHandler.Toggle)
	featuresWrite.POST("/:key/rules", ruleHandler.Create)
	featuresWrite.PUT("/:key/rules/:ruleId", ruleHandler.Update)
	featuresWrite.DELETE("/:key/rules/:ruleId", ruleHandler.Delete)
	featuresWrite.PUT("/:key/rules/reorder", ruleHandler.Reorder)
	featuresWrite.POST("/:key/expression/test", ruleHandler.FeatureTestExpression)
	featuresWrite.POST("/:key/schedules", scheduleHandler.Create)

	featuresObservability := admin.Group("/features")
	featuresObservability.Use(middleware.RequirePermission(member.PermAuditRead))
	featuresObservability.GET("/:key/observability/overview", featureObservabilityHandler.Overview)
	featuresObservability.GET("/:key/observability/rules", featureObservabilityHandler.Rules)
	featuresObservability.GET("/:key/observability/rules/:ruleId", featureObservabilityHandler.Rule)
	featuresObservability.GET("/:key/observability/traces", featureObservabilityHandler.Traces)

	featuresRead.GET("/:key/schedules", scheduleHandler.List)

	// Schedule cancellation (by schedule ID, not feature key)
	schedulesWrite := admin.Group("/schedules")
	schedulesWrite.Use(middleware.RequirePermission(member.PermFeaturesWrite))
	schedulesWrite.DELETE("/:id", scheduleHandler.Cancel)

	// Expression tools
	exprGroup := admin.Group("/expression")
	exprGroup.Use(middleware.RequirePermission(member.PermFeaturesRead))
	exprGroup.POST("/validate", ruleHandler.ValidateExpression)
	exprGroup.POST("/test", ruleHandler.TestExpression)
	exprGroup.GET("/schema", ruleHandler.ExpressionSchema)

	// Segments
	segmentsRead := admin.Group("/segments")
	segmentsRead.Use(middleware.RequirePermission(member.PermSegmentsRead))
	segmentsRead.GET("", segmentHandler.List)
	segmentsRead.GET("/:key", segmentHandler.Get)
	segmentsRead.GET("/:key/schema", segmentHandler.GetSchema)
	segmentsRead.GET("/:key/records", segmentHandler.ListRecords)

	segmentsWrite := admin.Group("/segments")
	segmentsWrite.Use(middleware.RequirePermission(member.PermSegmentsWrite))
	segmentsWrite.POST("", segmentHandler.Create)
	segmentsWrite.PUT("/:key", segmentHandler.Update)
	segmentsWrite.DELETE("/:key", segmentHandler.Delete)
	segmentsWrite.POST("/:key/data/import", segmentHandler.ImportData)

	// Dashboard
	dashboardGroup := admin.Group("/dashboard")
	dashboardGroup.Use(middleware.RequirePermission(member.PermFeaturesRead))
	dashboardGroup.GET("/stats", dashboardHandler.Stats)
	dashboardGroup.GET("/activity", dashboardHandler.Activity)
	dashboardGroup.GET("/error-summary", dashboardHandler.ErrorSummary)
	dashboardGroup.GET("/operations", dashboardHandler.Operations)

	// Experiments
	experimentsRead := admin.Group("/experiments")
	experimentsRead.Use(middleware.RequirePermission(member.PermExperimentsRead))
	experimentsRead.GET("", experimentHandler.List)
	experimentsRead.GET("/:id", experimentHandler.Get)
	experimentsRead.GET("/:id/results", experimentHandler.GetResults)

	experimentsWrite := admin.Group("/experiments")
	experimentsWrite.Use(middleware.RequirePermission(member.PermExperimentsWrite))
	experimentsWrite.POST("", experimentHandler.Create)
	experimentsWrite.PUT("/:id", experimentHandler.Update)
	experimentsWrite.POST("/:id/start", experimentHandler.Start)
	experimentsWrite.POST("/:id/pause", experimentHandler.Pause)
	experimentsWrite.POST("/:id/complete", experimentHandler.Complete)
	experimentsWrite.POST("/:id/declare-winner", experimentHandler.DeclareWinner)

	// Dashboard Metrics
	metricsGroup := admin.Group("/dashboard/metrics")
	metricsGroup.Use(middleware.RequirePermission(member.PermAuditRead))
	metricsGroup.GET("/overview", metricsHandler.Overview)
	metricsGroup.GET("/features", metricsHandler.Features)
	metricsGroup.GET("/reasons", metricsHandler.Reasons)
	metricsGroup.GET("/tenants", metricsHandler.Tenants)
	metricsGroup.GET("/environments", metricsHandler.Environments)
	metricsGroup.GET("/cache", metricsHandler.Cache)
	metricsGroup.GET("/external", metricsHandler.External)

	// Audit
	auditGroup := admin.Group("/audit")
	auditGroup.Use(middleware.RequirePermission(member.PermAuditRead))
	auditGroup.GET("/errors", auditHandler.ListErrors)

	// Changelog (read-only, audit permission)
	changelogGroup := admin.Group("/changelog")
	changelogGroup.Use(middleware.RequirePermission(member.PermAuditRead))
	changelogGroup.GET("", changelogHandler.List)
	changelogGroup.GET("/:entityType/:entityKey", changelogHandler.ListByEntity)

	// Workspaces
	workspaceGroup := base.Group("/admin/workspaces")
	workspaceGroup.Use(middleware.WorkspaceReadAuth(cfg.Auth, jwtValidator))
	workspaceGroup.GET("", workspaceHandler.List)
	workspaceGroup.GET("/:key", workspaceHandler.Get)
	workspaceGroup.POST("", workspaceHandler.Create)
	workspaceGroup.PUT("/:key", workspaceHandler.Update)
	workspaceGroup.POST("/:key/archive", workspaceHandler.Archive)
	workspaceGroup.POST("/:key/restore", workspaceHandler.Restore)
	workspaceGroup.DELETE("/:key", workspaceHandler.Delete)

	srv := &Server{
		cfg:              cfg,
		observability:    observabilitySvc,
		metricsCollector: metricsCollector,
		scheduleWorker:   scheduleWorker,
		securityPolicy:   securityPolicySvc,
		httpServer: &http.Server{
			Addr:              net.JoinHostPort(cfg.Server.Host, strconv.Itoa(cfg.Server.Port)),
			Handler:           router,
			ReadHeaderTimeout: 5 * time.Second,
		},
	}

	return srv, nil
}

// Run binds before starting workers so a failed deployment cannot claim jobs.
func (s *Server) Run(ctx context.Context) error {
	var lc net.ListenConfig
	listener, err := lc.Listen(ctx, "tcp", s.httpServer.Addr)
	if err != nil {
		return fmt.Errorf("listening for HTTP: %w", err)
	}
	return s.serve(ctx, listener)
}

func (s *Server) serve(ctx context.Context, listener net.Listener) error {
	// Reserve pool capacity for foreground requests. The signal cancels the
	// accept loop, never the base context of an already accepted request.
	tasks := background.NewGroup(min(8, int(s.cfg.Postgres.MaxConns)/2))
	s.httpServer.BaseContext = func(net.Listener) context.Context {
		return background.WithGroup(context.Background(), tasks)
	}
	s.metricsCollector.Start()
	if s.securityPolicy != nil {
		s.securityPolicy.Start(5 * time.Second)
	}
	if s.scheduleWorker != nil {
		s.scheduleWorker.Start()
	}
	slog.Info("HTTP server listening", "address", listener.Addr())
	served := make(chan error, 1)
	go func() { served <- s.httpServer.Serve(listener) }()
	var serveErr error
	select {
	case <-ctx.Done():
	case serveErr = <-served:
	}

	slog.Info("draining HTTP requests and background work")
	shutdownCtx, cancel := context.WithTimeout(context.Background(), s.cfg.Server.ShutdownTimeout)
	defer cancel()
	var workers sync.WaitGroup
	if s.scheduleWorker != nil {
		workers.Go(s.scheduleWorker.Stop)
	}
	if s.securityPolicy != nil {
		workers.Go(s.securityPolicy.Stop)
	}
	// The process enforces the overall shutdown deadline. Keep the clients
	// open until the last handler, its writes and its metrics have finished.
	httpErr := s.httpServer.Shutdown(context.Background())
	if serveErr == nil {
		serveErr = <-served
	}
	if errors.Is(serveErr, http.ErrServerClosed) {
		serveErr = nil
	}
	workers.Go(s.metricsCollector.Stop)
	workers.Go(tasks.Wait)
	traceErr := s.observability.Stop(shutdownCtx)
	workers.Wait()
	return errors.Join(serveErr, httpErr, traceErr)
}
