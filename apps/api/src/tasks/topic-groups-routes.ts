import {
  AuthSecurityErrorSchema,
  BatchCreateTopicGroupRequestSchema,
  BatchCreateTopicGroupResponseSchema,
  GenericApiErrorSchema,
  TopicGroupDetailResponseSchema,
  TopicGroupListResponseSchema,
  UuidSchema,
} from "@work-image/shared";
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import type { AuthGuards } from "../auth/guards.js";
import { AppContractError } from "../errors.js";
import type { TopicGroupsService } from "./topic-groups-service.js";

export interface TopicGroupsRoutesOptions {
  topicGroupsService: TopicGroupsService | null;
  authGuards: AuthGuards;
}

export function registerTopicGroupsRoutes(
  app: FastifyInstance,
  options: TopicGroupsRoutesOptions,
): void {
  const { requireAuthenticatedSession, requireMutatingAuth } = options.authGuards;

  void app.register(async (instance) => {
    const typed = instance.withTypeProvider<ZodTypeProvider>();

    typed.post(
      "/api/topic-groups/batch-create",
      {
        schema: {
          tags: ["tasks"],
          summary:
            "Create isolated multi-account tasks sharing one topicGroupId from a single reference post",
          body: BatchCreateTopicGroupRequestSchema,
          response: {
            201: BatchCreateTopicGroupResponseSchema,
            400: GenericApiErrorSchema,
            401: GenericApiErrorSchema,
            403: AuthSecurityErrorSchema,
            404: GenericApiErrorSchema,
          },
        },
      },
      async (request, reply) => {
        const session = await requireMutatingAuth(request);
        if (!options.topicGroupsService) {
          throw new AppContractError(503, "INTERNAL_ERROR", "Database is not configured");
        }
        const group = await options.topicGroupsService.batchCreate(
          session.userId,
          session.deviceId,
          request.body,
        );
        return reply.code(201).send({
          requestId: request.id,
          group,
        });
      },
    );

    typed.get(
      "/api/topic-groups",
      {
        schema: {
          tags: ["tasks"],
          summary: "List shared-source topic groups with member status counts",
          response: {
            200: TopicGroupListResponseSchema,
            401: GenericApiErrorSchema,
            403: AuthSecurityErrorSchema,
          },
        },
      },
      async (request, reply) => {
        const session = await requireAuthenticatedSession(request);
        if (!options.topicGroupsService) {
          throw new AppContractError(503, "INTERNAL_ERROR", "Database is not configured");
        }
        const items = await options.topicGroupsService.listGroups(session.userId);
        return reply.code(200).send({
          requestId: request.id,
          items,
        });
      },
    );

    typed.get(
      "/api/topic-groups/:topicGroupId",
      {
        schema: {
          tags: ["tasks"],
          summary:
            "Get side-by-side sibling comparison view for a shared-source topic group (tradeRole, openingHook, mainSellingPoint, checks, and similarity warnings)",
          params: z.object({ topicGroupId: UuidSchema }),
          response: {
            200: TopicGroupDetailResponseSchema,
            401: GenericApiErrorSchema,
            403: AuthSecurityErrorSchema,
            404: GenericApiErrorSchema,
          },
        },
      },
      async (request, reply) => {
        const session = await requireAuthenticatedSession(request);
        if (!options.topicGroupsService) {
          throw new AppContractError(503, "INTERNAL_ERROR", "Database is not configured");
        }
        const group = await options.topicGroupsService.getGroupDetail(
          session.userId,
          request.params.topicGroupId,
        );
        return reply.code(200).send({
          requestId: request.id,
          group,
        });
      },
    );
  });
}
