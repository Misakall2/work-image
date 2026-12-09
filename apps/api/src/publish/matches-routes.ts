import {
  AuthSecurityErrorSchema,
  ConfirmPublishMatchRequestSchema,
  ConfirmPublishMatchResponseSchema,
  DismissPublishMatchResponseSchema,
  GenericApiErrorSchema,
  ListPublishMatchesQuerySchema,
  ListPublishMatchesResponseSchema,
  ScanPublishMatchesRequestSchema,
  ScanPublishMatchesResponseSchema,
  UuidSchema,
} from "@work-image/shared";
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import type { AuthGuards } from "../auth/guards.js";
import { AppContractError } from "../errors.js";
import type { PublishMatchesService } from "./matches-service.js";

export interface PublishMatchesRoutesOptions {
  publishMatchesService: PublishMatchesService | null;
  authGuards: AuthGuards;
}

export function registerPublishMatchesRoutes(
  app: FastifyInstance,
  options: PublishMatchesRoutesOptions,
): void {
  const { requireAuthenticatedSession, requireMutatingAuth } = options.authGuards;

  void app.register(async (instance) => {
    const typed = instance.withTypeProvider<ZodTypeProvider>();
    const ForbiddenSchema = z.union([AuthSecurityErrorSchema, GenericApiErrorSchema]);

    typed.post(
      "/api/publish-matches/scan",
      {
        schema: {
          tags: ["publish"],
          summary:
            "Scan unbound patrolled posts against all was_ever_claimable historical Releases (V1/V2) to generate pending match candidates",
          body: ScanPublishMatchesRequestSchema.default({}),
          response: {
            200: ScanPublishMatchesResponseSchema,
            401: GenericApiErrorSchema,
            403: ForbiddenSchema,
            404: GenericApiErrorSchema,
          },
        },
      },
      async (request, reply) => {
        const session = await requireMutatingAuth(request);
        if (!options.publishMatchesService) {
          throw new AppContractError(503, "INTERNAL_ERROR", "Database is not configured");
        }
        const outcome = await options.publishMatchesService.scanMatches(session, request.body);
        return reply.code(200).send({
          requestId: request.id,
          ...outcome,
        });
      },
    );

    typed.get(
      "/api/publish-matches",
      {
        schema: {
          tags: ["publish"],
          summary:
            "List missed-publish multi-version match candidates (mobile devices strictly scoped to server-side phone_group_id)",
          querystring: ListPublishMatchesQuerySchema,
          response: {
            200: ListPublishMatchesResponseSchema,
            401: GenericApiErrorSchema,
            403: ForbiddenSchema,
          },
        },
      },
      async (request, reply) => {
        const session = await requireAuthenticatedSession(request);
        if (!options.publishMatchesService) {
          throw new AppContractError(503, "INTERNAL_ERROR", "Database is not configured");
        }
        const result = await options.publishMatchesService.listMatches(session, request.query);
        return reply.code(200).send({
          requestId: request.id,
          deviceType: session.deviceType,
          enforcedPhoneGroupId: result.enforcedPhoneGroupId,
          items: result.items,
        });
      },
    );

    typed.post(
      "/api/publish-matches/:candidateId/confirm",
      {
        schema: {
          tags: ["publish"],
          summary:
            "Confirm a missed-publish match ('确认是这篇'), attributing strictly to matchedReleaseId (V1/V2) and dismissing competing candidates",
          params: z.object({ candidateId: UuidSchema }),
          body: ConfirmPublishMatchRequestSchema.default({}),
          response: {
            200: ConfirmPublishMatchResponseSchema,
            401: GenericApiErrorSchema,
            403: ForbiddenSchema,
            404: GenericApiErrorSchema,
            409: GenericApiErrorSchema,
          },
        },
      },
      async (request, reply) => {
        const session = await requireMutatingAuth(request);
        if (!options.publishMatchesService) {
          throw new AppContractError(503, "INTERNAL_ERROR", "Database is not configured");
        }
        const result = await options.publishMatchesService.confirmMatch(
          session,
          request.params.candidateId,
          request.body,
        );
        return reply.code(200).send({
          requestId: request.id,
          ...result,
        });
      },
    );

    typed.post(
      "/api/publish-matches/:candidateId/dismiss",
      {
        schema: {
          tags: ["publish"],
          summary: "Dismiss a suspected publish match ('不是这篇'), leaving the task ready_to_publish",
          params: z.object({ candidateId: UuidSchema }),
          response: {
            200: DismissPublishMatchResponseSchema,
            401: GenericApiErrorSchema,
            403: ForbiddenSchema,
            404: GenericApiErrorSchema,
            409: GenericApiErrorSchema,
          },
        },
      },
      async (request, reply) => {
        const session = await requireMutatingAuth(request);
        if (!options.publishMatchesService) {
          throw new AppContractError(503, "INTERNAL_ERROR", "Database is not configured");
        }
        const result = await options.publishMatchesService.dismissMatch(
          session,
          request.params.candidateId,
        );
        return reply.code(200).send({
          requestId: request.id,
          ...result,
        });
      },
    );
  });
}
