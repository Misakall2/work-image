import {
  AccountListResponseSchema,
  AccountResponseSchema,
  AuthSecurityErrorSchema,
  CreateAccountRequestSchema,
  GenericApiErrorSchema,
  ListAccountsQuerySchema,
  UpdateAccountRequestSchema,
  UuidSchema,
} from "@work-image/shared";
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import type { AuthGuards } from "../auth/guards.js";
import { AppContractError } from "../errors.js";
import type { AccountsService } from "./service.js";

export interface AccountsRoutesOptions {
  accountsService: AccountsService | null;
  authGuards: AuthGuards;
}

export function registerAccountsRoutes(
  app: FastifyInstance,
  options: AccountsRoutesOptions,
): void {
  const { requireAuthenticatedSession, requireMutatingAuth } = options.authGuards;

  void app.register(async (instance) => {
    const typed = instance.withTypeProvider<ZodTypeProvider>();

    typed.get(
      "/api/accounts",
      {
        schema: {
          tags: ["accounts"],
          summary: "List operator accounts with platform, posting-list, and keyword filters",
          querystring: ListAccountsQuerySchema,
          response: {
            200: AccountListResponseSchema,
            401: GenericApiErrorSchema,
            403: AuthSecurityErrorSchema,
          },
        },
      },
      async (request, reply) => {
        const session = await requireAuthenticatedSession(request);
        if (!options.accountsService) {
          throw new AppContractError(503, "INTERNAL_ERROR", "Database is not configured");
        }

        const { items, total } = await options.accountsService.list(session.userId, request.query);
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
      "/api/accounts/:accountId",
      {
        schema: {
          tags: ["accounts"],
          summary: "Get single account profile card owned by current operator",
          params: z.object({ accountId: UuidSchema }),
          response: {
            200: AccountResponseSchema,
            401: GenericApiErrorSchema,
            403: AuthSecurityErrorSchema,
            404: GenericApiErrorSchema,
          },
        },
      },
      async (request, reply) => {
        const session = await requireAuthenticatedSession(request);
        if (!options.accountsService) {
          throw new AppContractError(503, "INTERNAL_ERROR", "Database is not configured");
        }

        const account = await options.accountsService.getById(
          session.userId,
          request.params.accountId,
        );
        return reply.code(200).send({
          requestId: request.id,
          account,
        });
      },
    );

    typed.post(
      "/api/accounts",
      {
        schema: {
          tags: ["accounts"],
          summary: "Manually create an account profile card (preserves platformAccountCode as text)",
          body: CreateAccountRequestSchema,
          response: {
            201: AccountResponseSchema,
            400: GenericApiErrorSchema,
            401: GenericApiErrorSchema,
            403: AuthSecurityErrorSchema,
            409: GenericApiErrorSchema,
          },
        },
      },
      async (request, reply) => {
        const session = await requireMutatingAuth(request);
        if (!options.accountsService) {
          throw new AppContractError(503, "INTERNAL_ERROR", "Database is not configured");
        }

        const account = await options.accountsService.create(session.userId, request.body);
        return reply.code(201).send({
          requestId: request.id,
          account,
        });
      },
    );

    typed.patch(
      "/api/accounts/:accountId",
      {
        schema: {
          tags: ["accounts"],
          summary: "Update default profile fields of an account owned by current operator",
          params: z.object({ accountId: UuidSchema }),
          body: UpdateAccountRequestSchema,
          response: {
            200: AccountResponseSchema,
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
        if (!options.accountsService) {
          throw new AppContractError(503, "INTERNAL_ERROR", "Database is not configured");
        }

        const account = await options.accountsService.update(
          session.userId,
          request.params.accountId,
          request.body,
        );
        return reply.code(200).send({
          requestId: request.id,
          account,
        });
      },
    );
  });
}
