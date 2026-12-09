import {
  AuthSecurityErrorSchema,
  BackupHealthStatusResponseSchema,
  GenericApiErrorSchema,
  TriggerBackupRequestSchema,
  TriggerBackupResponseSchema,
  TriggerStorageGcRequestSchema,
  TriggerStorageGcResponseSchema,
} from "@work-image/shared";
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import type { AuthGuards } from "../auth/guards.js";
import type { OpsService } from "./service.js";

export interface OpsRoutesDeps {
  opsService: OpsService;
  authGuards: AuthGuards;
}

export function registerOpsRoutes(app: FastifyInstance, deps: OpsRoutesDeps): void {
  const { requireAuthenticatedSession, requireMutatingAuth } = deps.authGuards;

  void app.register(async (instance) => {
    const typedApp = instance.withTypeProvider<ZodTypeProvider>();

    typedApp.get(
      "/api/ops/backups/status",
      {
        schema: {
          tags: ["ops"],
          summary:
            "Get daily PostgreSQL backup health status and homepage red alert banner state (Tech Spec §4.2)",
          response: {
            200: BackupHealthStatusResponseSchema,
            401: GenericApiErrorSchema,
            403: AuthSecurityErrorSchema,
          },
        },
      },
      async (request) => {
        await requireAuthenticatedSession(request);
        return deps.opsService.getBackupStatus();
      },
    );

    typedApp.post(
      "/api/ops/backups/run",
      {
        schema: {
          tags: ["ops"],
          summary: "Trigger a manual PostgreSQL/S3 backup run (Tech Spec §4.2)",
          body: TriggerBackupRequestSchema,
          response: {
            200: TriggerBackupResponseSchema,
            401: GenericApiErrorSchema,
            403: AuthSecurityErrorSchema,
          },
        },
      },
      async (request) => {
        await requireMutatingAuth(request);
        return deps.opsService.triggerBackup(request.body.target);
      },
    );

    typedApp.post(
      "/api/ops/storage-gc/run",
      {
        schema: {
          tags: ["ops"],
          summary:
            "Run object storage & media_assets GC (dryRun or execute) while protecting release_assets (Tech Spec §4.3)",
          body: TriggerStorageGcRequestSchema,
          response: {
            200: TriggerStorageGcResponseSchema,
            401: GenericApiErrorSchema,
            403: AuthSecurityErrorSchema,
          },
        },
      },
      async (request) => {
        await requireMutatingAuth(request);
        const report = await deps.opsService.runStorageGc(request.body.dryRun);
        return { report };
      },
    );
  });
}
