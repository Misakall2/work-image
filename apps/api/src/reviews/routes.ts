import {
  ApproveReviewRequestSchema,
  AuthSecurityErrorSchema,
  GenericApiErrorSchema,
  RejectReviewRequestSchema,
  StartRevisionRequestSchema,
  SubmitReviewRequestSchema,
  TaskReleaseActionResponseSchema,
  TaskReleaseListResponseSchema,
  TaskReviewSummaryResponseSchema,
  UuidSchema,
} from "@work-image/shared";
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import type { AuthGuards } from "../auth/guards.js";
import { AppContractError } from "../errors.js";
import type { ReviewsService } from "./service.js";

export interface ReviewsRoutesOptions {
  reviewsService: ReviewsService | null;
  authGuards: AuthGuards;
}

export function registerReviewsRoutes(
  app: FastifyInstance,
  options: ReviewsRoutesOptions,
): void {
  const { requireAuthenticatedSession, requireMutatingAuth } = options.authGuards;

  void app.register(async (instance) => {
    const typed = instance.withTypeProvider<ZodTypeProvider>();

    typed.get(
      "/api/tasks/:taskId/review",
      {
        schema: {
          tags: ["reviews"],
          summary:
            "Get full task review summary including copy, check freshness, quote consistency, ordered selected images, blockers, warnings, and historical releases",
          params: z.object({ taskId: UuidSchema }),
          response: {
            200: TaskReviewSummaryResponseSchema,
            401: GenericApiErrorSchema,
            403: AuthSecurityErrorSchema,
            404: GenericApiErrorSchema,
          },
        },
      },
      async (request, reply) => {
        const session = await requireAuthenticatedSession(request);
        if (!options.reviewsService) {
          throw new AppContractError(503, "INTERNAL_ERROR", "Database is not configured");
        }

        const review = await options.reviewsService.getReviewSummary(
          session.userId,
          request.params.taskId,
        );
        return reply.code(200).send({
          requestId: request.id,
          review,
        });
      },
    );

    typed.get(
      "/api/tasks/:taskId/releases",
      {
        schema: {
          tags: ["reviews"],
          summary: "List immutable historical task releases with ordered frozen assets",
          params: z.object({ taskId: UuidSchema }),
          response: {
            200: TaskReleaseListResponseSchema,
            401: GenericApiErrorSchema,
            403: AuthSecurityErrorSchema,
            404: GenericApiErrorSchema,
          },
        },
      },
      async (request, reply) => {
        const session = await requireAuthenticatedSession(request);
        if (!options.reviewsService) {
          throw new AppContractError(503, "INTERNAL_ERROR", "Database is not configured");
        }

        const items = await options.reviewsService.listReleases(
          session.userId,
          request.params.taskId,
        );
        return reply.code(200).send({
          requestId: request.id,
          items,
        });
      },
    );

    typed.post(
      "/api/tasks/:taskId/review/submit",
      {
        schema: {
          tags: ["reviews"],
          summary: "Submit task draft for review (creates submitted_review copy snapshot and transitions to pending_review)",
          params: z.object({ taskId: UuidSchema }),
          body: SubmitReviewRequestSchema.default({}),
          response: {
            200: TaskReleaseActionResponseSchema,
            400: GenericApiErrorSchema,
            401: GenericApiErrorSchema,
            403: AuthSecurityErrorSchema,
            404: GenericApiErrorSchema,
            409: GenericApiErrorSchema,
          },
        },
      },
      async (request, reply) => {
        const session = await requireMutatingAuth(request);
        if (!options.reviewsService) {
          throw new AppContractError(503, "INTERNAL_ERROR", "Database is not configured");
        }

        const result = await options.reviewsService.submitForReview(
          session.userId,
          request.params.taskId,
          session.deviceId,
          request.body,
        );
        return reply.code(200).send({
          requestId: request.id,
          ...result,
        });
      },
    );

    typed.post(
      "/api/tasks/:taskId/review/reject",
      {
        schema: {
          tags: ["reviews"],
          summary: "Return a pending_review task to editing (internal note stays in workbench, never leaks into releases)",
          params: z.object({ taskId: UuidSchema }),
          body: RejectReviewRequestSchema,
          response: {
            200: TaskReleaseActionResponseSchema,
            400: GenericApiErrorSchema,
            401: GenericApiErrorSchema,
            403: AuthSecurityErrorSchema,
            404: GenericApiErrorSchema,
            409: GenericApiErrorSchema,
          },
        },
      },
      async (request, reply) => {
        const session = await requireMutatingAuth(request);
        if (!options.reviewsService) {
          throw new AppContractError(503, "INTERNAL_ERROR", "Database is not configured");
        }

        const result = await options.reviewsService.rejectReview(
          session.userId,
          request.params.taskId,
          request.body,
        );
        return reply.code(200).send({
          requestId: request.id,
          ...result,
        });
      },
    );

    typed.post(
      "/api/tasks/:taskId/review/approve",
      {
        schema: {
          tags: ["reviews"],
          summary:
            "Approve task review and freeze immutable task_releases + release_assets after validating all PRD §6 gates",
          params: z.object({ taskId: UuidSchema }),
          body: ApproveReviewRequestSchema,
          response: {
            201: TaskReleaseActionResponseSchema,
            400: GenericApiErrorSchema,
            401: GenericApiErrorSchema,
            403: AuthSecurityErrorSchema,
            404: GenericApiErrorSchema,
            409: GenericApiErrorSchema,
          },
        },
      },
      async (request, reply) => {
        const session = await requireMutatingAuth(request);
        if (!options.reviewsService) {
          throw new AppContractError(503, "INTERNAL_ERROR", "Database is not configured");
        }

        const result = await options.reviewsService.approveAndFreezeRelease(
          session.userId,
          request.params.taskId,
          session.deviceId,
          request.body,
        );
        return reply.code(201).send({
          requestId: request.id,
          ...result,
        });
      },
    );

    typed.post(
      "/api/tasks/:taskId/review/revise",
      {
        schema: {
          tags: ["reviews"],
          summary:
            "Start revision on a ready_to_publish/completed task (immediately suspends active Release to block stale claims)",
          params: z.object({ taskId: UuidSchema }),
          body: StartRevisionRequestSchema.default({}),
          response: {
            200: TaskReleaseActionResponseSchema,
            400: GenericApiErrorSchema,
            401: GenericApiErrorSchema,
            403: AuthSecurityErrorSchema,
            404: GenericApiErrorSchema,
            409: GenericApiErrorSchema,
          },
        },
      },
      async (request, reply) => {
        const session = await requireMutatingAuth(request);
        if (!options.reviewsService) {
          throw new AppContractError(503, "INTERNAL_ERROR", "Database is not configured");
        }

        const result = await options.reviewsService.startRevision(
          session.userId,
          request.params.taskId,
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
