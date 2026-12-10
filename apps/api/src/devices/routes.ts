import {
  AuthSecurityErrorSchema,
  BindDeviceRequestSchema,
  BindDeviceResponseSchema,
  CreateDeviceBindTokenResponseSchema,
  CreatePhoneGroupRequestSchema,
  DeletePhoneGroupResponseSchema,
  DeviceAuditLogListResponseSchema,
  DeviceListResponseSchema,
  GenericApiErrorSchema,
  ListDeviceAuditLogsQuerySchema,
  PhoneGroupListResponseSchema,
  PhoneGroupResponseSchema,
  RevokeDeviceRequestSchema,
  RevokeDeviceResponseSchema,
  UpdatePhoneGroupRequestSchema,
  UuidSchema,
} from "@work-image/shared";
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import type { AuthGuards } from "../auth/guards.js";
import type { LoginRateLimiter } from "../auth/rate-limit.js";
import type { AuthConfig, AuthService, AuthenticatedSession } from "../auth/service.js";
import { AppContractError } from "../errors.js";
import type { BindCodeRateLimiter } from "./bind-rate-limit.js";
import type { DevicesService } from "./service.js";

export interface DevicesRoutesOptions {
  devicesService: DevicesService | null;
  authService: AuthService | null;
  authConfig: AuthConfig;
  authGuards: AuthGuards;
  loginRateLimiter: LoginRateLimiter;
  bindCodeRateLimiter: BindCodeRateLimiter;
}

