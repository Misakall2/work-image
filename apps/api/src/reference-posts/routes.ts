import {
  AuthSecurityErrorSchema,
  CreateReferencePostRequestSchema,
  CreateReferencePostRevisionRequestSchema,
  CreateReferencePostRevisionResponseSchema,
  GenericApiErrorSchema,
  ListReferencePostsQuerySchema,
  ReferencePostDetailResponseSchema,
  ReferencePostListResponseSchema,
  UuidSchema,
} from "@work-image/shared";
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import type { AuthGuards } from "../auth/guards.js";
import { AppContractError } from "../errors.js";
import type { ReferencePostsService } from "./service.js";

export interface ReferencePostsRoutesOptions {
  referencePostsService: ReferencePostsService | null;
  authGuards: AuthGuards;
}

export function registerReferencePostsRoutes(
  app: FastifyInstance,
  options: ReferencePostsRoutesOptions,
): void {
  const { requireAuthenticatedSession, requireMutatingAuth } = options.authGuards;

  void app.register(async (instance) => {
    const typed = instance.withTypeProvider<ZodTypeProvider>();

    typed.get(
      "/api/reference-posts",
      {
        schema: {
          tags: ["reference-posts"],
          summary: "List reference posts owned by current operator with filters",
          querystring: ListReferencePostsQuerySchema,
          response: {
            200: ReferencePostListResponseSchema,
            401: GenericApiErrorSchema,
            403: AuthSecurityErrorSchema,
          },
        },
      },
      async (request, reply) => {
        const session = await requireAuthenticatedSession(request);
        if (!options.referencePostsService) {
          throw new AppContractError(503, "INTERNAL_ERROR", "Database is not configured");
        }

        const { items, total } = await options.referencePostsService.list(
          session.userId,
          request.query,
        );
        const totalPages = total === 0 ? 0 : Math.ceil(total / request.query.pageSize);

        return reply.code(200).send({
          items,
          pagination: {
            page: request.query.page,
            pageSize: request.query.pageSize,
            total,
            totalPages,
          },
          requestId: request.id,
        });
      },
    );

    typed.get(
      "/api/reference-posts/:postId",
      {
        schema: {
          tags: ["reference-posts"],
          summary: "Get reference post detail including immutable revision history",
          params: z.object({ postId: UuidSchema }),
          response: {
            200: ReferencePostDetailResponseSchema,
            401: GenericApiErrorSchema,
            403: AuthSecurityErrorSchema,
            404: GenericApiErrorSchema,
          },
        },
      },
      async (request, reply) => {
        const session = await requireAuthenticatedSession(request);
        if (!options.referencePostsService) {
          throw new AppContractError(503, "INTERNAL_ERROR", "Database is not configured");
        }

        const post = await options.referencePostsService.getDetail(
          session.userId,
          request.params.postId,
        );

        return reply.code(200).send({
          requestId: request.id,
          post,
        });
      },
    );

    typed.post(
      "/api/reference-posts",
      {
        schema: {
          tags: ["reference-posts"],
          summary:
            "Manually ingest a reference post (creates revision v1 if body is provided, or missing status if omitted)",
          body: CreateReferencePostRequestSchema,
          response: {
            201: ReferencePostDetailResponseSchema,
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
        if (!options.referencePostsService) {
          throw new AppContractError(503, "INTERNAL_ERROR", "Database is not configured");
        }

        const post = await options.referencePostsService.createManual(session.userId, request.body);
        return reply.code(201).send({
          requestId: request.id,
          post,
        });
      },
    );

    typed.post(
      "/api/reference-posts/:postId/revisions",
      {
        schema: {
          tags: ["reference-posts"],
          summary: "Append an immutable body revision to an existing reference post",
          params: z.object({ postId: UuidSchema }),
          body: CreateReferencePostRevisionRequestSchema,
          response: {
            201: CreateReferencePostRevisionResponseSchema,
            400: GenericApiErrorSchema,
            401: GenericApiErrorSchema,
            403: AuthSecurityErrorSchema,
            404: GenericApiErrorSchema,
          },
        },
      },
      async (request, reply) => {
        const session = await requireMutatingAuth(request);
        if (!options.referencePostsService) {
          throw new AppContractError(503, "INTERNAL_ERROR", "Database is not configured");
        }

        const result = await options.referencePostsService.appendRevision(
          session.userId,
          request.params.postId,
          request.body,
        );

        return reply.code(201).send({
          requestId: request.id,
          post: result.post,
          revision: result.revision,
        });
      },
    );
  });
}
