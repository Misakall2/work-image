import { randomUUID } from "node:crypto";
import { type AppDatabase, checkDatabaseHealth, type QueryablePool } from "@work-image/db";
import {
  BEIJING_TIMEZONE,
  type DependencyCheck,
  HealthResponseSchema,
  REDACT_PATHS,
  sanitizeErrorMessage,
  todayBeijingDate,
} from "@work-image/shared";
import Fastify, { type FastifyInstance } from "fastify";
import {
  type ZodTypeProvider,
  serializerCompiler,
  validatorCompiler,
} from "fastify-type-provider-zod";
import type { ProfileExactMatchAdapter } from "./accounts/profile-match-adapter.js";
import { registerAccountsRoutes } from "./accounts/routes.js";
import { AccountsService } from "./accounts/service.js";
import { parseAllowedOrigins, resolveCsrfHmacKey } from "./auth/csrf.js";
import { createAuthGuards } from "./auth/guards.js";
import { registerAuthModule } from "./auth/plugin.js";
import { LoginRateLimiter } from "./auth/rate-limit.js";
import { type AuthConfig, AuthService } from "./auth/service.js";
import { BindCodeRateLimiter } from "./devices/bind-rate-limit.js";
import { registerDevicesRoutes } from "./devices/routes.js";
import { DevicesService } from "./devices/service.js";
import { registerCopyChecksRoutes } from "./checks/routes.js";
import { CopyChecksService } from "./checks/service.js";
import { ClaimGuardService } from "./claims/claim-guard.js";
import { registerClaimsRoutes } from "./claims/routes.js";
import { registerDoubaoRoutes } from "./doubao/routes.js";
import { DoubaoHandoffService } from "./doubao/service.js";
import { registerErrorHandler } from "./errors.js";
import type { ApiMediaStore } from "./images/media-store.js";
import { registerImageSlotsRoutes } from "./images/routes.js";
import {
  type EnqueueComposeJobFn,
  type EnqueueImageJobFn,
  ImageSlotsService,
} from "./images/service.js";
import { registerMcpRoutes } from "./mcp/routes.js";
import { type McpServiceOptions, McpService } from "./mcp/service.js";
import { registerOpsRoutes } from "./ops/routes.js";
import { OpsService, type OpsServiceOptions } from "./ops/service.js";
import { HealthLiveResponseSchema, registerOpenApi } from "./openapi.js";
import { registerPatrolCandidatesRoutes } from "./patrol/candidates-routes.js";
import { PatrolCandidatesService } from "./patrol/candidates-service.js";
import { registerPatrolMetricsRoutes } from "./patrol/metrics-routes.js";
import { PatrolMetricsService } from "./patrol/metrics-service.js";
import { registerPatrolRoutes } from "./patrol/routes.js";
import { type EnqueuePatrolAccountJobFn, PatrolService } from "./patrol/service.js";
import { registerPublishMatchesRoutes } from "./publish/matches-routes.js";
import { PublishMatchesService } from "./publish/matches-service.js";
import { registerPublishRoutes } from "./publish/routes.js";
import { PublishRecordsService } from "./publish/service.js";
import { registerQuotesRoutes } from "./quotes/routes.js";
import { QuotesService } from "./quotes/service.js";
import { registerReferencePostsRoutes } from "./reference-posts/routes.js";
import { ReferencePostsService } from "./reference-posts/service.js";
import { registerReviewsRoutes } from "./reviews/routes.js";
import { ReviewsService } from "./reviews/service.js";
import { registerSchedulesRoutes } from "./schedules/routes.js";
import { DailySchedulesService } from "./schedules/service.js";
import { registerSkillsRoutes } from "./skills/routes.js";
import { SkillsService } from "./skills/service.js";
import { registerTasksRoutes } from "./tasks/routes.js";
import { TasksService } from "./tasks/service.js";
import { registerTopicGroupsRoutes } from "./tasks/topic-groups-routes.js";
import { TopicGroupsService } from "./tasks/topic-groups-service.js";
import { registerTemplatesRoutes } from "./templates/routes.js";
import { TemplatesService } from "./templates/service.js";

const SAFE_REQUEST_ID_RE = /^[A-Za-z0-9._-]{1,64}$/;

export interface HealthDependencies {
  checkDatabase: () => Promise<DependencyCheck>;
  checkStorage: () => Promise<DependencyCheck>;
  checkQueue: () => Promise<DependencyCheck>;
}

export interface BuildAppOptions {
  logLevel?: string;
  healthDeps: HealthDependencies;
  db?: AppDatabase | null;
  authConfig?: Partial<AuthConfig>;
  loginRateLimiter?: LoginRateLimiter;
  bindCodeRateLimiter?: BindCodeRateLimiter;
  enqueueImageJob?: EnqueueImageJobFn;
  enqueueComposeJob?: EnqueueComposeJobFn;
  enqueuePatrolAccountJob?: EnqueuePatrolAccountJobFn;
  mediaStore?: ApiMediaStore;
  profileExactMatchAdapter?: ProfileExactMatchAdapter;
  mcpOptions?: McpServiceOptions;
  opsOptions?: OpsServiceOptions;
  now?: () => Date;
}

