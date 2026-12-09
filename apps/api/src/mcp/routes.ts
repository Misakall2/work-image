import {
  AuthSecurityErrorSchema,
  BindMcpButtonRequestSchema,
  BindMcpButtonResponseSchema,
  ButtonKeySchema,
  CreateMcpConnectionRequestSchema,
  DiscoverMcpToolsResponseSchema,
  GenericApiErrorSchema,
  ListToolInvocationLogsResponseSchema,
  McpDryRunRequestSchema,
  McpDryRunResponseSchema,
  RunTaskMcpRequestSchema,
  RunTaskMcpResponseSchema,
  ToolConnectionListResponseSchema,
  ToolConnectionResponseSchema,
  UuidSchema,
} from "@work-image/shared";
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import type { AuthGuards } from "../auth/guards.js";
import { AppContractError } from "../errors.js";
import type { McpService } from "./service.js";

export interface McpRoutesOptions {
  mcpService: McpService | null;
  authGuards: AuthGuards;
}

export function registerMcpRoutes(app: FastifyInstance, options: McpRoutesOptions): void {
  const { requireAuthenticatedSession, requireMutatingAuth } = options.authGuards;

  void app.register(async (instance) => {
    const typed = instance.withTypeProvider<ZodTypeProvider>();

    typed.post(
      "/api/mcp/connections",
      {
        schema: {
          tags: ["mcp"],
          summary:
            "Create a remote MCP tool connection with AES-256-GCM encrypted credentials and Host Allowlist / SSRF check",
          body: CreateMcpConnectionRequestSchema,
          response: {
            201: ToolConnectionResponseSchema,
            400: GenericApiErrorSchema,
            401: GenericApiErrorSchema,
            403: AuthSecurityErrorSchema,
          },
        },
      },
      async (request, reply) => {
        const session = await requireMutatingAuth(request);
        if (!options.mcpService) {
          throw new AppContractError(503, "INTERNAL_ERROR", "Database is not configured");
        }
        const connection = await options.mcpService.createConnection(session.userId, request.body);
        return reply.code(201).send({
          requestId: request.id,
          connection,
        });
      },
    );

    typed.get(
      "/api/mcp/connections",
      {
        schema: {
          tags: ["mcp"],
          summary: "List remote MCP connections (never returns plaintext or encrypted credentials)",
          response: {
            200: ToolConnectionListResponseSchema,
            401: GenericApiErrorSchema,
            403: AuthSecurityErrorSchema,
          },
        },
      },
      async (request, reply) => {
        const session = await requireAuthenticatedSession(request);
        if (!options.mcpService) {
          throw new AppContractError(503, "INTERNAL_ERROR", "Database is not configured");
        }
        const items = await options.mcpService.listConnections(session.userId);
        return reply.code(200).send({
          requestId: request.id,
          items,
        });
      },
    );

    typed.post(
      "/api/mcp/connections/:connectionId/discover",
      {
        schema: {
          tags: ["mcp"],
          summary:
            "Discover remote MCP tools, compute canonical contract hashes, and auto-pause drifted button bindings",
          params: z.object({ connectionId: UuidSchema }),
          response: {
            200: DiscoverMcpToolsResponseSchema,
            401: GenericApiErrorSchema,
            403: AuthSecurityErrorSchema,
            404: GenericApiErrorSchema,
            502: GenericApiErrorSchema,
          },
        },
      },
      async (request, reply) => {
        const session = await requireMutatingAuth(request);
        if (!options.mcpService) {
          throw new AppContractError(503, "INTERNAL_ERROR", "Database is not configured");
        }
        const result = await options.mcpService.discoverTools(
          session.userId,
          request.params.connectionId,
        );
        return reply.code(200).send({
          requestId: request.id,
          ...result,
        });
      },
    );

    typed.post(
      "/api/mcp/connections/:connectionId/dry-run",
      {
        schema: {
          tags: ["mcp"],
          summary:
            "Dry-run an MCP tool with minimal field mapping and strict output Zod schema validation (never mutates task drafts)",
          params: z.object({ connectionId: UuidSchema }),
          body: McpDryRunRequestSchema,
          response: {
            200: McpDryRunResponseSchema,
            400: GenericApiErrorSchema,
            401: GenericApiErrorSchema,
            403: AuthSecurityErrorSchema,
            404: GenericApiErrorSchema,
          },
        },
      },
      async (request, reply) => {
        const session = await requireMutatingAuth(request);
        if (!options.mcpService) {
          throw new AppContractError(503, "INTERNAL_ERROR", "Database is not configured");
        }
        const result = await options.mcpService.dryRunTool(
          session.userId,
          request.params.connectionId,
          request.body,
        );
        return reply.code(200).send({
          requestId: request.id,
          ...result,
        });
      },
    );

    typed.put(
      "/api/button-bindings/:buttonKey/mcp",
      {
        schema: {
          tags: ["mcp"],
          summary:
            "Bind an allowlisted & contract-verified MCP tool to a business button with minimal field mapping",
          params: z.object({ buttonKey: ButtonKeySchema }),
          body: BindMcpButtonRequestSchema,
          response: {
            200: BindMcpButtonResponseSchema,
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
        if (!options.mcpService) {
          throw new AppContractError(503, "INTERNAL_ERROR", "Database is not configured");
        }
        const result = await options.mcpService.bindMcpButton(
          session.userId,
          request.params.buttonKey,
          request.body,
        );
        return reply.code(200).send({
          requestId: request.id,
          ...result,
        });
      },
    );

    typed.post(
      "/api/tasks/:taskId/mcp/run",
      {
        schema: {
          tags: ["mcp"],
          summary:
            "Invoke bound MCP tool on a task, saving check_runs(mcp) on success and preserving draft & builtin checks on any error",
          params: z.object({ taskId: UuidSchema }),
          body: RunTaskMcpRequestSchema.default({}),
          response: {
            200: RunTaskMcpResponseSchema,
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
        if (!options.mcpService) {
          throw new AppContractError(503, "INTERNAL_ERROR", "Database is not configured");
        }
        const result = await options.mcpService.runMcpOnTask(
          session.userId,
          request.params.taskId,
          request.body,
        );
        return reply.code(200).send({
          requestId: request.id,
          ...result,
        });
      },
    );

    typed.get(
      "/api/mcp/logs",
      {
        schema: {
          tags: ["mcp"],
          summary: "List sanitized MCP tool invocation audit logs (zero secret or raw body leakage)",
          response: {
            200: ListToolInvocationLogsResponseSchema,
            401: GenericApiErrorSchema,
            403: AuthSecurityErrorSchema,
          },
        },
      },
      async (request, reply) => {
        const session = await requireAuthenticatedSession(request);
        if (!options.mcpService) {
          throw new AppContractError(503, "INTERNAL_ERROR", "Database is not configured");
        }
        const items = await options.mcpService.listLogs(session.userId);
        return reply.code(200).send({
          requestId: request.id,
          items,
        });
      },
    );
  });
}
