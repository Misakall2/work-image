import {
  AuthSecurityErrorSchema,
  CreateImageSlotRequestSchema,
  GenericApiErrorSchema,
  ImageGenerationAttemptResponseSchema,
  ImageSlotListResponseSchema,
  ImageSlotResponseSchema,
  SelectSlotAssetRequestSchema,
  SubmitImageAttemptRequestSchema,
  UpdateImageSlotRequestSchema,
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
  });
}
