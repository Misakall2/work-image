import {
  AuthSecurityErrorSchema,
  CreateTemplateRequestSchema,
  CreateTemplateVersionRequestSchema,
  CreateTemplateVersionResponseSchema,
  GenericApiErrorSchema,
  ListTemplatesQuerySchema,
  TemplateDetailResponseSchema,
  TemplateListResponseSchema,
  UpdateTemplateRequestSchema,
  UuidSchema,
} from "@work-image/shared";
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import type { AuthGuards } from "../auth/guards.js";
import { AppContractError } from "../errors.js";
import type { TemplatesService } from "./service.js";

export interface TemplatesRoutesOptions {
  templatesService: TemplatesService | null;
  authGuards: AuthGuards;
}

export function registerTemplatesRoutes(
  app: FastifyInstance,
  options: TemplatesRoutesOptions,
): void {
  const { requireAuthenticatedSession, requireMutatingAuth } = options.authGuards;

  void app.register(async (instance) => {
    const typed = instance.withTypeProvider<ZodTypeProvider>();

    typed.get(
      "/api/templates",
      {
        schema: {
          tags: ["templates"],
          summary: "List templates owned by current operator with optional kind and account filters",
          querystring: ListTemplatesQuerySchema,
          response: {
            200: TemplateListResponseSchema,
            401: GenericApiErrorSchema,
            403: AuthSecurityErrorSchema,
          },
        },
      },
      async (request, reply) => {
        const session = await requireAuthenticatedSession(request);
        if (!options.templatesService) {
          throw new AppContractError(503, "INTERNAL_ERROR", "Database is not configured");
        }

        const { items, total } = await options.templatesService.list(session.userId, request.query);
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
      "/api/templates/:templateId",
      {
        schema: {
          tags: ["templates"],
          summary: "Get template detail including all immutable versions",
          params: z.object({ templateId: UuidSchema }),
          response: {
            200: TemplateDetailResponseSchema,
            401: GenericApiErrorSchema,
            403: AuthSecurityErrorSchema,
            404: GenericApiErrorSchema,
          },
        },
      },
      async (request, reply) => {
        const session = await requireAuthenticatedSession(request);
        if (!options.templatesService) {
          throw new AppContractError(503, "INTERNAL_ERROR", "Database is not configured");
        }

        const template = await options.templatesService.getDetail(
          session.userId,
          request.params.templateId,
        );
        return reply.code(200).send({
          requestId: request.id,
          template,
        });
      },
    );

    typed.post(
      "/api/templates",
      {
        schema: {
          tags: ["templates"],
          summary: "Create a template and its initial immutable v1 version",
          body: CreateTemplateRequestSchema,
          response: {
            201: TemplateDetailResponseSchema,
            400: GenericApiErrorSchema,
            401: GenericApiErrorSchema,
            403: AuthSecurityErrorSchema,
            404: GenericApiErrorSchema,
          },
        },
      },
      async (request, reply) => {
        const session = await requireMutatingAuth(request);
        if (!options.templatesService) {
          throw new AppContractError(503, "INTERNAL_ERROR", "Database is not configured");
        }

        const template = await options.templatesService.create(session.userId, request.body);
        return reply.code(201).send({
          requestId: request.id,
          template,
        });
      },
    );

    typed.patch(
      "/api/templates/:templateId",
      {
        schema: {
          tags: ["templates"],
          summary: "Update template name, global scope, or bound account list (does not mutate versions)",
          params: z.object({ templateId: UuidSchema }),
          body: UpdateTemplateRequestSchema,
          response: {
            200: TemplateDetailResponseSchema,
            400: GenericApiErrorSchema,
            401: GenericApiErrorSchema,
            403: AuthSecurityErrorSchema,
            404: GenericApiErrorSchema,
          },
        },
      },
      async (request, reply) => {
        const session = await requireMutatingAuth(request);
        if (!options.templatesService) {
          throw new AppContractError(503, "INTERNAL_ERROR", "Database is not configured");
        }

        const template = await options.templatesService.updateMeta(
          session.userId,
          request.params.templateId,
          request.body,
        );
        return reply.code(200).send({
          requestId: request.id,
          template,
        });
      },
    );

    typed.post(
      "/api/templates/:templateId/versions",
      {
        schema: {
          tags: ["templates"],
          summary: "Append a new immutable template version (versionNo + 1)",
          params: z.object({ templateId: UuidSchema }),
          body: CreateTemplateVersionRequestSchema,
          response: {
            201: CreateTemplateVersionResponseSchema,
            400: GenericApiErrorSchema,
            401: GenericApiErrorSchema,
            403: AuthSecurityErrorSchema,
            404: GenericApiErrorSchema,
          },
        },
      },
      async (request, reply) => {
        const session = await requireMutatingAuth(request);
        if (!options.templatesService) {
          throw new AppContractError(503, "INTERNAL_ERROR", "Database is not configured");
        }

        const result = await options.templatesService.appendVersion(
          session.userId,
          request.params.templateId,
          request.body,
        );
        return reply.code(201).send({
          requestId: request.id,
          template: result.template,
          version: result.version,
        });
      },
    );
  });
}
