import {
  AuthSecurityErrorSchema,
  CloneTaskToAccountRequestSchema,
  CreateTaskCopyVersionRequestSchema,
  CreateTaskCopyVersionResponseSchema,
  CreateTaskRequestSchema,
  DeleteTaskResponseSchema,
  DraftRevisionConflictErrorSchema,
  GenericApiErrorSchema,
  ListTasksQuerySchema,
  SaveTaskDraftRequestSchema,
  SaveTaskDraftResponseSchema,
  TaskDetailResponseSchema,
  TaskListResponseSchema,
  UpdateTaskBriefRequestSchema,
  UuidSchema,
} from "@work-image/shared";
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import type { AuthGuards } from "../auth/guards.js";
import { AppContractError } from "../errors.js";
import type { TasksService } from "./service.js";

export interface TasksRoutesOptions {
  tasksService: TasksService | null;
  authGuards: AuthGuards;
}

export function registerTasksRoutes(app: FastifyInstance, options: TasksRoutesOptions): void {
  const { requireAuthenticatedSession, requireMutatingAuth } = options.authGuards;

  void app.register(async (instance) => {
    const typed = instance.withTypeProvider<ZodTypeProvider>();

    typed.get(
      "/api/tasks",
      {
        schema: {
          tags: ["tasks"],
          summary: "List active tasks owned by current operator",
          querystring: ListTasksQuerySchema,
          response: {
            200: TaskListResponseSchema,
            401: GenericApiErrorSchema,
            403: AuthSecurityErrorSchema,
          },
        },
      },
      async (request, reply) => {
        const session = await requireAuthenticatedSession(request);
        if (!options.tasksService) {
          throw new AppContractError(503, "INTERNAL_ERROR", "Database is not configured");
        }

        const { items, total } = await options.tasksService.list(session.userId, request.query);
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
      "/api/tasks/:taskId",
      {
        schema: {
          tags: ["tasks"],
          summary:
            "Get task detail including account snapshot, locked reference revision, current draft, and copy version history",
          params: z.object({ taskId: UuidSchema }),
          response: {
            200: TaskDetailResponseSchema,
            401: GenericApiErrorSchema,
            403: AuthSecurityErrorSchema,
            404: GenericApiErrorSchema,
          },
        },
      },
      async (request, reply) => {
        const session = await requireAuthenticatedSession(request);
        if (!options.tasksService) {
          throw new AppContractError(503, "INTERNAL_ERROR", "Database is not configured");
        }

        const task = await options.tasksService.getDetail(session.userId, request.params.taskId);
        return reply.code(200).send({
          requestId: request.id,
          task,
        });
      },
    );

    typed.post(
      "/api/tasks",
      {
        schema: {
          tags: ["tasks"],
          summary:
            "Create a task for an owned account (supports cross-account/cross-platform reference post reuse)",
          body: CreateTaskRequestSchema,
          response: {
            201: TaskDetailResponseSchema,
            400: GenericApiErrorSchema,
            401: GenericApiErrorSchema,
            403: AuthSecurityErrorSchema,
            404: GenericApiErrorSchema,
          },
        },
      },
      async (request, reply) => {
        const session = await requireMutatingAuth(request);
        if (!options.tasksService) {
          throw new AppContractError(503, "INTERNAL_ERROR", "Database is not configured");
        }

        const task = await options.tasksService.create(
          session.userId,
          session.deviceId,
          request.body,
        );
        return reply.code(201).send({
          requestId: request.id,
          task,
        });
      },
    );

    typed.patch(
      "/api/tasks/:taskId",
      {
        schema: {
          tags: ["tasks"],
          summary: "Update task briefing fields or explicitly refresh account profile snapshot",
          params: z.object({ taskId: UuidSchema }),
          body: UpdateTaskBriefRequestSchema,
          response: {
            200: TaskDetailResponseSchema,
            400: GenericApiErrorSchema,
            401: GenericApiErrorSchema,
            403: AuthSecurityErrorSchema,
            404: GenericApiErrorSchema,
          },
        },
      },
      async (request, reply) => {
        const session = await requireMutatingAuth(request);
        if (!options.tasksService) {
          throw new AppContractError(503, "INTERNAL_ERROR", "Database is not configured");
        }

        const task = await options.tasksService.updateBrief(
          session.userId,
          request.params.taskId,
          request.body,
        );
        return reply.code(200).send({
          requestId: request.id,
          task,
        });
      },
    );

    typed.put(
      "/api/tasks/:taskId/draft",
      {
        schema: {
          tags: ["tasks"],
          summary:
            "Save task copy draft with optimistic locking (returns 409 DRAFT_REVISION_CONFLICT and persists conflict_backup on stale revision)",
          params: z.object({ taskId: UuidSchema }),
          body: SaveTaskDraftRequestSchema,
          response: {
            200: SaveTaskDraftResponseSchema,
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
        if (!options.tasksService) {
          throw new AppContractError(503, "INTERNAL_ERROR", "Database is not configured");
        }

        const saved = await options.tasksService.saveDraft(
          session.userId,
          session.deviceId,
          request.params.taskId,
          request.body,
        );
        return reply.code(200).send({
          requestId: request.id,
          taskWorkStatus: saved.taskWorkStatus,
          draft: saved.draft,
        });
      },
    );

    typed.post(
      "/api/tasks/:taskId/versions",
      {
        schema: {
          tags: ["tasks"],
          summary: "Create an immutable manual checkpoint copy version from the current draft",
          params: z.object({ taskId: UuidSchema }),
          body: CreateTaskCopyVersionRequestSchema,
          response: {
            201: CreateTaskCopyVersionResponseSchema,
            400: GenericApiErrorSchema,
            401: GenericApiErrorSchema,
            403: AuthSecurityErrorSchema,
            404: GenericApiErrorSchema,
          },
        },
      },
      async (request, reply) => {
        const session = await requireMutatingAuth(request);
        if (!options.tasksService) {
          throw new AppContractError(503, "INTERNAL_ERROR", "Database is not configured");
        }

        const result = await options.tasksService.createCopyVersion(
          session.userId,
          session.deviceId,
          request.params.taskId,
          request.body,
        );
        return reply.code(201).send({
          requestId: request.id,
          version: result.version,
          versions: result.versions,
        });
      },
    );

    typed.post(
      "/api/tasks/:taskId/clone",
      {
        schema: {
          tags: ["tasks"],
          summary:
            "Clone topic & reference linkage to another owned account with fresh account snapshot and empty draft",
          params: z.object({ taskId: UuidSchema }),
          body: CloneTaskToAccountRequestSchema,
          response: {
            201: TaskDetailResponseSchema,
            400: GenericApiErrorSchema,
            401: GenericApiErrorSchema,
            403: AuthSecurityErrorSchema,
            404: GenericApiErrorSchema,
          },
        },
      },
      async (request, reply) => {
        const session = await requireMutatingAuth(request);
        if (!options.tasksService) {
          throw new AppContractError(503, "INTERNAL_ERROR", "Database is not configured");
        }

        const cloned = await options.tasksService.cloneToAccount(
          session.userId,
          session.deviceId,
          request.params.taskId,
          request.body,
        );
        return reply.code(201).send({
          requestId: request.id,
          task: cloned,
        });
      },
    );

    typed.delete(
      "/api/tasks/:taskId",
      {
        schema: {
          tags: ["tasks"],
          summary: "Soft-delete a task (30-day retention per spec)",
          params: z.object({ taskId: UuidSchema }),
          response: {
            200: DeleteTaskResponseSchema,
            401: GenericApiErrorSchema,
            403: AuthSecurityErrorSchema,
            404: GenericApiErrorSchema,
          },
        },
      },
      async (request, reply) => {
        const session = await requireMutatingAuth(request);
        if (!options.tasksService) {
          throw new AppContractError(503, "INTERNAL_ERROR", "Database is not configured");
        }

        const deleted = await options.tasksService.softDelete(
          session.userId,
          request.params.taskId,
        );
        return reply.code(200).send({
          requestId: request.id,
          taskId: deleted.taskId,
          deletedAt: deleted.deletedAt,
        });
      },
    );
  });
}
