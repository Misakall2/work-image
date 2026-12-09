import {
  AuthSecurityErrorSchema,
  GenericApiErrorSchema,
  GetPatrolCandidatesQuerySchema,
  PatrolCandidatesDashboardResponseSchema,
  SelectTasksFromCandidateRequestSchema,
  SelectTasksFromCandidateResponseSchema,
  UuidSchema,
} from "@work-image/shared";
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import type { AuthGuards } from "../auth/guards.js";
import { AppContractError } from "../errors.js";
import type { PatrolCandidatesService } from "./candidates-service.js";

export interface PatrolCandidatesRoutesOptions {
  patrolCandidatesService: PatrolCandidatesService | null;
  authGuards: AuthGuards;
}

export function registerPatrolCandidatesRoutes(
  app: FastifyInstance,
  options: PatrolCandidatesRoutesOptions,
): void {
  const { requireAuthenticatedSession, requireMutatingAuth } = options.authGuards;

  void app.register(async (instance) => {
    const typed = instance.withTypeProvider<ZodTypeProvider>();

    typed.get(
      "/api/patrol/candidates",
      {
        schema: {
          tags: ["patrol"],
          summary:
            "Get homepage patrol overview and 3-bucket candidate recommendations (above_normal, old_post_reflow, worth_watching)",
          querystring: GetPatrolCandidatesQuerySchema,
          response: {
            200: PatrolCandidatesDashboardResponseSchema,
            401: GenericApiErrorSchema,
            403: AuthSecurityErrorSchema,
          },
        },
      },
      async (request, reply) => {
        const session = await requireAuthenticatedSession(request);
        if (!options.patrolCandidatesService) {
          throw new AppContractError(503, "INTERNAL_ERROR", "Database is not configured");
        }
        const dashboard = await options.patrolCandidatesService.getCandidatesDashboard(
          session.userId,
          request.query,
        );
        return reply.code(200).send({
          requestId: request.id,
          ...dashboard,
        });
      },
    );

    typed.post(
      "/api/patrol/candidates/:postId/select-tasks",
      {
        schema: {
          tags: ["patrol"],
          summary:
            "Create isolated per-account tasks from a candidate post with checked owner comments and shared topicGroupId",
          params: z.object({ postId: UuidSchema }),
          body: SelectTasksFromCandidateRequestSchema,
          response: {
            201: SelectTasksFromCandidateResponseSchema,
            400: GenericApiErrorSchema,
            401: GenericApiErrorSchema,
            403: AuthSecurityErrorSchema,
            404: GenericApiErrorSchema,
          },
        },
      },
      async (request, reply) => {
        const session = await requireMutatingAuth(request);
        if (!options.patrolCandidatesService) {
          throw new AppContractError(503, "INTERNAL_ERROR", "Database is not configured");
        }
        const result = await options.patrolCandidatesService.selectTasksFromCandidate(
          session.userId,
          session.deviceId,
          request.params.postId,
          request.body,
        );
        return reply.code(201).send({
          requestId: request.id,
          ...result,
        });
      },
    );
  });
}
