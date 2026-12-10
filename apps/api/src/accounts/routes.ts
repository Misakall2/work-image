import {
  AccountImportCommitResponseSchema,
  AccountImportPreviewResponseSchema,
  AccountImportRequestSchema,
  AccountListResponseSchema,
  AccountResponseSchema,
  AccountsSummaryResponseSchema,
  AuthSecurityErrorSchema,
  CreateAccountRequestSchema,
  GenericApiErrorSchema,
  ListAccountsQuerySchema,
  ProfileBackfillRequestSchema,
  ProfileBackfillResponseSchema,
  UpdateAccountRequestSchema,
  UpdatePostingListRequestSchema,
  UpdatePostingListResponseSchema,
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
          summary:
            "List operator accounts with platform, profile-bind status, posting-list, and keyword filters",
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
      "/api/accounts/summary",
      {
        schema: {
          tags: ["accounts"],
          summary: "Get company account totals (total, bound, pending_profile, myPostingCount)",
          response: {
            200: AccountsSummaryResponseSchema,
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

        const summary = await options.accountsService.getSummary(session.userId);
        return reply.code(200).send({
          requestId: request.id,
          summary,
        });
      },
    );

    typed.post(
      "/api/accounts/import/preview",
      {
        schema: {
          tags: ["accounts"],
          summary:
            "Preview Excel (.xlsx) / CSV batch account import (text-only account codes & exact profile match)",
          body: AccountImportRequestSchema,
          response: {
            200: AccountImportPreviewResponseSchema,
            400: GenericApiErrorSchema,
            401: GenericApiErrorSchema,
            403: AuthSecurityErrorSchema,
          },
        },
      },
      async (request, reply) => {
        const session = await requireMutatingAuth(request);
        if (!options.accountsService) {
          throw new AppContractError(503, "INTERNAL_ERROR", "Database is not configured");
        }

        const result = await options.accountsService.previewImport(session.userId, request.body);
        return reply.code(200).send({
          requestId: request.id,
          ...result,
        });
      },
    );

    typed.post(
      "/api/accounts/import/commit",
      {
        schema: {
          tags: ["accounts"],
          summary:
            "Commit Excel (.xlsx) / CSV batch account import idempotently while preserving posting-list flags",
          body: AccountImportRequestSchema,
          response: {
            200: AccountImportCommitResponseSchema,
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

        const result = await options.accountsService.commitImport(session.userId, request.body);
        return reply.code(200).send({
          requestId: request.id,
          ...result,
        });
      },
    );

    typed.post(
      "/api/accounts/profile-backfill/preview",
      {
        schema: {
          tags: ["accounts"],
          summary:
            "Preview centralized profile URL backfill lines and detect URL ownership conflicts",
          body: ProfileBackfillRequestSchema,
          response: {
            200: ProfileBackfillResponseSchema,
            400: GenericApiErrorSchema,
            401: GenericApiErrorSchema,
            403: AuthSecurityErrorSchema,
          },
        },
      },
      async (request, reply) => {
        const session = await requireMutatingAuth(request);
        if (!options.accountsService) {
          throw new AppContractError(503, "INTERNAL_ERROR", "Database is not configured");
        }

        const result = await options.accountsService.previewProfileBackfill(
          session.userId,
          request.body,
        );
        return reply.code(200).send({
          requestId: request.id,
          ...result,
        });
      },
    );

    typed.post(
      "/api/accounts/profile-backfill/commit",
      {
        schema: {
          tags: ["accounts"],
          summary:
            "Commit centralized profile URL backfill for non-conflicting accounts and return row results",
          body: ProfileBackfillRequestSchema,
          response: {
            200: ProfileBackfillResponseSchema,
            400: GenericApiErrorSchema,
            401: GenericApiErrorSchema,
            403: AuthSecurityErrorSchema,
          },
        },
      },
      async (request, reply) => {
        const session = await requireMutatingAuth(request);
        if (!options.accountsService) {
          throw new AppContractError(503, "INTERNAL_ERROR", "Database is not configured");
        }

        const result = await options.accountsService.commitProfileBackfill(
          session.userId,
          request.body,
        );
        return reply.code(200).send({
          requestId: request.id,
          ...result,
        });
      },
    );

    typed.patch(
      "/api/accounts/posting-list",
      {
        schema: {
          tags: ["accounts"],
          summary: "Batch update operator's default fixed posting account list (isMyPostingAccount)",
          body: UpdatePostingListRequestSchema,
          response: {
            200: UpdatePostingListResponseSchema,
            400: GenericApiErrorSchema,
            401: GenericApiErrorSchema,
            403: AuthSecurityErrorSchema,
            404: GenericApiErrorSchema,
          },
        },
      },
      async (request, reply) => {
        const session = await requireMutatingAuth(request);
        if (!options.accountsService) {
          throw new AppContractError(503, "INTERNAL_ERROR", "Database is not configured");
        }

        const result = await options.accountsService.updatePostingList(
          session.userId,
          request.body,
        );
        return reply.code(200).send({
          requestId: request.id,
          ...result,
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