export function createQueueHealthChecker(pool: QueryablePool | null): () => Promise<DependencyCheck> {
  if (!pool) {
    return async () => ({
      status: "unconfigured",
      latencyMs: 0,
      detail: "DATABASE_URL is not configured for pg-boss queue",
    });
  }

  return async () => {
    const startedAt = Date.now();
    try {
      const result = await pool.query(
        "SELECT EXISTS (SELECT 1 FROM information_schema.schemata WHERE schema_name = 'pgboss') AS ready",
      );
      const firstRow = result.rows[0] as { ready?: boolean } | undefined;
      if (firstRow?.ready) {
        return {
          status: "ok",
          latencyMs: Date.now() - startedAt,
          detail: "pg-boss schema initialized",
        };
      }
      return {
        status: "degraded",
        latencyMs: Date.now() - startedAt,
        detail: "pg-boss schema not initialized yet (start apps/worker)",
      };
    } catch (error) {
      return {
        status: "down",
        latencyMs: Date.now() - startedAt,
        detail: sanitizeErrorMessage(error),
      };
    }
  };
}

export function createDatabaseHealthChecker(
  pool: QueryablePool | null,
): () => Promise<DependencyCheck> {
  if (!pool) {
    return async () => ({
      status: "unconfigured",
      latencyMs: 0,
      detail: "DATABASE_URL is not configured",
    });
  }
  return () => checkDatabaseHealth(pool);
}

