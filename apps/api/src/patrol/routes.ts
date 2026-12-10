import {
  AuthSecurityErrorSchema,
  GenericApiErrorSchema,
  ListPatrolRunsQuerySchema,
  PatrolRunListResponseSchema,
  PatrolRunResponseSchema,
  RetryPatrolAccountRequestSchema,
  RetryPatrolAccountResponseSchema,
  StartPatrolRunRequestSchema,
  UuidSchema,
} from "@work-image/shared";
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import type { AuthGuards } from "../auth/guards.js";
import { AppContractError } from "../errors.js";
import type { PatrolService } from "./service.js";

export interface PatrolRoutesOptions {
  patrolService: PatrolService | null;
  authGuards: AuthGuards;
}

export function registerPatrolRoutes(
  app: FastifyInstance,
  options: PatrolRoutesOptions,
): void {
  const { requireAuthenticatedSession, requireMutatingAuth } = options.authGuards;

  void app.register(async (instance) => {
    const typed = instance.withTypeProvider<ZodTypeProvider>();

    typed.post(
      "/api/patrol/runs",
      {
        schema: {
          tags: ["patrol"],
          summary:
            "Start a company account patrol run (records pending_profile immediately and enqueues bound accounts)",
          body: StartPatrolRunRequestSchema,
          response: {
            202: PatrolRunResponseSchema,
            400: GenericApiErrorSchema,
            401: GenericApiErrorSchema,
            403: AuthSecurityErrorSchema,
            404: GenericApiErrorSchema,
          },
        },
      },
      async (request, reply) => {
        const session = await requireMutatingAuth(request);
        if (!options.patrolService) {
          throw new AppContractError(503, "INTERNAL_ERROR", "Database is not configured");
        }
        const { run, enqueuedAccountCount } = await options.patrolService.startRun(
          session.userId,
          request.body,
        );
        return reply.code(202).send({
          requestId: request.id,
          run,
          enqueuedAccountCount,
        });
      },
    );

    typed.get(
      "/api/patrol/runs",
      {
        schema: {
          tags: ["patrol"],
          summary: "List patrol runs with strict valid/partial/failed/pending_profile coverage metrics",
          querystring: ListPatrolRunsQuerySchema,
          response: {
            200: PatrolRunListResponseSchema,
            401: GenericApiErrorSchema,
            403: AuthSecurityErrorSchema,
          },
        },
      },
      async (request, reply) => {
        const session = await requireAuthenticatedSession(request);
        if (!options.patrolService) {
          throw new AppContractError(503, "INTERNAL_ERROR", "Database is not configured");
        }
        const { items, total } = await options.patrolService.listRuns(
          session.userId,
          request.query,
        );
        const totalPages = total === 0 ? 0 : Math.ceil(total / request.query.pageSize);
        return reply.code(200).send({
          items,
          pagination: {
            page: request.query.page,
            pageSize: request.query.pageSize,
            total,
            totalPages,
          },
          requestId: request.id,
        });
      },
    );

    typed.get(
      "/api/patrol/runs/:runId",
      {
        schema: {
          tags: ["patrol"],
          summary: "Get patrol run coverage details and per-account results",
          params: z.object({ runId: UuidSchema }),
          response: {
            200: PatrolRunResponseSchema,
            401: GenericApiErrorSchema,
            403: AuthSecurityErrorSchema,
            404: GenericApiErrorSchema,
          },
        },
      },
      async (request, reply) => {
        const session = await requireAuthenticatedSession(request);
        if (!options.patrolService) {
          throw new AppContractError(503, "INTERNAL_ERROR", "Database is not configured");
        }
        const run = await options.patrolService.getRunDetail(session.userId, request.params.runId);
        return reply.code(200).send({
          requestId: request.id,
          run,
        });
      },
    );

    typed.post(
      "/api/patrol/runs/:runId/retry-account",
      {
        schema: {
          tags: ["patrol"],
          summary: "Retry patrol for a single failed/partial account with incremented attemptNo",
          params: z.object({ runId: UuidSchema }),
          body: RetryPatrolAccountRequestSchema,
          response: {
            202: RetryPatrolAccountResponseSchema,
            401: GenericApiErrorSchema,
            403: AuthSecurityErrorSchema,
            404: GenericApiErrorSchema,
            409: GenericApiErrorSchema,
          },
        },
      },
      async (request, reply) => {
        const session = await requireMutatingAuth(request);
        if (!options.patrolService) {
          throw new AppContractError(503, "INTERNAL_ERROR", "Database is not configured");
        }
        const result = await options.patrolService.retryAccount(
          session.userId,
          request.params.runId,
          request.body.accountId,
        );
        return reply.code(202).send({
          requestId: request.id,
          ...result,
        });
      },
    );
  });
}
