import {
  AuthSecurityErrorSchema,
  CheckRunListResponseSchema,
  CheckRunResponseSchema,
  CreateRiskWordRuleVersionRequestSchema,
  CreateRiskWordRuleVersionResponseSchema,
  GenericApiErrorSchema,
  RecordLingkeManualCheckRequestSchema,
  RiskWordRuleVersionsResponseSchema,
  RunBuiltinCheckRequestSchema,
  UpdateCheckOverridesRequestSchema,
  UuidSchema,
} from "@work-image/shared";
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import type { AuthGuards } from "../auth/guards.js";
import { AppContractError } from "../errors.js";
import type { CopyChecksService } from "./service.js";

export interface CopyChecksRoutesOptions {
  copyChecksService: CopyChecksService | null;
  authGuards: AuthGuards;
}

export function registerCopyChecksRoutes(
  app: FastifyInstance,
  options: CopyChecksRoutesOptions,
): void {
  const { requireAuthenticatedSession, requireMutatingAuth } = options.authGuards;

  void app.register(async (instance) => {
    const typed = instance.withTypeProvider<ZodTypeProvider>();

    typed.get(
      "/api/risk-word-rules",
      {
        schema: {
          tags: ["checks"],
          summary: "Get active and historical personal risk-word rule versions",
          response: {
            200: RiskWordRuleVersionsResponseSchema,
            401: GenericApiErrorSchema,
            403: AuthSecurityErrorSchema,
          },
        },
      },
      async (request, reply) => {
        const session = await requireAuthenticatedSession(request);
        if (!options.copyChecksService) {
          throw new AppContractError(503, "INTERNAL_ERROR", "Database is not configured");
        }

        const result = await options.copyChecksService.listRiskWordRuleVersions(session.userId);
        return reply.code(200).send({
          requestId: request.id,
          ...result,
        });
      },
    );

    typed.post(
      "/api/risk-word-rules/versions",
      {
        schema: {
          tags: ["checks"],
          summary: "Publish a new active immutable personal risk-word rule version",
          body: CreateRiskWordRuleVersionRequestSchema,
          response: {
            201: CreateRiskWordRuleVersionResponseSchema,
            400: GenericApiErrorSchema,
            401: GenericApiErrorSchema,
            403: AuthSecurityErrorSchema,
          },
        },
      },
      async (request, reply) => {
        const session = await requireMutatingAuth(request);
        if (!options.copyChecksService) {
          throw new AppContractError(503, "INTERNAL_ERROR", "Database is not configured");
        }

        const version = await options.copyChecksService.createRiskWordRuleVersion(
          session.userId,
          request.body,
        );
        return reply.code(201).send({
          requestId: request.id,
          version,
        });
      },
    );

    typed.get(
      "/api/tasks/:taskId/checks",
      {
        schema: {
          tags: ["checks"],
          summary:
            "List check runs for a task with automatic isStale detection against current draft content_hash",
          params: z.object({ taskId: UuidSchema }),
          response: {
            200: CheckRunListResponseSchema,
            401: GenericApiErrorSchema,
            403: AuthSecurityErrorSchema,
            404: GenericApiErrorSchema,
          },
        },
      },
      async (request, reply) => {
        const session = await requireAuthenticatedSession(request);
        if (!options.copyChecksService) {
          throw new AppContractError(503, "INTERNAL_ERROR", "Database is not configured");
        }

        const result = await options.copyChecksService.listTaskCheckRuns(
          session.userId,
          request.params.taskId,
        );
        return reply.code(200).send({
          requestId: request.id,
          ...result,
        });
      },
    );

    typed.post(
      "/api/tasks/:taskId/checks/builtin",
      {
        schema: {
          tags: ["checks"],
          summary:
            "Run builtin copy check (visible char count, placeholders, must-keep items, personal risk words, 5% union dedup) bound to draft content_hash",
          params: z.object({ taskId: UuidSchema }),
          body: RunBuiltinCheckRequestSchema,
          response: {
            201: CheckRunResponseSchema,
            400: GenericApiErrorSchema,
            401: GenericApiErrorSchema,
            403: AuthSecurityErrorSchema,
            404: GenericApiErrorSchema,
          },
        },
      },
      async (request, reply) => {
        const session = await requireMutatingAuth(request);
        if (!options.copyChecksService) {
          throw new AppContractError(503, "INTERNAL_ERROR", "Database is not configured");
        }

        const checkRun = await options.copyChecksService.runBuiltinCheck(
          session.userId,
          request.params.taskId,
          request.body,
        );
        return reply.code(201).send({
          requestId: request.id,
          checkRun,
        });
      },
    );

    typed.post(
      "/api/tasks/:taskId/checks/lingke-manual",
      {
        schema: {
          tags: ["checks"],
          summary:
            "Record manual Lingke review result bound to current draft content_hash (ADR-0001 fallback)",
          params: z.object({ taskId: UuidSchema }),
          body: RecordLingkeManualCheckRequestSchema,
          response: {
            201: CheckRunResponseSchema,
            400: GenericApiErrorSchema,
            401: GenericApiErrorSchema,
            403: AuthSecurityErrorSchema,
            404: GenericApiErrorSchema,
          },
        },
      },
      async (request, reply) => {
        const session = await requireMutatingAuth(request);
        if (!options.copyChecksService) {
          throw new AppContractError(503, "INTERNAL_ERROR", "Database is not configured");
        }

        const checkRun = await options.copyChecksService.recordLingkeManualCheck(
          session.userId,
          request.params.taskId,
          request.body,
        );
        return reply.code(201).send({
          requestId: request.id,
          checkRun,
        });
      },
    );

    typed.patch(
      "/api/tasks/:taskId/checks/:checkRunId/overrides",
      {
        schema: {
          tags: ["checks"],
          summary: "Record reviewer confirmation overrides for warn-level findings (disallowed on blocked runs)",
          params: z.object({ taskId: UuidSchema, checkRunId: UuidSchema }),
          body: UpdateCheckOverridesRequestSchema,
          response: {
            200: CheckRunResponseSchema,
            400: GenericApiErrorSchema,
            401: GenericApiErrorSchema,
            403: AuthSecurityErrorSchema,
            404: GenericApiErrorSchema,
          },
        },
      },
      async (request, reply) => {
        const session = await requireMutatingAuth(request);
        if (!options.copyChecksService) {
          throw new AppContractError(503, "INTERNAL_ERROR", "Database is not configured");
        }

        const checkRun = await options.copyChecksService.updateReviewerOverrides(
          session.userId,
          request.params.taskId,
          request.params.checkRunId,
          request.body,
        );
        return reply.code(200).send({
          requestId: request.id,
          checkRun,
        });
      },
    );
  });
}