export function registerDevicesRoutes(
  app: FastifyInstance,
  options: DevicesRoutesOptions,
): void {
  const { ensureOriginAllowed, requireAuthenticatedSession, requireMutatingAuth } =
    options.authGuards;

  void app.register(async (instance) => {
    const typed = instance.withTypeProvider<ZodTypeProvider>();

    // -------------------------------------------------------------------------
    // Phone Groups CRUD (Desktop-only mutations, owner-isolated)
    // -------------------------------------------------------------------------
    typed.get(
      "/api/phone-groups",
      {
        schema: {
          tags: ["devices"],
          summary: "List phone groups with assigned accounts and active/revoked device counts",
          response: {
            200: PhoneGroupListResponseSchema,
            401: GenericApiErrorSchema,
            403: AuthSecurityErrorSchema,
          },
        },
      },
      async (request, reply) => {
        const session = await requireAuthenticatedSession(request);
        if (!options.devicesService) {
          throw new AppContractError(503, "INTERNAL_ERROR", "Database is not configured");
        }
        const items = await options.devicesService.listPhoneGroups(session.userId);
        return reply.code(200).send({
          requestId: request.id,
          items,
        });
      },
    );

    typed.post(
      "/api/phone-groups",
      {
        schema: {
          tags: ["devices"],
          summary: "Create a phone group and optionally assign posting accounts (desktop only)",
          body: CreatePhoneGroupRequestSchema,
          response: {
            201: PhoneGroupResponseSchema,
            400: GenericApiErrorSchema,
            401: GenericApiErrorSchema,
            403: z.union([AuthSecurityErrorSchema, GenericApiErrorSchema]),
            404: GenericApiErrorSchema,
            409: GenericApiErrorSchema,
          },
        },
      },
      async (request, reply) => {
        const session = await requireMutatingAuth(request);
        if (!options.devicesService) {
          throw new AppContractError(503, "INTERNAL_ERROR", "Database is not configured");
        }
        const phoneGroup = await options.devicesService.createPhoneGroup(session, request.body);
        return reply.code(201).send({
          requestId: request.id,
          phoneGroup,
        });
      },
    );

    typed.patch(
      "/api/phone-groups/:phoneGroupId",
      {
        schema: {
          tags: ["devices"],
          summary: "Update phone group metadata and assigned accounts (desktop only)",
          params: z.object({ phoneGroupId: UuidSchema }),
          body: UpdatePhoneGroupRequestSchema,
          response: {
            200: PhoneGroupResponseSchema,
            400: GenericApiErrorSchema,
            401: GenericApiErrorSchema,
            403: z.union([AuthSecurityErrorSchema, GenericApiErrorSchema]),
            404: GenericApiErrorSchema,
            409: GenericApiErrorSchema,
          },
        },
      },
      async (request, reply) => {
        const session = await requireMutatingAuth(request);
        if (!options.devicesService) {
          throw new AppContractError(503, "INTERNAL_ERROR", "Database is not configured");
        }
        const phoneGroup = await options.devicesService.updatePhoneGroup(
          session,
          request.params.phoneGroupId,
          request.body,
        );
        return reply.code(200).send({
          requestId: request.id,
          phoneGroup,
        });
      },
    );

    typed.delete(
      "/api/phone-groups/:phoneGroupId",
      {
        schema: {
          tags: ["devices"],
          summary: "Delete an unreferenced phone group (desktop only)",
          params: z.object({ phoneGroupId: UuidSchema }),
          response: {
            200: DeletePhoneGroupResponseSchema,
            401: GenericApiErrorSchema,
            403: z.union([AuthSecurityErrorSchema, GenericApiErrorSchema]),
            404: GenericApiErrorSchema,
            409: GenericApiErrorSchema,
          },
        },
      },
      async (request, reply) => {
        const session = await requireMutatingAuth(request);
        if (!options.devicesService) {
          throw new AppContractError(503, "INTERNAL_ERROR", "Database is not configured");
        }
        const deletedId = await options.devicesService.deletePhoneGroup(
          session,
          request.params.phoneGroupId,
        );
        return reply.code(200).send({
          requestId: request.id,
          deletedId,
        });
      },
    );

    // -------------------------------------------------------------------------
    // Single-Use Bind Token Issuance & Atomic Mobile Device Binding (Spec §2.2)
    // -------------------------------------------------------------------------
    typed.post(
      "/api/phone-groups/:phoneGroupId/bind-tokens",
      {
        schema: {
          tags: ["devices"],
          summary:
            "Issue a 10-minute single-use >=128-bit mobile bind token (hash-only DB storage, desktop only)",
          params: z.object({ phoneGroupId: UuidSchema }),
          response: {
            201: CreateDeviceBindTokenResponseSchema,
            401: GenericApiErrorSchema,
            403: z.union([AuthSecurityErrorSchema, GenericApiErrorSchema]),
            404: GenericApiErrorSchema,
          },
        },
      },
      async (request, reply) => {
        const session = await requireMutatingAuth(request);
        if (!options.devicesService) {
          throw new AppContractError(503, "INTERNAL_ERROR", "Database is not configured");
        }
        const issued = await options.devicesService.issueBindToken(
          session,
          request.params.phoneGroupId,
        );
        return reply.code(201).send({
          requestId: request.id,
          bindTokenId: issued.bindTokenId,
          phoneGroupId: issued.phoneGroupId,
          phoneGroupName: issued.phoneGroupName,
          bindCode: issued.bindCode,
          bindUrlPath: issued.bindUrlPath,
          expiresAt: issued.expiresAt.toISOString(),
          ttlSeconds: issued.ttlSeconds,
        });
      },
    );

    typed.post(
      "/api/devices/bind",
      {
        schema: {
          tags: ["devices"],
          summary:
            "Consume a single-use bind token atomically (SELECT ... FOR UPDATE), bind/rebind mobile device, write audit log & rotate session",
          body: BindDeviceRequestSchema,
          response: {
            200: BindDeviceResponseSchema,
            400: GenericApiErrorSchema,
            401: GenericApiErrorSchema,
            403: z.union([AuthSecurityErrorSchema, GenericApiErrorSchema]),
            404: GenericApiErrorSchema,
            409: GenericApiErrorSchema,
            429: GenericApiErrorSchema,
          },
        },
      },
      async (request, reply) => {
        ensureOriginAllowed(request);

        if (!options.devicesService || !options.authService) {
          throw new AppContractError(503, "INTERNAL_ERROR", "Database is not configured");
        }

        const clientIp = request.ip || "unknown";
        const bindRateDecision = options.bindCodeRateLimiter.consume(clientIp);
        if (!bindRateDecision.allowed) {
          reply.header("retry-after", String(bindRateDecision.retryAfterSeconds));
          throw new AppContractError(
            429,
            "RATE_LIMITED",
            `Too many device bind attempts from this IP. Retry after ${bindRateDecision.retryAfterSeconds} seconds.`,
          );
        }

        const { username, password } = request.body;
        let existingSession: AuthenticatedSession | null = null;
        if (username && password) {
          const loginRateDecision = options.loginRateLimiter.check(clientIp, username);
          if (!loginRateDecision.allowed) {
            reply.header("retry-after", String(loginRateDecision.retryAfterSeconds));
            throw new AppContractError(
              429,
              "RATE_LIMITED",
              `Too many failed login attempts. Retry after ${loginRateDecision.retryAfterSeconds} seconds.`,
            );
          }
        } else {
          const rawCookie = request.cookies?.[options.authConfig.cookieName];
          if (rawCookie) {
            existingSession = await options.authService.authenticateSession(rawCookie);
          }
        }

        try {
          const bound = await options.devicesService.bindMobileDevice({
            input: request.body,
            existingSession,
            ipAddress: clientIp,
            userAgent:
              typeof request.headers["user-agent"] === "string"
                ? request.headers["user-agent"]
                : undefined,
          });

          if (username && password) {
            options.loginRateLimiter.recordSuccess(clientIp, username);
          }

          reply.setCookie(options.authConfig.cookieName, bound.sessionToken, {
            httpOnly: true,
            secure: options.authConfig.cookieSecure,
            sameSite: "lax",
            path: "/",
            expires: bound.session.expiresAt,
          });

          return reply.code(200).send({
            requestId: request.id,
            user: {
              id: bound.session.userId,
              username: bound.session.username,
            },
            device: {
              id: bound.session.deviceId,
              deviceType: bound.session.deviceType,
              deviceName: bound.session.deviceName,
              phoneGroupId: bound.session.phoneGroupId,
            },
            csrfToken: bound.session.csrfToken,
            sessionExpiresAt: bound.session.expiresAt.toISOString(),
            idleExpiresAt: bound.session.idleExpiresAt.toISOString(),
            bindAction: bound.bindAction,
            phoneGroupName: bound.phoneGroupName,
            previousPhoneGroupId: bound.previousPhoneGroupId,
          });
        } catch (error) {
          if (username && password && error instanceof AppContractError && error.statusCode === 401) {
            options.loginRateLimiter.recordFailure(clientIp, username);
          }
          throw error;
        }
      },
    );

    // -------------------------------------------------------------------------
    // Device Inventory, Revocation & Audit Logs
    // -------------------------------------------------------------------------
    typed.get(
      "/api/devices",
      {
        schema: {
          tags: ["devices"],
          summary: "List operator's PC and mobile devices with phone group & session counts",
          response: {
            200: DeviceListResponseSchema,
            401: GenericApiErrorSchema,
            403: AuthSecurityErrorSchema,
          },
        },
      },
      async (request, reply) => {
        const session = await requireAuthenticatedSession(request);
        if (!options.devicesService) {
          throw new AppContractError(503, "INTERNAL_ERROR", "Database is not configured");
        }
        const items = await options.devicesService.listDevices(session);
        return reply.code(200).send({
          requestId: request.id,
          items,
        });
      },
    );

    typed.get(
      "/api/devices/audit-logs",
      {
        schema: {
          tags: ["devices"],
          summary: "List immutable device_group_audit_logs (bind, rebind, revoke)",
          querystring: ListDeviceAuditLogsQuerySchema,
          response: {
            200: DeviceAuditLogListResponseSchema,
            401: GenericApiErrorSchema,
            403: AuthSecurityErrorSchema,
          },
        },
      },
      async (request, reply) => {
        const session = await requireAuthenticatedSession(request);
        if (!options.devicesService) {
          throw new AppContractError(503, "INTERNAL_ERROR", "Database is not configured");
        }
        const { items, total } = await options.devicesService.listAuditLogs(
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

    typed.post(
      "/api/devices/:deviceId/revoke",
      {
        schema: {
          tags: ["devices"],
          summary:
            "Revoke a bound device from desktop workbench, cascade-revoke all sessions & log audit",
          params: z.object({ deviceId: UuidSchema }),
          body: RevokeDeviceRequestSchema.optional(),
          response: {
            200: RevokeDeviceResponseSchema,
            401: GenericApiErrorSchema,
            403: z.union([AuthSecurityErrorSchema, GenericApiErrorSchema]),
            404: GenericApiErrorSchema,
          },
        },
      },
      async (request, reply) => {
        const session = await requireMutatingAuth(request);
        if (!options.authService) {
          throw new AppContractError(503, "INTERNAL_ERROR", "Database is not configured");
        }
        const result = await options.authService.revokeDevice({
          actor: session,
          targetDeviceId: request.params.deviceId,
          reason: request.body?.reason,
        });
        return reply.code(200).send({
          requestId: request.id,
          deviceId: request.params.deviceId,
          revokedAt: result.revokedAt.toISOString(),
          revokedSessionsCount: result.revokedSessionsCount,
        });
      },
    );
  });
}
