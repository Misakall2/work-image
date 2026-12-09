import {
  AuthSecurityErrorSchema,
  GenericApiErrorSchema,
  GetPostMetricsQuerySchema,
  IngestPostCommentsRequestSchema,
  IngestPostCommentsResponseSchema,
  MarkPostReadRequestSchema,
  MarkPostReadResponseSchema,
  PostMetricsDetailResponseSchema,
  UuidSchema,
} from "@work-image/shared";
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import type { AuthGuards } from "../auth/guards.js";
import { AppContractError } from "../errors.js";
import type { PatrolMetricsService } from "./metrics-service.js";

export interface PatrolMetricsRoutesOptions {
  patrolMetricsService: PatrolMetricsService | null;
  authGuards: AuthGuards;
}

export function registerPatrolMetricsRoutes(
  app: FastifyInstance,
  options: PatrolMetricsRoutesOptions,
): void {
  const { requireAuthenticatedSession, requireMutatingAuth } = options.authGuards;

  void app.register(async (instance) => {
    const typed = instance.withTypeProvider<ZodTypeProvider>();

    typed.get(
      "/api/reference-posts/:postId/metrics",
      {
        schema: {
          tags: ["patrol"],
          summary:
            "Get reference post metric snapshots, deduplicated comments, same-day-age baseline, and old-post delta evaluation",
          params: z.object({ postId: UuidSchema }),
          querystring: GetPostMetricsQuerySchema,
          response: {
            200: PostMetricsDetailResponseSchema,
            401: GenericApiErrorSchema,
            403: AuthSecurityErrorSchema,
            404: GenericApiErrorSchema,
          },
        },
      },
      async (request, reply) => {
        const session = await requireAuthenticatedSession(request);
        if (!options.patrolMetricsService) {
          throw new AppContractError(503, "INTERNAL_ERROR", "Database is not configured");
        }
        const detail = await options.patrolMetricsService.getPostMetrics(
          session.userId,
          request.params.postId,
          request.query,
        );
        return reply.code(200).send({
          requestId: request.id,
          ...detail,
        });
      },
    );

    typed.post(
      "/api/reference-posts/:postId/comments/ingest",
      {
        schema: {
          tags: ["patrol"],
          summary:
            "Idempotently ingest reference post comments with traceable inquiry detection and deduplication",
          params: z.object({ postId: UuidSchema }),
          body: IngestPostCommentsRequestSchema,
          response: {
            200: IngestPostCommentsResponseSchema,
            400: GenericApiErrorSchema,
            401: GenericApiErrorSchema,
            403: AuthSecurityErrorSchema,
            404: GenericApiErrorSchema,
          },
        },
      },
      async (request, reply) => {
        const session = await requireMutatingAuth(request);
        if (!options.patrolMetricsService) {
          throw new AppContractError(503, "INTERNAL_ERROR", "Database is not configured");
        }
        const result = await options.patrolMetricsService.ingestComments(
          session.userId,
          request.params.postId,
          request.body,
        );
        return reply.code(200).send({
          requestId: request.id,
          ...result,
        });
      },
    );

    typed.post(
      "/api/reference-posts/:postId/read-state",
      {
        schema: {
          tags: ["patrol"],
          summary:
            "Lock human-read baseline (detail_viewed or dismissed) to the exact snapshot ID rendered on screen",
          params: z.object({ postId: UuidSchema }),
          body: MarkPostReadRequestSchema,
          response: {
            200: MarkPostReadResponseSchema,
            400: GenericApiErrorSchema,
            401: GenericApiErrorSchema,
            403: AuthSecurityErrorSchema,
            404: GenericApiErrorSchema,
          },
        },
      },
      async (request, reply) => {
        const session = await requireMutatingAuth(request);
        if (!options.patrolMetricsService) {
          throw new AppContractError(503, "INTERNAL_ERROR", "Database is not configured");
        }
        const result = await options.patrolMetricsService.markPostRead(
          session.userId,
          request.params.postId,
          request.body,
        );
        return reply.code(200).send({
          requestId: request.id,
          ...result,
        });
      },
    );
  });
}