export function buildApp(options: BuildAppOptions): FastifyInstance {
  const app = Fastify({
    logger:
      options.logLevel === "silent"
        ? false
        : {
            level: options.logLevel ?? "info",
            redact: {
              paths: [...REDACT_PATHS],
              censor: "[REDACTED]",
            },
          },
    genReqId(req) {
      const incoming = req.headers["x-request-id"];
      if (typeof incoming === "string" && SAFE_REQUEST_ID_RE.test(incoming)) {
        return incoming;
      }
      return randomUUID();
    },
  });

  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);

  registerOpenApi(app);
  registerErrorHandler(app);

  const authConfig: AuthConfig = {
    cookieName: options.authConfig?.cookieName ?? "wi_session",
    cookieSecure: options.authConfig?.cookieSecure ?? false,
    absoluteTtlDays: options.authConfig?.absoluteTtlDays ?? 30,
    idleTtlDays: options.authConfig?.idleTtlDays ?? 7,
    csrfHmacKey:
      options.authConfig?.csrfHmacKey ??
      resolveCsrfHmacKey("CHANGE_ME_BASE64_32_BYTE_CSRF_HMAC_KEY"),
    allowedOrigins:
      options.authConfig?.allowedOrigins ?? parseAllowedOrigins("http://localhost:3000"),
  };

  const authService = options.db ? new AuthService(options.db, authConfig, options.now) : null;
  const authGuards = createAuthGuards({ authService, authConfig });
  const devicesService = options.db ? new DevicesService(options.db, authConfig, options.now) : null;
  const accountsService = options.db
    ? new AccountsService(options.db, {
        profileExactMatchAdapter: options.profileExactMatchAdapter,
      })
    : null;
  const referencePostsService = options.db ? new ReferencePostsService(options.db) : null;
  const tasksService = options.db ? new TasksService(options.db) : null;
  const topicGroupsService = options.db ? new TopicGroupsService(options.db, options.now) : null;
  const templatesService = options.db ? new TemplatesService(options.db) : null;
  const doubaoService = options.db ? new DoubaoHandoffService(options.db) : null;
  const copyChecksService = options.db ? new CopyChecksService(options.db) : null;
  const quotesService = options.db ? new QuotesService(options.db) : null;
  const imageSlotsService = options.db
    ? new ImageSlotsService(
        options.db,
        options.enqueueImageJob,
        options.enqueueComposeJob,
        options.mediaStore,
      )
    : null;
  const reviewsService = options.db ? new ReviewsService(options.db, options.now) : null;
  const claimGuardService = options.db
    ? new ClaimGuardService(options.db, options.mediaStore, options.now)
    : null;
  const publishRecordsService = options.db
    ? new PublishRecordsService(options.db, options.now)
    : null;
  const publishMatchesService = options.db
    ? new PublishMatchesService(options.db, options.now)
    : null;
  const dailySchedulesService = options.db
    ? new DailySchedulesService(options.db, options.now)
    : null;
  const skillsService = options.db ? new SkillsService(options.db, options.now) : null;
  const mcpService = options.db
    ? new McpService(options.db, { ...options.mcpOptions, now: options.now })
    : null;
  const opsService = new OpsService(options.db ?? null, {
    ...options.opsOptions,
    now: options.opsOptions?.now ?? options.now,
  });
  const patrolService = options.db
    ? new PatrolService(options.db, options.enqueuePatrolAccountJob, options.now)
    : null;
  const patrolMetricsService = options.db
    ? new PatrolMetricsService(options.db, options.now)
    : null;
  const patrolCandidatesService = options.db
    ? new PatrolCandidatesService(options.db, options.now)
    : null;
  const loginRateLimiter =
    options.loginRateLimiter ??
    new LoginRateLimiter({
      maxFailures: 5,
      windowMs: 15 * 60 * 1000,
    });
  const bindCodeRateLimiter =
    options.bindCodeRateLimiter ??
    new BindCodeRateLimiter({
      maxAttempts: 5,
      windowMs: 10 * 60 * 1000,
      now: options.now ? () => options.now!().getTime() : undefined,
    });

  registerAuthModule(app, {
    authService,
    authConfig,
    authGuards,
    loginRateLimiter,
  });

  registerDevicesRoutes(app, {
    devicesService,
    authService,
    authConfig,
    authGuards,
    loginRateLimiter,
    bindCodeRateLimiter,
  });

  registerAccountsRoutes(app, {
    accountsService,
    authGuards,
  });

  registerReferencePostsRoutes(app, {
    referencePostsService,
    authGuards,
  });

  registerTasksRoutes(app, {
    tasksService,
    authGuards,
  });

  registerTopicGroupsRoutes(app, {
    topicGroupsService,
    authGuards,
  });

  registerTemplatesRoutes(app, {
    templatesService,
    authGuards,
  });

  registerDoubaoRoutes(app, {
    doubaoService,
    authGuards,
  });

  registerCopyChecksRoutes(app, {
    copyChecksService,
    authGuards,
  });

  registerQuotesRoutes(app, {
    quotesService,
    authGuards,
  });

  registerImageSlotsRoutes(app, {
    imageSlotsService,
    authGuards,
  });

  registerReviewsRoutes(app, {
    reviewsService,
    authGuards,
  });

  registerClaimsRoutes(app, {
    claimGuardService,
    authGuards,
  });

  registerPublishRoutes(app, {
    publishRecordsService,
    authGuards,
  });

  registerPublishMatchesRoutes(app, {
    publishMatchesService,
    authGuards,
  });

  registerSchedulesRoutes(app, {
    dailySchedulesService,
    authGuards,
  });

  registerSkillsRoutes(app, {
    skillsService,
    authGuards,
  });

  registerMcpRoutes(app, {
    mcpService,
    authGuards,
  });

  registerOpsRoutes(app, {
    opsService,
    authGuards,
  });

  registerPatrolRoutes(app, {
    patrolService,
    authGuards,
  });

  registerPatrolMetricsRoutes(app, {
    patrolMetricsService,
    authGuards,
  });

  registerPatrolCandidatesRoutes(app, {
    patrolCandidatesService,
    authGuards,
  });

  app.addHook("onSend", async (request, reply, payload) => {
    reply.header("x-request-id", request.id);
    return payload;
  });

  // Register routes in a plugin scope after @fastify/swagger so onRoute captures them for OpenAPI.
  void app.register(async (instance) => {
    const typedApp = instance.withTypeProvider<ZodTypeProvider>();

    typedApp.get(
      "/health/live",
      {
        schema: {
          tags: ["system"],
          summary: "Liveness probe",
          response: {
            200: HealthLiveResponseSchema,
          },
        },
      },
      async (request) => {
        return {
          status: "ok" as const,
          service: "api" as const,
          requestId: request.id,
          timezone: BEIJING_TIMEZONE,
          todayBeijingDate: todayBeijingDate(),
        };
      },
    );

    typedApp.get(
      "/health",
      {
        schema: {
          tags: ["system"],
          summary: "Readiness and dependency health probe",
          response: {
            200: HealthResponseSchema,
            503: HealthResponseSchema,
          },
        },
      },
      async (request, reply) => {
        const [database, storage, queue] = await Promise.all([
          options.healthDeps.checkDatabase(),
          options.healthDeps.checkStorage(),
          options.healthDeps.checkQueue(),
        ]);

        const allHealthy =
          database.status === "ok" && storage.status === "ok" && queue.status === "ok";

        const body = HealthResponseSchema.parse({
          status: allHealthy ? "ok" : "degraded",
          service: "api",
          requestId: request.id,
          timestamp: new Date().toISOString(),
          timezone: BEIJING_TIMEZONE,
          todayBeijingDate: todayBeijingDate(),
          dependencies: {
            database,
            storage,
            queue,
          },
        });

        return reply.code(allHealthy ? 200 : 503).send(body);
      },
    );
  });

  return app;
}
