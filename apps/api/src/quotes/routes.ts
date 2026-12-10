import {
  AuthSecurityErrorSchema,
  CreateQuoteItemRequestSchema,
  GenericApiErrorSchema,
  ImportQuotePresetsRequestSchema,
  TaskQuoteStateResponseSchema,
  UpdateQuoteItemRequestSchema,
  UuidSchema,
  VerifyCopyQuotesRequestSchema,
} from "@work-image/shared";
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import type { AuthGuards } from "../auth/guards.js";
import { AppContractError } from "../errors.js";
import type { QuotesService } from "./service.js";

export interface QuotesRoutesOptions {
  quotesService: QuotesService | null;
  authGuards: AuthGuards;
}

export function registerQuotesRoutes(app: FastifyInstance, options: QuotesRoutesOptions): void {
  const { requireAuthenticatedSession, requireMutatingAuth } = options.authGuards;

  void app.register(async (instance) => {
    const typed = instance.withTypeProvider<ZodTypeProvider>();

    typed.get(
      "/api/tasks/:taskId/quotes",
      {
        schema: {
          tags: ["quotes"],
          summary:
            "Get task quote items, quote_version, copy verification status, stale quote-bound slots, and account quote presets",
          params: z.object({ taskId: UuidSchema }),
          response: {
            200: TaskQuoteStateResponseSchema,
            401: GenericApiErrorSchema,
            403: AuthSecurityErrorSchema,
            404: GenericApiErrorSchema,
          },
        },
      },
      async (request, reply) => {
        const session = await requireAuthenticatedSession(request);
        if (!options.quotesService) {
          throw new AppContractError(503, "INTERNAL_ERROR", "Database is not configured");
        }

        const quoteState = await options.quotesService.getState(
          session.userId,
          request.params.taskId,
        );
        return reply.code(200).send({
          requestId: request.id,
          quoteState,
        });
      },
    );

    typed.post(
      "/api/tasks/:taskId/quotes/import-presets",
      {
        schema: {
          tags: ["quotes"],
          summary:
            "Import quote item presets from target account (always initializes amounts as NULL and increments quote_version)",
          params: z.object({ taskId: UuidSchema }),
          body: ImportQuotePresetsRequestSchema,
          response: {
            201: TaskQuoteStateResponseSchema,
            400: GenericApiErrorSchema,
            401: GenericApiErrorSchema,
            403: AuthSecurityErrorSchema,
            404: GenericApiErrorSchema,
          },
        },
      },
      async (request, reply) => {
        const session = await requireMutatingAuth(request);
        if (!options.quotesService) {
          throw new AppContractError(503, "INTERNAL_ERROR", "Database is not configured");
        }

        const quoteState = await options.quotesService.importPresets(
          session.userId,
          request.params.taskId,
          request.body,
        );
        return reply.code(201).send({
          requestId: request.id,
          quoteState,
        });
      },
    );

    typed.post(
      "/api/tasks/:taskId/quotes/items",
      {
        schema: {
          tags: ["quotes"],
          summary: "Add a quote item and atomically increment task quote_version",
          params: z.object({ taskId: UuidSchema }),
          body: CreateQuoteItemRequestSchema,
          response: {
            201: TaskQuoteStateResponseSchema,
            400: GenericApiErrorSchema,
            401: GenericApiErrorSchema,
            403: AuthSecurityErrorSchema,
            404: GenericApiErrorSchema,
          },
        },
      },
      async (request, reply) => {
        const session = await requireMutatingAuth(request);
        if (!options.quotesService) {
          throw new AppContractError(503, "INTERNAL_ERROR", "Database is not configured");
        }

        const quoteState = await options.quotesService.addItem(
          session.userId,
          request.params.taskId,
          request.body,
        );
        return reply.code(201).send({
          requestId: request.id,
          quoteState,
        });
      },
    );

    typed.patch(
      "/api/tasks/:taskId/quotes/items/:itemId",
      {
        schema: {
          tags: ["quotes"],
          summary:
            "Update quote item name, unit, amount, or scopeNote; atomically increments quote_version and invalidates quote-bound slots",
          params: z.object({ taskId: UuidSchema, itemId: UuidSchema }),
          body: UpdateQuoteItemRequestSchema,
          response: {
            200: TaskQuoteStateResponseSchema,
            400: GenericApiErrorSchema,
            401: GenericApiErrorSchema,
            403: AuthSecurityErrorSchema,
            404: GenericApiErrorSchema,
          },
        },
      },
      async (request, reply) => {
        const session = await requireMutatingAuth(request);
        if (!options.quotesService) {
          throw new AppContractError(503, "INTERNAL_ERROR", "Database is not configured");
        }

        const quoteState = await options.quotesService.updateItem(
          session.userId,
          request.params.taskId,
          request.params.itemId,
          request.body,
        );
        return reply.code(200).send({
          requestId: request.id,
          quoteState,
        });
      },
    );

    typed.delete(
      "/api/tasks/:taskId/quotes/items/:itemId",
      {
        schema: {
          tags: ["quotes"],
          summary: "Delete a quote item and atomically increment task quote_version",
          params: z.object({ taskId: UuidSchema, itemId: UuidSchema }),
          response: {
            200: TaskQuoteStateResponseSchema,
            401: GenericApiErrorSchema,
            403: AuthSecurityErrorSchema,
            404: GenericApiErrorSchema,
          },
        },
      },
      async (request, reply) => {
        const session = await requireMutatingAuth(request);
        if (!options.quotesService) {
          throw new AppContractError(503, "INTERNAL_ERROR", "Database is not configured");
        }

        const quoteState = await options.quotesService.deleteItem(
          session.userId,
          request.params.taskId,
          request.params.itemId,
        );
        return reply.code(200).send({
          requestId: request.id,
          quoteState,
        });
      },
    );

    typed.post(
      "/api/tasks/:taskId/quotes/verify-copy",
      {
        schema: {
          tags: ["quotes"],
          summary:
            "Confirm that task copy matches the current quote_version (requires all amounts filled and matching expectedQuoteVersion)",
          params: z.object({ taskId: UuidSchema }),
          body: VerifyCopyQuotesRequestSchema,
          response: {
            200: TaskQuoteStateResponseSchema,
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
        if (!options.quotesService) {
          throw new AppContractError(503, "INTERNAL_ERROR", "Database is not configured");
        }

        const quoteState = await options.quotesService.verifyCopyQuotes(
          session.userId,
          request.params.taskId,
          request.body,
        );
        return reply.code(200).send({
          requestId: request.id,
          quoteState,
        });
      },
    );
  });
}
