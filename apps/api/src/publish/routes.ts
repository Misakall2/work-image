import {
  AuthSecurityErrorSchema,
  ClaimHistoryListResponseSchema,
  ConfirmPublishRequestSchema,
  ConfirmPublishResponseSchema,
  GenericApiErrorSchema,
  PublishRecordListQuerySchema,
  PublishRecordListResponseSchema,
  PublishRecordResponseSchema,
  UpdatePublishRecordRequestSchema,
  UuidSchema,
} from "@work-image/shared";
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import type { AuthGuards } from "../auth/guards.js";
import { AppContractError } from "../errors.js";
import type { PublishRecordsService } from "./service.js";

export interface PublishRoutesOptions {
  publishRecordsService: PublishRecordsService | null;
  authGuards: AuthGuards;
}

export function registerPublishRoutes(
  app: FastifyInstance,
  options: PublishRoutesOptions,
): void {
  const { requireAuthenticatedSession, requireMutatingAuth } = options.authGuards;

  void app.register(async (instance) => {
    const typed = instance.withTypeProvider<ZodTypeProvider>();
    const ForbiddenSchema = z.union([AuthSecurityErrorSchema, GenericApiErrorSchema]);

    typed.post(
      "/api/releases/:releaseId/publish",
      {
        schema: {
          tags: ["publish"],
          summary:
            "Manually confirm that an active or historical (was_ever_claimable) release has been published (idempotent on same release, never auto-publishes)",
          params: z.object({ releaseId: UuidSchema }),
          body: ConfirmPublishRequestSchema.default({}),
          response: {
            200: ConfirmPublishResponseSchema,
            400: GenericApiErrorSchema,
            401: GenericApiErrorSchema,
            403: ForbiddenSchema,
            404: GenericApiErrorSchema,
            409: GenericApiErrorSchema,
          },
        },
      },
      async (request, reply) => {
        const session = await requireMutatingAuth(request);
        if (!options.publishRecordsService) {
          throw new AppContractError(503, "INTERNAL_ERROR", "Database is not configured");
        }

        const result = await options.publishRecordsService.confirmPublish(
          session,
          request.params.releaseId,
          request.body,
        );
        return reply.code(200).send({
          requestId: request.id,
          ...result,
        });
      },
    );

    typed.patch(
      "/api/publish-records/:recordId",
      {
        schema: {
          tags: ["publish"],
          summary:
            "Backfill or update platform post URL, platform post ID, or actual platform publish timestamp on an existing publish record",
          params: z.object({ recordId: UuidSchema }),
          body: UpdatePublishRecordRequestSchema,
          response: {
            200: PublishRecordResponseSchema,
            400: GenericApiErrorSchema,
            401: GenericApiErrorSchema,
            403: ForbiddenSchema,
            404: GenericApiErrorSchema,
            409: GenericApiErrorSchema,
          },
        },
      },
      async (request, reply) => {
        const session = await requireMutatingAuth(request);
        if (!options.publishRecordsService) {
          throw new AppContractError(503, "INTERNAL_ERROR", "Database is not configured");
        }

        const record = await options.publishRecordsService.updatePublishRecord(
          session,
          request.params.recordId,
          request.body,
        );
        return reply.code(200).send({
          requestId: request.id,
          record,
        });
      },
    );

    typed.get(
      "/api/publish-records",
      {
        schema: {
          tags: ["publish"],
          summary:
            "List confirmed publish records (mobile devices strictly filtered to server-side phone_group_id)",
          querystring: PublishRecordListQuerySchema,
          response: {
            200: PublishRecordListResponseSchema,
            401: GenericApiErrorSchema,
            403: ForbiddenSchema,
          },
        },
      },
      async (request, reply) => {
        const session = await requireAuthenticatedSession(request);
        if (!options.publishRecordsService) {
          throw new AppContractError(503, "INTERNAL_ERROR", "Database is not configured");
        }

        const result = await options.publishRecordsService.listPublishRecords(
          session,
          request.query,
        );
        return reply.code(200).send({
          requestId: request.id,
          deviceType: session.deviceType,
          enforcedPhoneGroupId: result.enforcedPhoneGroupId,
          items: result.items,
        });
      },
    );

    typed.get(
      "/api/claims/history",
      {
        schema: {
          tags: ["publish"],
          summary:
            "List all was_ever_claimable historical releases (including suspended/superseded V1) with linked publish records for old-version attribution",
          response: {
            200: ClaimHistoryListResponseSchema,
            401: GenericApiErrorSchema,
            403: ForbiddenSchema,
          },
        },
      },
      async (request, reply) => {
        const session = await requireAuthenticatedSession(request);
        if (!options.publishRecordsService) {
          throw new AppContractError(503, "INTERNAL_ERROR", "Database is not configured");
        }

        const result = await options.publishRecordsService.listClaimHistory(session);
        return reply.code(200).send({
          requestId: request.id,
          deviceType: session.deviceType,
          enforcedPhoneGroupId: result.enforcedPhoneGroupId,
          items: result.items,
        });
      },
    );
  });
}
