import {
  AuthSecurityErrorSchema,
  BatchImportDoubaoRequestSchema,
  BatchImportDoubaoResponseSchema,
  BatchParseDoubaoRequestSchema,
  BatchParseDoubaoResponseSchema,
  BatchPrepareDoubaoRequestSchema,
  BatchPrepareDoubaoResponseSchema,
  DraftRevisionConflictErrorSchema,
  GenericApiErrorSchema,
  ImportDoubaoCopyRequestSchema,
  ImportDoubaoCopyResponseSchema,
  PrepareDoubaoPromptRequestSchema,
  PrepareDoubaoPromptResponseSchema,
  UuidSchema,
} from "@work-image/shared";
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import type { AuthGuards } from "../auth/guards.js";
import { AppContractError } from "../errors.js";
import type { DoubaoHandoffService } from "./service.js";

export interface DoubaoRoutesOptions {
  doubaoService: DoubaoHandoffService | null;
  authGuards: AuthGuards;
}

export function registerDoubaoRoutes(app: FastifyInstance, options: DoubaoRoutesOptions): void {
  const { requireMutatingAuth } = options.authGuards;

  void app.register(async (instance) => {
    const typed = instance.withTypeProvider<ZodTypeProvider>();

    typed.post(
      "/api/tasks/:taskId/doubao/prepare",
      {
        schema: {
          tags: ["doubao"],
          summary:
            "Render a Doubao writing instruction from template + task context and persist it to task_copy_drafts",
          params: z.object({ taskId: UuidSchema }),
          body: PrepareDoubaoPromptRequestSchema,
          response: {
            200: PrepareDoubaoPromptResponseSchema,
            400: GenericApiErrorSchema,
            401: GenericApiErrorSchema,
            403: AuthSecurityErrorSchema,
            404: GenericApiErrorSchema,
          },
        },
      },
      async (request, reply) => {
        const session = await requireMutatingAuth(request);
        if (!options.doubaoService) {
          throw new AppContractError(503, "INTERNAL_ERROR", "Database is not configured");
        }

        const result = await options.doubaoService.prepareSingle(
          session.userId,
          session.deviceId,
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
      "/api/tasks/:taskId/doubao/import",
      {
        schema: {
          tags: ["doubao"],
          summary:
            "Import Doubao copy back into task draft and create an immutable doubao_import version snapshot",
          params: z.object({ taskId: UuidSchema }),
          body: ImportDoubaoCopyRequestSchema,
          response: {
            201: ImportDoubaoCopyResponseSchema,
            400: GenericApiErrorSchema,
            401: GenericApiErrorSchema,
            403: AuthSecurityErrorSchema,
            404: GenericApiErrorSchema,
            409: DraftRevisionConflictErrorSchema,
          },
        },
      },
      async (request, reply) => {
        const session = await requireMutatingAuth(request);
        if (!options.doubaoService) {
          throw new AppContractError(503, "INTERNAL_ERROR", "Database is not configured");
        }

        const result = await options.doubaoService.importSingleCopy(
          session.userId,
          session.deviceId,
          request.params.taskId,
          request.body,
        );
        return reply.code(201).send({
          requestId: request.id,
          ...result,
        });
      },
    );

    typed.post(
      "/api/tasks/doubao/batch-prepare",
      {
        schema: {
          tags: ["doubao"],
          summary: "Prepare a combined batch Doubao instruction with unique TASK_TOKEN per task",
          body: BatchPrepareDoubaoRequestSchema,
          response: {
            200: BatchPrepareDoubaoResponseSchema,
            400: GenericApiErrorSchema,
            401: GenericApiErrorSchema,
            403: AuthSecurityErrorSchema,
            404: GenericApiErrorSchema,
          },
        },
      },
      async (request, reply) => {
        const session = await requireMutatingAuth(request);
        if (!options.doubaoService) {
          throw new AppContractError(503, "INTERNAL_ERROR", "Database is not configured");
        }

        const result = await options.doubaoService.prepareBatch(
          session.userId,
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
      "/api/tasks/doubao/batch-parse",
      {
        schema: {
          tags: ["doubao"],
          summary:
            "Preview-parse batch Doubao output by TASK_TOKEN (handles out-of-order, missing, and ambiguous blocks without mutating drafts)",
          body: BatchParseDoubaoRequestSchema,
          response: {
            200: BatchParseDoubaoResponseSchema,
            400: GenericApiErrorSchema,
            401: GenericApiErrorSchema,
            403: AuthSecurityErrorSchema,
            404: GenericApiErrorSchema,
          },
        },
      },
      async (request, reply) => {
        const session = await requireMutatingAuth(request);
        if (!options.doubaoService) {
          throw new AppContractError(503, "INTERNAL_ERROR", "Database is not configured");
        }

        const result = await options.doubaoService.parseBatchOutput(session.userId, request.body);
        return reply.code(200).send({
          requestId: request.id,
          ...result,
        });
      },
    );

    typed.post(
      "/api/tasks/doubao/batch-import",
      {
        schema: {
          tags: ["doubao"],
          summary: "Commit confirmed batch Doubao copy imports per task safely",
          body: BatchImportDoubaoRequestSchema,
          response: {
            200: BatchImportDoubaoResponseSchema,
            400: GenericApiErrorSchema,
            401: GenericApiErrorSchema,
            403: AuthSecurityErrorSchema,
          },
        },
      },
      async (request, reply) => {
        const session = await requireMutatingAuth(request);
        if (!options.doubaoService) {
          throw new AppContractError(503, "INTERNAL_ERROR", "Database is not configured");
        }

        const results = await options.doubaoService.commitBatchImport(
          session.userId,
          session.deviceId,
          request.id,
          request.body,
        );
        return reply.code(200).send({
          requestId: request.id,
          results,
        });
      },
    );
  });
}
