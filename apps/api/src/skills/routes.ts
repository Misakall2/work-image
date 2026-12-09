import {
  AppendSkillVersionRequestSchema,
  AuthSecurityErrorSchema,
  ButtonBindingListResponseSchema,
  ButtonBindingResponseSchema,
  ButtonKeySchema,
  GenericApiErrorSchema,
  ImportSkillRequestSchema,
  RunTaskSkillRequestSchema,
  RunTaskSkillResponseSchema,
  SkillDetailResponseSchema,
  SkillDryRunRequestSchema,
  SkillDryRunResponseSchema,
  SkillListResponseSchema,
  UpsertSkillButtonBindingRequestSchema,
  UuidSchema,
} from "@work-image/shared";
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import type { AuthGuards } from "../auth/guards.js";
import { AppContractError } from "../errors.js";
import type { SkillsService } from "./service.js";

export interface SkillsRoutesOptions {
  skillsService: SkillsService | null;
  authGuards: AuthGuards;
}

export function registerSkillsRoutes(app: FastifyInstance, options: SkillsRoutesOptions): void {
  const { requireAuthenticatedSession, requireMutatingAuth } = options.authGuards;

  void app.register(async (instance) => {
    const typed = instance.withTypeProvider<ZodTypeProvider>();

    typed.post(
      "/api/skills/import",
      {
        schema: {
          tags: ["skills"],
          summary:
            "Import a declarative Skill with variable schema, step specs, and dependency validation",
          body: ImportSkillRequestSchema,
          response: {
            201: SkillDetailResponseSchema,
            400: GenericApiErrorSchema,
            401: GenericApiErrorSchema,
            403: AuthSecurityErrorSchema,
            404: GenericApiErrorSchema,
          },
        },
      },
      async (request, reply) => {
        const session = await requireMutatingAuth(request);
        if (!options.skillsService) {
          throw new AppContractError(503, "INTERNAL_ERROR", "Database is not configured");
        }
        const { skill, validation } = await options.skillsService.importSkill(
          session.userId,
          request.body,
        );
        return reply.code(201).send({
          requestId: request.id,
          skill,
          validation,
        });
      },
    );

    typed.get(
      "/api/skills",
      {
        schema: {
          tags: ["skills"],
          summary: "List imported Skills with dependency status and button binding state",
          response: {
            200: SkillListResponseSchema,
            401: GenericApiErrorSchema,
            403: AuthSecurityErrorSchema,
          },
        },
      },
      async (request, reply) => {
        const session = await requireAuthenticatedSession(request);
        if (!options.skillsService) {
          throw new AppContractError(503, "INTERNAL_ERROR", "Database is not configured");
        }
        const items = await options.skillsService.listSkills(session.userId);
        return reply.code(200).send({
          requestId: request.id,
          items,
        });
      },
    );

    typed.get(
      "/api/skills/:skillId",
      {
        schema: {
          tags: ["skills"],
          summary: "Get Skill detail including all immutable versions and dependency checks",
          params: z.object({ skillId: UuidSchema }),
          response: {
            200: SkillDetailResponseSchema,
            401: GenericApiErrorSchema,
            403: AuthSecurityErrorSchema,
            404: GenericApiErrorSchema,
          },
        },
      },
      async (request, reply) => {
        const session = await requireAuthenticatedSession(request);
        if (!options.skillsService) {
          throw new AppContractError(503, "INTERNAL_ERROR", "Database is not configured");
        }
        const skill = await options.skillsService.getSkillDetail(
          session.userId,
          request.params.skillId,
        );
        const latest = skill.versions[0]!;
        return reply.code(200).send({
          requestId: request.id,
          skill,
          validation: {
            dependencyStatus: latest.dependencyStatus,
            missingDependencies: latest.missingDependencies,
            detectedPlaceholders: [],
            undeclaredPlaceholders: [],
          },
        });
      },
    );

    typed.post(
      "/api/skills/:skillId/versions",
      {
        schema: {
          tags: ["skills"],
          summary:
            "Append an immutable new Skill version (preserves old tasks' historical versions; auto-disables binding if missing_dep)",
          params: z.object({ skillId: UuidSchema }),
          body: AppendSkillVersionRequestSchema,
          response: {
            201: SkillDetailResponseSchema,
            400: GenericApiErrorSchema,
            401: GenericApiErrorSchema,
            403: AuthSecurityErrorSchema,
            404: GenericApiErrorSchema,
          },
        },
      },
      async (request, reply) => {
        const session = await requireMutatingAuth(request);
        if (!options.skillsService) {
          throw new AppContractError(503, "INTERNAL_ERROR", "Database is not configured");
        }
        const { skill, validation } = await options.skillsService.appendVersion(
          session.userId,
          request.params.skillId,
          request.body,
        );
        return reply.code(201).send({
          requestId: request.id,
          skill,
          validation,
        });
      },
    );

    typed.post(
      "/api/skills/:skillId/dry-run",
      {
        schema: {
          tags: ["skills"],
          summary:
            "Dry-run a Skill against a real task to preview rendered output and missing variables without mutating task drafts",
          params: z.object({ skillId: UuidSchema }),
          body: SkillDryRunRequestSchema,
          response: {
            200: SkillDryRunResponseSchema,
            400: GenericApiErrorSchema,
            401: GenericApiErrorSchema,
            403: AuthSecurityErrorSchema,
            404: GenericApiErrorSchema,
          },
        },
      },
      async (request, reply) => {
        const session = await requireMutatingAuth(request);
        if (!options.skillsService) {
          throw new AppContractError(503, "INTERNAL_ERROR", "Database is not configured");
        }
        const result = await options.skillsService.dryRunSkill(
          session.userId,
          request.params.skillId,
          request.body,
        );
        return reply.code(200).send({
          requestId: request.id,
          ...result,
        });
      },
    );

    typed.get(
      "/api/button-bindings",
      {
        schema: {
          tags: ["skills"],
          summary: "List business button bindings (Skill / MCP) owned by current operator",
          response: {
            200: ButtonBindingListResponseSchema,
            401: GenericApiErrorSchema,
            403: AuthSecurityErrorSchema,
          },
        },
      },
      async (request, reply) => {
        const session = await requireAuthenticatedSession(request);
        if (!options.skillsService) {
          throw new AppContractError(503, "INTERNAL_ERROR", "Database is not configured");
        }
        const items = await options.skillsService.listButtonBindings(session.userId);
        return reply.code(200).send({
          requestId: request.id,
          items,
        });
      },
    );

    typed.put(
      "/api/button-bindings/:buttonKey/skill",
      {
        schema: {
          tags: ["skills"],
          summary:
            "Bind an imported Skill to a business button (blocks enabling if dependencyStatus is missing_dep)",
          params: z.object({ buttonKey: ButtonKeySchema }),
          body: UpsertSkillButtonBindingRequestSchema,
          response: {
            200: ButtonBindingResponseSchema,
            400: GenericApiErrorSchema,
            401: GenericApiErrorSchema,
            403: AuthSecurityErrorSchema,
            404: GenericApiErrorSchema,
          },
        },
      },
      async (request, reply) => {
        const session = await requireMutatingAuth(request);
        if (!options.skillsService) {
          throw new AppContractError(503, "INTERNAL_ERROR", "Database is not configured");
        }
        const binding = await options.skillsService.upsertSkillButtonBinding(
          session.userId,
          request.params.buttonKey,
          request.body,
        );
        return reply.code(200).send({
          requestId: request.id,
          binding,
        });
      },
    );

    typed.post(
      "/api/tasks/:taskId/skills/run",
      {
        schema: {
          tags: ["skills"],
          summary:
            "Execute a button-bound (or explicit) Skill on a task, saving templateVersionId snapshot while preserving existing copy on failure",
          params: z.object({ taskId: UuidSchema }),
          body: RunTaskSkillRequestSchema.default({}),
          response: {
            200: RunTaskSkillResponseSchema,
            400: GenericApiErrorSchema,
            401: GenericApiErrorSchema,
            403: AuthSecurityErrorSchema,
            404: GenericApiErrorSchema,
          },
        },
      },
      async (request, reply) => {
        const session = await requireMutatingAuth(request);
        if (!options.skillsService) {
          throw new AppContractError(503, "INTERNAL_ERROR", "Database is not configured");
        }
        const result = await options.skillsService.runSkillOnTask(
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
  });
}
