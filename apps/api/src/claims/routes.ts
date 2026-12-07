import {
  AuthSecurityErrorSchema,
  ConfirmDailyPriceRequestSchema,
  ConfirmDailyPriceResponseSchema,
  GenericApiErrorSchema,
  type Platform,
  PriceConfirmRequiredErrorSchema,
  ReadyReleaseListQuerySchema,
  ReadyReleaseListResponseSchema,
  ReleaseClaimCheckResponseSchema,
  ReleaseClaimCopyResponseSchema,
  ReleaseClaimErrorSchema,
  UuidSchema,
} from "@work-image/shared";
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import type { AuthGuards } from "../auth/guards.js";
import { AppContractError } from "../errors.js";
import type { ClaimGuardService } from "./claim-guard.js";

export interface ClaimsRoutesOptions {
  claimGuardService: ClaimGuardService | null;
  authGuards: AuthGuards;
}

export function registerClaimsRoutes(
  app: FastifyInstance,
  options: ClaimsRoutesOptions,
): void {
  const { requireAuthenticatedSession, requireMutatingAuth } = options.authGuards;

  void app.register(async (instance) => {
    const typed = instance.withTypeProvider<ZodTypeProvider>();

    const ClaimConflictSchema = z.union([ReleaseClaimErrorSchema, GenericApiErrorSchema]);
    const ClaimForbiddenSchema = z.union([AuthSecurityErrorSchema, GenericApiErrorSchema]);

    typed.get(
      "/api/claims/ready",
      {
        schema: {
          tags: ["claims"],
          summary:
            "List active ready-to-publish releases (mobile strictly constrained to server-side devices.phone_group_id; PC sees all owned groups)",
          querystring: ReadyReleaseListQuerySchema,
          response: {
            200: ReadyReleaseListResponseSchema,
            401: GenericApiErrorSchema,
            403: ClaimForbiddenSchema,
          },
        },
      },
      async (request, reply) => {
        const session = await requireAuthenticatedSession(request);
        if (!options.claimGuardService) {
          throw new AppContractError(503, "INTERNAL_ERROR", "Database is not configured");
        }

        const result = await options.claimGuardService.listReadyReleases(session, request.query);
        return reply.code(200).send({
          requestId: request.id,
          todayDateBj: result.todayDateBj,
          deviceType: session.deviceType,
          enforcedPhoneGroupId: result.enforcedPhoneGroupId,
          items: result.items,
        });
      },
    );

    typed.get(
      "/api/releases/:releaseId/claim-check",
      {
        schema: {
          tags: ["claims"],
          summary:
            "Unified ClaimGuard check (device revocation, mobile phone-group isolation, revision circuit breaker, cross-day Beijing price confirmation)",
          params: z.object({ releaseId: UuidSchema }),
          response: {
            200: ReleaseClaimCheckResponseSchema,
            401: GenericApiErrorSchema,
            403: ClaimForbiddenSchema,
            404: GenericApiErrorSchema,
            409: ClaimConflictSchema,
            428: PriceConfirmRequiredErrorSchema,
          },
        },
      },
      async (request, reply) => {
        const session = await requireAuthenticatedSession(request);
        if (!options.claimGuardService) {
          throw new AppContractError(503, "INTERNAL_ERROR", "Database is not configured");
        }

        const ctx = await options.claimGuardService.assertClaimableRelease(
          session,
          request.params.releaseId,
        );
        return reply.code(200).send({
          requestId: request.id,
          claimable: true as const,
          todayDateBj: ctx.todayDateBj,
          releaseId: ctx.release.id,
          taskId: ctx.release.taskId,
          releaseNo: ctx.release.releaseNo,
          approvedDateBj: ctx.release.approvedDateBj,
          hasPrice: ctx.release.hasPrice,
          quoteVersion: ctx.release.quoteVersion,
          accountNickname: ctx.account.nickname,
          accountPlatformCode: ctx.account.platformAccountCode,
          platform: ctx.release.platform as Platform,
          dailyPriceConfirmation: ctx.dailyPriceConfirmation,
        });
      },
    );

    typed.post(
      "/api/releases/:releaseId/confirm-daily-price",
      {
        schema: {
          tags: ["claims"],
          summary:
            "Confirm that a priced release's frozen quotes remain valid today (Asia/Shanghai); reused across all devices for the day",
          params: z.object({ releaseId: UuidSchema }),
          body: ConfirmDailyPriceRequestSchema,
          response: {
            200: ConfirmDailyPriceResponseSchema,
            400: GenericApiErrorSchema,
            401: GenericApiErrorSchema,
            403: ClaimForbiddenSchema,
            404: GenericApiErrorSchema,
            409: ClaimConflictSchema,
          },
        },
      },
      async (request, reply) => {
        const session = await requireMutatingAuth(request);
        if (!options.claimGuardService) {
          throw new AppContractError(503, "INTERNAL_ERROR", "Database is not configured");
        }

        const result = await options.claimGuardService.confirmDailyPrice(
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

    typed.get(
      "/api/releases/:releaseId/copy",
      {
        schema: {
          tags: ["claims"],
          summary:
            "ClaimGuard-protected publish copy & ordered asset descriptors (excludes internal review notes)",
          params: z.object({ releaseId: UuidSchema }),
          response: {
            200: ReleaseClaimCopyResponseSchema,
            401: GenericApiErrorSchema,
            403: ClaimForbiddenSchema,
            404: GenericApiErrorSchema,
            409: ClaimConflictSchema,
            428: PriceConfirmRequiredErrorSchema,
          },
        },
      },
      async (request, reply) => {
        const session = await requireAuthenticatedSession(request);
        if (!options.claimGuardService) {
          throw new AppContractError(503, "INTERNAL_ERROR", "Database is not configured");
        }

        const copy = await options.claimGuardService.getClaimableCopy(
          session,
          request.params.releaseId,
        );
        return reply.code(200).send({
          requestId: request.id,
          ...copy,
        });
      },
    );

    typed.get(
      "/api/releases/:releaseId/assets/:assetId/content",
      {
        schema: {
          tags: ["claims"],
          summary:
            "ClaimGuard-protected original release image binary proxy (Cache-Control: private, no-store)",
          params: z.object({ releaseId: UuidSchema, assetId: UuidSchema }),
          response: {
            200: z.any().describe("Raw private release image binary"),
            401: GenericApiErrorSchema,
            403: ClaimForbiddenSchema,
            404: GenericApiErrorSchema,
            409: ClaimConflictSchema,
            428: PriceConfirmRequiredErrorSchema,
          },
        },
      },
      async (request, reply) => {
        const session = await requireAuthenticatedSession(request);
        if (!options.claimGuardService) {
          throw new AppContractError(503, "INTERNAL_ERROR", "Database is not configured");
        }

        const asset = await options.claimGuardService.getClaimableAssetContent(
          session,
          request.params.releaseId,
          request.params.assetId,
        );
        return reply
          .code(200)
          .header("Content-Type", asset.mimeType)
          .header("Cache-Control", "private, no-store")
          .header("X-Content-Type-Options", "nosniff")
          .header("Content-Disposition", `inline; filename="${asset.suggestedFilename}"`)
          .header("ETag", `"${asset.sha256}"`)
          .send(asset.buffer);
      },
    );

    typed.get(
      "/api/releases/:releaseId/bundle.zip",
      {
        schema: {
          tags: ["claims"],
          summary:
            "ClaimGuard-protected lossless release bundle ZIP containing only clean 文案.txt and ordered original images",
          params: z.object({ releaseId: UuidSchema }),
          response: {
            200: z.any().describe("application/zip binary release bundle"),
            401: GenericApiErrorSchema,
            403: ClaimForbiddenSchema,
            404: GenericApiErrorSchema,
            409: ClaimConflictSchema,
            428: PriceConfirmRequiredErrorSchema,
          },
        },
      },
      async (request, reply) => {
        const session = await requireAuthenticatedSession(request);
        if (!options.claimGuardService) {
          throw new AppContractError(503, "INTERNAL_ERROR", "Database is not configured");
        }

        const bundle = await options.claimGuardService.buildReleaseBundleZip(
          session,
          request.params.releaseId,
        );
        return reply
          .code(200)
          .header("Content-Type", "application/zip")
          .header("Cache-Control", "private, no-store")
          .header("X-Content-Type-Options", "nosniff")
          .header("Content-Disposition", `attachment; filename="${bundle.filename}"`)
          .header("ETag", `"${bundle.sha256}"`)
          .send(bundle.buffer);
      },
    );
  });
}
