import {
  AuthSecurityErrorSchema,
  ConfirmFullImageRequestSchema,
  CreateImageSlotRequestSchema,
  GenericApiErrorSchema,
  ImageGenerationAttemptResponseSchema,
  ImageSlotListResponseSchema,
  ImageSlotResponseSchema,
  MediaAssetSummarySchema,
  QuoteEditRegionSchema,
  RenderCollageCoverRequestSchema,
  RenderQuoteCardRequestSchema,
  RenderQuoteOverlayRequestSchema,
  SelectSlotAssetRequestSchema,
  SubmitImageAttemptRequestSchema,
  SubmitQuoteEditRequestSchema,
  TaskImageSlotSchema,
  UpdateImageSlotRequestSchema,
  UploadTaskMediaRequestSchema,
  UuidSchema,
} from "@work-image/shared";
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import type { AuthGuards } from "../auth/guards.js";
import { AppContractError } from "../errors.js";
import type { ImageSlotsService } from "./service.js";

export interface ImageSlotsRoutesOptions {
  imageSlotsService: ImageSlotsService | null;
  authGuards: AuthGuards;
}

export function registerImageSlotsRoutes(
  app: FastifyInstance,
  options: ImageSlotsRoutesOptions,
): void {
  const { requireAuthenticatedSession, requireMutatingAuth } = options.authGuards;

  void app.register(async (instance) => {
    const typed = instance.withTypeProvider<ZodTypeProvider>();

    typed.get(
      "/api/tasks/:taskId/image-slots",
      {
        schema: {
          tags: ["images"],
          summary: "List task image slots with generation attempts and candidate media assets",
          params: z.object({ taskId: UuidSchema }),
          response: {
            200: ImageSlotListResponseSchema,
            401: GenericApiErrorSchema,
            403: AuthSecurityErrorSchema,
            404: GenericApiErrorSchema,
          },
        },
      },
      async (request, reply) => {
        const session = await requireAuthenticatedSession(request);
        if (!options.imageSlotsService) {
          throw new AppContractError(503, "INTERNAL_ERROR", "Database is not configured");
        }

        const items = await options.imageSlotsService.listSlots(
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
      "/api/tasks/:taskId/image-slots",
      {
        schema: {
          tags: ["images"],
          summary: "Create a new image slot on a task",
          params: z.object({ taskId: UuidSchema }),
          body: CreateImageSlotRequestSchema,
          response: {
            201: ImageSlotResponseSchema,
            400: GenericApiErrorSchema,
            401: GenericApiErrorSchema,
            403: AuthSecurityErrorSchema,
            404: GenericApiErrorSchema,
          },
        },
      },
      async (request, reply) => {
        const session = await requireMutatingAuth(request);
        if (!options.imageSlotsService) {
          throw new AppContractError(503, "INTERNAL_ERROR", "Database is not configured");
        }

        const slot = await options.imageSlotsService.createSlot(
          session.userId,
          request.params.taskId,
          request.body,
        );
        return reply.code(201).send({
          requestId: request.id,
          slot,
        });
      },
    );

    typed.patch(
      "/api/tasks/:taskId/image-slots/:slotId",
      {
        schema: {
          tags: ["images"],
          summary:
            "Update image slot fields (bumps generation_epoch whenever prompt/inputs change)",
          params: z.object({ taskId: UuidSchema, slotId: UuidSchema }),
          body: UpdateImageSlotRequestSchema,
          response: {
            200: ImageSlotResponseSchema,
            400: GenericApiErrorSchema,
            401: GenericApiErrorSchema,
            403: AuthSecurityErrorSchema,
            404: GenericApiErrorSchema,
          },
        },
      },
      async (request, reply) => {
        const session = await requireMutatingAuth(request);
        if (!options.imageSlotsService) {
          throw new AppContractError(503, "INTERNAL_ERROR", "Database is not configured");
        }

        const slot = await options.imageSlotsService.updateSlot(
          session.userId,
          request.params.taskId,
          request.params.slotId,
          request.body,
        );
        return reply.code(200).send({
          requestId: request.id,
          slot,
        });
      },
    );

    typed.post(
      "/api/tasks/:taskId/image-slots/:slotId/select-asset",
      {
        schema: {
          tags: ["images"],
          summary:
            "Select a candidate asset for a slot (bumps generation_epoch and flags needs_recheck on dependent child slots)",
          params: z.object({ taskId: UuidSchema, slotId: UuidSchema }),
          body: SelectSlotAssetRequestSchema,
          response: {
            200: ImageSlotResponseSchema,
            400: GenericApiErrorSchema,
            401: GenericApiErrorSchema,
            403: AuthSecurityErrorSchema,
            404: GenericApiErrorSchema,
          },
        },
      },
      async (request, reply) => {
        const session = await requireMutatingAuth(request);
        if (!options.imageSlotsService) {
          throw new AppContractError(503, "INTERNAL_ERROR", "Database is not configured");
        }

        const slot = await options.imageSlotsService.selectAsset(
          session.userId,
          request.params.taskId,
          request.params.slotId,
          request.body,
        );
        return reply.code(200).send({
          requestId: request.id,
          slot,
        });
      },
    );

    typed.post(
      "/api/tasks/:taskId/image-slots/:slotId/attempts",
      {
        schema: {
          tags: ["images"],
          summary:
            "Submit an idempotent image generation attempt (202 new, 200 reused active or uncertain_timeout awaiting forceNewAttempt)",
          params: z.object({ taskId: UuidSchema, slotId: UuidSchema }),
          body: SubmitImageAttemptRequestSchema,
          response: {
            200: ImageGenerationAttemptResponseSchema,
            202: ImageGenerationAttemptResponseSchema,
            400: GenericApiErrorSchema,
            401: GenericApiErrorSchema,
            403: AuthSecurityErrorSchema,
            404: GenericApiErrorSchema,
          },
        },
      },
      async (request, reply) => {
        const session = await requireMutatingAuth(request);
        if (!options.imageSlotsService) {
          throw new AppContractError(503, "INTERNAL_ERROR", "Database is not configured");
        }

        const outcome = await options.imageSlotsService.submitAttempt(
          session.userId,
          request.params.taskId,
          request.params.slotId,
          request.body,
          request.id,
        );
        return reply.code(outcome.statusCode).send(outcome.body);
      },
    );

    typed.post(
      "/api/tasks/:taskId/media/upload",
      {
        schema: {
          tags: ["images"],
          summary:
            "Upload private image asset (magic-byte + Sharp decompression-bomb validated before storage)",
          params: z.object({ taskId: UuidSchema }),
          body: UploadTaskMediaRequestSchema,
          response: {
            201: z.object({
              requestId: z.string().min(1),
              asset: MediaAssetSummarySchema,
            }),
            400: GenericApiErrorSchema,
            401: GenericApiErrorSchema,
            403: AuthSecurityErrorSchema,
            404: GenericApiErrorSchema,
          },
        },
      },
      async (request, reply) => {
        const session = await requireMutatingAuth(request);
        if (!options.imageSlotsService) {
          throw new AppContractError(503, "INTERNAL_ERROR", "Database is not configured");
        }

        const asset = await options.imageSlotsService.uploadMedia(
          session.userId,
          request.params.taskId,
          request.body,
        );
        return reply.code(201).send({
          requestId: request.id,
          asset,
        });
      },
    );

    typed.get(
      "/api/tasks/:taskId/media/:assetId/content",
      {
        schema: {
          tags: ["images"],
          summary: "Private authenticated media binary proxy (owner-isolated, Cache-Control: private, no-store)",
          params: z.object({ taskId: UuidSchema, assetId: UuidSchema }),
          response: {
            200: z.any().describe("Raw private image binary (image/png, image/jpeg, or image/webp)"),
            401: GenericApiErrorSchema,
            403: AuthSecurityErrorSchema,
            404: GenericApiErrorSchema,
          },
        },
      },
      async (request, reply) => {
        const session = await requireAuthenticatedSession(request);
        if (!options.imageSlotsService) {
          throw new AppContractError(503, "INTERNAL_ERROR", "Database is not configured");
        }

        const media = await options.imageSlotsService.getMediaContent(
          session.userId,
          request.params.taskId,
          request.params.assetId,
        );
        return reply
          .code(200)
          .header("Content-Type", media.mimeType)
          .header("Cache-Control", "private, no-store")
          .header("X-Content-Type-Options", "nosniff")
          .header("ETag", `"${media.sha256}"`)
          .send(media.buffer);
      },
    );

    typed.post(
      "/api/tasks/:taskId/image-slots/:slotId/render-quote-card",
      {
        schema: {
          tags: ["images"],
          summary: "Enqueue programmatic quote card PNG rendering bound to current task quote_version",
          params: z.object({ taskId: UuidSchema, slotId: UuidSchema }),
          body: RenderQuoteCardRequestSchema,
          response: {
            202: z.object({
              requestId: z.string().min(1),
              slot: TaskImageSlotSchema,
              quoteVersion: z.number().int().positive(),
              queued: z.boolean(),
            }),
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
        if (!options.imageSlotsService) {
          throw new AppContractError(503, "INTERNAL_ERROR", "Database is not configured");
        }

        const result = await options.imageSlotsService.renderQuoteCard(
          session.userId,
          request.params.taskId,
          request.params.slotId,
          request.body,
        );
        return reply.code(202).send({
          requestId: request.id,
          ...result,
        });
      },
    );

    typed.post(
      "/api/tasks/:taskId/image-slots/:slotId/render-quote-overlay",
      {
        schema: {
          tags: ["images"],
          summary: "Enqueue quote overlay PNG composition on a base image bound to current quote_version",
          params: z.object({ taskId: UuidSchema, slotId: UuidSchema }),
          body: RenderQuoteOverlayRequestSchema,
          response: {
            202: z.object({
              requestId: z.string().min(1),
              slot: TaskImageSlotSchema,
              quoteVersion: z.number().int().positive(),
              queued: z.boolean(),
            }),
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
        if (!options.imageSlotsService) {
          throw new AppContractError(503, "INTERNAL_ERROR", "Database is not configured");
        }

        const result = await options.imageSlotsService.renderQuoteOverlay(
          session.userId,
          request.params.taskId,
          request.params.slotId,
          request.body,
        );
        return reply.code(202).send({
          requestId: request.id,
          ...result,
        });
      },
    );

    typed.post(
      "/api/tasks/:taskId/image-slots/:slotId/render-collage-cover",
      {
        schema: {
          tags: ["images"],
          summary: "Enqueue before/after collage cover composition from two task assets",
          params: z.object({ taskId: UuidSchema, slotId: UuidSchema }),
          body: RenderCollageCoverRequestSchema,
          response: {
            202: z.object({
              requestId: z.string().min(1),
              slot: TaskImageSlotSchema,
              queued: z.boolean(),
            }),
            400: GenericApiErrorSchema,
            401: GenericApiErrorSchema,
            403: AuthSecurityErrorSchema,
            404: GenericApiErrorSchema,
          },
        },
      },
      async (request, reply) => {
        const session = await requireMutatingAuth(request);
        if (!options.imageSlotsService) {
          throw new AppContractError(503, "INTERNAL_ERROR", "Database is not configured");
        }

        const result = await options.imageSlotsService.renderCollageCover(
          session.userId,
          request.params.taskId,
          request.params.slotId,
          request.body,
        );
        return reply.code(202).send({
          requestId: request.id,
          ...result,
        });
      },
    );

    const QuoteEditAttemptResponseSchema = ImageGenerationAttemptResponseSchema.and(
      z.object({
        boundQuoteVersion: z.number().int().positive(),
        quoteEditRegions: z.array(QuoteEditRegionSchema),
        experimentalRelayEditNotice: z.string().min(1),
      }),
    );

    typed.post(
      "/api/tasks/:taskId/image-slots/:slotId/quote-edits",
      {
        schema: {
          tags: ["images"],
          summary:
            "Submit targeted-row edit on an existing uploaded quote image (preview-only edit regions, ADR-0001 notice)",
          params: z.object({ taskId: UuidSchema, slotId: UuidSchema }),
          body: SubmitQuoteEditRequestSchema,
          response: {
            200: QuoteEditAttemptResponseSchema,
            202: QuoteEditAttemptResponseSchema,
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
        if (!options.imageSlotsService) {
          throw new AppContractError(503, "INTERNAL_ERROR", "Database is not configured");
        }

        const outcome = await options.imageSlotsService.submitQuoteEdit(
          session.userId,
          request.params.taskId,
          request.params.slotId,
          request.body,
          request.id,
        );
        return reply.code(outcome.statusCode).send(outcome.body);
      },
    );

    typed.post(
      "/api/tasks/:taskId/image-slots/:slotId/confirm-full-image",
      {
        schema: {
          tags: ["images"],
          summary:
            "One-shot full-image confirmation for quote-bound visuals (rejects stale quote versions with 409)",
          params: z.object({ taskId: UuidSchema, slotId: UuidSchema }),
          body: ConfirmFullImageRequestSchema,
          response: {
            200: z.object({
              requestId: z.string().min(1),
              slot: TaskImageSlotSchema,
              asset: MediaAssetSummarySchema,
            }),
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
        if (!options.imageSlotsService) {
          throw new AppContractError(503, "INTERNAL_ERROR", "Database is not configured");
        }

        const result = await options.imageSlotsService.confirmFullImage(
          session.userId,
          request.params.taskId,
          request.params.slotId,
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
