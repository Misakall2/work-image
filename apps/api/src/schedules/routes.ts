import {
  AuthSecurityErrorSchema,
  DailyScheduleBoardResponseSchema,
  DailyScheduleEventListResponseSchema,
  DailyScheduleMutationResponseSchema,
  GenericApiErrorSchema,
  GetDailySchedulesQuerySchema,
  ListDailyScheduleEventsQuerySchema,
  ScheduleConflictErrorSchema,
  ScheduleStatusChangeRequestSchema,
  UpsertDailyScheduleRequestSchema,
  UuidSchema,
} from "@work-image/shared";
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import type { AuthGuards } from "../auth/guards.js";
import { AppContractError } from "../errors.js";
import type { DailySchedulesService } from "./service.js";

export interface SchedulesRoutesOptions {
  dailySchedulesService: DailySchedulesService | null;
  authGuards: AuthGuards;
}

export function registerSchedulesRoutes(
  app: FastifyInstance,
  options: SchedulesRoutesOptions,
): void {
  const { requireAuthenticatedSession, requireMutatingAuth } = options.authGuards;

  void app.register(async (instance) => {
    const typed = instance.withTypeProvider<ZodTypeProvider>();

    typed.get(
      "/api/schedules/daily",
      {
        schema: {
          tags: ["schedules"],
          summary:
            "Get daily posting schedule board for a Beijing date (fixed posting list + temp-added + carry-over candidates)",
          querystring: GetDailySchedulesQuerySchema,
          response: {
            200: DailyScheduleBoardResponseSchema,
            401: GenericApiErrorSchema,
            403: AuthSecurityErrorSchema,
          },
        },
      },
      async (request, reply) => {
        const session = await requireAuthenticatedSession(request);
        if (!options.dailySchedulesService) {
          throw new AppContractError(503, "INTERNAL_ERROR", "Database is not configured");
        }
        const board = await options.dailySchedulesService.getDailyBoard(
          session,
          request.query.date,
        );
        return reply.code(200).send({
          requestId: request.id,
          ...board,
        });
      },
    );

    typed.post(
      "/api/schedules/daily",
      {
        schema: {
          tags: ["schedules"],
          summary:
            "Create or explicitly replace a daily schedule (enforces per-account per-day uniqueness, 409 SCHEDULE_CONFLICT & audit log)",
          body: UpsertDailyScheduleRequestSchema,
          response: {
            200: DailyScheduleMutationResponseSchema,
            201: DailyScheduleMutationResponseSchema,
            400: GenericApiErrorSchema,
            401: GenericApiErrorSchema,
            403: z.union([AuthSecurityErrorSchema, GenericApiErrorSchema]),
            404: GenericApiErrorSchema,
            409: z.union([ScheduleConflictErrorSchema, GenericApiErrorSchema]),
          },
        },
      },
      async (request, reply) => {
        const session = await requireMutatingAuth(request);
        if (!options.dailySchedulesService) {
          throw new AppContractError(503, "INTERNAL_ERROR", "Database is not configured");
        }
        const result = await options.dailySchedulesService.upsertDailySchedule(
          session,
          request.body,
        );
        return reply.code(result.action === "created" ? 201 : 200).send({
          requestId: request.id,
          action: result.action,
          schedule: result.schedule,
          replacedTaskId: result.replacedTaskId,
        });
      },
    );

    typed.post(
      "/api/schedules/:scheduleId/pause",
      {
        schema: {
          tags: ["schedules"],
          summary: "Temporarily pause an account's posting schedule for that date only",
          params: z.object({ scheduleId: UuidSchema }),
          body: ScheduleStatusChangeRequestSchema.optional(),
          response: {
            200: DailyScheduleMutationResponseSchema,
            401: GenericApiErrorSchema,
            403: z.union([AuthSecurityErrorSchema, GenericApiErrorSchema]),
            404: GenericApiErrorSchema,
            409: z.union([ScheduleConflictErrorSchema, GenericApiErrorSchema]),
          },
        },
      },
      async (request, reply) => {
        const session = await requireMutatingAuth(request);
        if (!options.dailySchedulesService) {
          throw new AppContractError(503, "INTERNAL_ERROR", "Database is not configured");
        }
        const result = await options.dailySchedulesService.changeScheduleStatus(
          session,
          request.params.scheduleId,
          "paused",
          request.body ?? {},
        );
        return reply.code(200).send({
          requestId: request.id,
          action: result.action,
          schedule: result.schedule,
          replacedTaskId: null,
        });
      },
    );

    typed.post(
      "/api/schedules/:scheduleId/resume",
      {
        schema: {
          tags: ["schedules"],
          summary: "Resume a paused daily schedule back to planned",
          params: z.object({ scheduleId: UuidSchema }),
          body: ScheduleStatusChangeRequestSchema.optional(),
          response: {
            200: DailyScheduleMutationResponseSchema,
            401: GenericApiErrorSchema,
            403: z.union([AuthSecurityErrorSchema, GenericApiErrorSchema]),
            404: GenericApiErrorSchema,
            409: z.union([ScheduleConflictErrorSchema, GenericApiErrorSchema]),
          },
        },
      },
      async (request, reply) => {
        const session = await requireMutatingAuth(request);
        if (!options.dailySchedulesService) {
          throw new AppContractError(503, "INTERNAL_ERROR", "Database is not configured");
        }
        const result = await options.dailySchedulesService.changeScheduleStatus(
          session,
          request.params.scheduleId,
          "resumed",
          request.body ?? {},
        );
        return reply.code(200).send({
          requestId: request.id,
          action: result.action,
          schedule: result.schedule,
          replacedTaskId: null,
        });
      },
    );

    typed.get(
      "/api/schedules/events",
      {
        schema: {
          tags: ["schedules"],
          summary: "List immutable daily_schedule_events audit history",
          querystring: ListDailyScheduleEventsQuerySchema,
          response: {
            200: DailyScheduleEventListResponseSchema,
            401: GenericApiErrorSchema,
            403: AuthSecurityErrorSchema,
          },
        },
      },
      async (request, reply) => {
        const session = await requireAuthenticatedSession(request);
        if (!options.dailySchedulesService) {
          throw new AppContractError(503, "INTERNAL_ERROR", "Database is not configured");
        }
        const { items, total } = await options.dailySchedulesService.listEvents(
          session,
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
  });
}
