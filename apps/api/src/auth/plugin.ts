import fastifyCookie from "@fastify/cookie";
import {
  AuthSecurityErrorSchema,
  AuthSessionResponseSchema,
  ChangePasswordRequestSchema,
  GenericApiErrorSchema,
  LoginRequestSchema,
  LogoutResponseSchema,
  RevokeDeviceRequestSchema,
  RevokeDeviceResponseSchema,
  UuidSchema,
} from "@work-image/shared";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { AppContractError, createAuthSecurityError } from "../errors.js";
import { isRequestOriginAllowed, verifyCsrfTokenHash } from "./csrf.js";
import type { LoginRateLimiter } from "./rate-limit.js";
import type { AuthConfig, AuthService, AuthenticatedSession } from "./service.js";

declare module "fastify" {
  interface FastifyRequest {
    auth: AuthenticatedSession | null;
  }
}

const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

export interface AuthPluginOptions {
  authService: AuthService | null;
  authConfig: AuthConfig;
  loginRateLimiter: LoginRateLimiter;
}

function setSessionCookie(reply: FastifyReply, config: AuthConfig, token: string, expiresAt: Date): void {
  reply.setCookie(config.cookieName, token, {
    httpOnly: true,
    secure: config.cookieSecure,
    sameSite: "lax",
    path: "/",
    expires: expiresAt,
  });
}

function clearSessionCookie(reply: FastifyReply, config: AuthConfig): void {
  reply.clearCookie(config.cookieName, {
    httpOnly: true,
    secure: config.cookieSecure,
    sameSite: "lax",
    path: "/",
  });
}

function formatSessionResponse(requestId: string, session: AuthenticatedSession) {
  return {
    requestId,
    user: {
      id: session.userId,
      username: session.username,
    },
    device: {
      id: session.deviceId,
      deviceType: session.deviceType,
      deviceName: session.deviceName,
      phoneGroupId: session.phoneGroupId,
    },
    csrfToken: session.csrfToken,
    sessionExpiresAt: session.expiresAt.toISOString(),
    idleExpiresAt: session.idleExpiresAt.toISOString(),
  };
}

export function registerAuthModule(app: FastifyInstance, options: AuthPluginOptions): void {
  void app.register(fastifyCookie);
  app.decorateRequest("auth", null);

  function ensureOriginAllowed(request: FastifyRequest): void {
    if (!MUTATING_METHODS.has(request.method.toUpperCase())) {
      return;
    }
    const origin =
      typeof request.headers.origin === "string" ? request.headers.origin : undefined;
    const referer =
      typeof request.headers.referer === "string" ? request.headers.referer : undefined;

    if (!isRequestOriginAllowed(origin, referer, options.authConfig.allowedOrigins)) {
      throw createAuthSecurityError({
        code: "CSRF_INVALID",
        message: "Origin or Referer header is missing or not allowed",
        requiresRelogin: false,
      });
    }
  }

  async function requireAuthenticatedSession(request: FastifyRequest): Promise<AuthenticatedSession> {
    if (!options.authService) {
      throw new AppContractError(503, "INTERNAL_ERROR", "Database is not configured for authentication");
    }
    const rawToken = request.cookies[options.authConfig.cookieName];
    if (!rawToken) {
      throw new AppContractError(401, "UNAUTHORIZED", "Authentication required");
    }
    const session = await options.authService.authenticateSession(rawToken);
    request.auth = session;
    return session;
  }

  function requireValidCsrfHeader(request: FastifyRequest, session: AuthenticatedSession): void {
    const headerVal = request.headers["x-csrf-token"];
    const token = typeof headerVal === "string" ? headerVal : "";
    if (!verifyCsrfTokenHash(token, session.csrfTokenHash)) {
      throw createAuthSecurityError({
        code: "CSRF_INVALID",
        message: "Missing or invalid X-CSRF-Token header",
        requiresRelogin: false,
      });
    }
  }

  void app.register(async (instance) => {
    const typed = instance.withTypeProvider<ZodTypeProvider>();

    typed.post(
      "/api/auth/login",
      {
        schema: {
          tags: ["auth"],
          summary: "Authenticate operator with Argon2id password and create HttpOnly Cookie Session",
          body: LoginRequestSchema,
          response: {
            200: AuthSessionResponseSchema,
            401: GenericApiErrorSchema,
            403: AuthSecurityErrorSchema,
            429: GenericApiErrorSchema,
          },
        },
      },
      async (request, reply) => {
        ensureOriginAllowed(request);

        if (!options.authService) {
          throw new AppContractError(
            503,
            "INTERNAL_ERROR",
            "Database is not configured for authentication",
          );
        }

        const clientIp = request.ip || "unknown";
        const { username, password, deviceName, deviceId } = request.body;

        const decision = options.loginRateLimiter.check(clientIp, username);
        if (!decision.allowed) {
          request.log.warn(
            { dimension: decision.dimension, retryAfterSeconds: decision.retryAfterSeconds },
            "Login attempt blocked by rate limiter",
          );
          reply.header("retry-after", String(decision.retryAfterSeconds));
          throw new AppContractError(
            429,
            "RATE_LIMITED",
            `Too many failed login attempts. Retry after ${decision.retryAfterSeconds} seconds.`,
          );
        }

        const loginResult = await options.authService.login({
          username,
          password,
          deviceName,
          deviceId,
          ipAddress: clientIp,
          userAgent:
            typeof request.headers["user-agent"] === "string"
              ? request.headers["user-agent"]
              : undefined,
        });

        if (!loginResult) {
          options.loginRateLimiter.recordFailure(clientIp, username);
          throw new AppContractError(401, "UNAUTHORIZED", "Invalid username or password");
        }

        options.loginRateLimiter.recordSuccess(clientIp, username);
        setSessionCookie(
          reply,
          options.authConfig,
          loginResult.sessionToken,
          loginResult.session.expiresAt,
        );

        return reply.code(200).send(formatSessionResponse(request.id, loginResult.session));
      },
    );

    typed.get(
      "/api/auth/me",
      {
        schema: {
          tags: ["auth"],
          summary: "Restore active session, slide idle expiry, and return Synchronizer CSRF token",
          response: {
            200: AuthSessionResponseSchema,
            401: GenericApiErrorSchema,
            403: AuthSecurityErrorSchema,
          },
        },
      },
      async (request, reply) => {
        const session = await requireAuthenticatedSession(request);
        return reply.code(200).send(formatSessionResponse(request.id, session));
      },
    );

    typed.post(
      "/api/auth/logout",
      {
        schema: {
          tags: ["auth"],
          summary: "Revoke current session and clear HttpOnly Cookie (preserves device identity)",
          response: {
            200: LogoutResponseSchema,
            401: GenericApiErrorSchema,
            403: AuthSecurityErrorSchema,
          },
        },
      },
      async (request, reply) => {
        ensureOriginAllowed(request);
        const session = await requireAuthenticatedSession(request);
        requireValidCsrfHeader(request, session);

        if (options.authService) {
          await options.authService.logout(session.sessionId);
        }
        clearSessionCookie(reply, options.authConfig);

        return reply.code(200).send({
          requestId: request.id,
          loggedOut: true as const,
        });
      },
    );

    typed.post(
      "/api/auth/change-password",
      {
        schema: {
          tags: ["auth"],
          summary: "Change password with Argon2id and rotate session + CSRF tokens",
          body: ChangePasswordRequestSchema,
          response: {
            200: AuthSessionResponseSchema,
            401: GenericApiErrorSchema,
            403: AuthSecurityErrorSchema,
          },
        },
      },
      async (request, reply) => {
        ensureOriginAllowed(request);
        const session = await requireAuthenticatedSession(request);
        requireValidCsrfHeader(request, session);

        if (!options.authService) {
          throw new AppContractError(
            503,
            "INTERNAL_ERROR",
            "Database is not configured for authentication",
          );
        }

        const rotated = await options.authService.changePassword({
          auth: session,
          currentPassword: request.body.currentPassword,
          newPassword: request.body.newPassword,
          ipAddress: request.ip || "unknown",
          userAgent:
            typeof request.headers["user-agent"] === "string"
              ? request.headers["user-agent"]
              : undefined,
        });

        setSessionCookie(reply, options.authConfig, rotated.sessionToken, rotated.session.expiresAt);
        return reply.code(200).send(formatSessionResponse(request.id, rotated.session));
      },
    );

    typed.post(
      "/api/auth/devices/:deviceId/revoke",
      {
        schema: {
          tags: ["auth"],
          summary: "Revoke a bound device from desktop workbench and cascade-revoke all its sessions",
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
        ensureOriginAllowed(request);
        const session = await requireAuthenticatedSession(request);
        requireValidCsrfHeader(request, session);

        if (!options.authService) {
          throw new AppContractError(
            503,
            "INTERNAL_ERROR",
            "Database is not configured for authentication",
          );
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
