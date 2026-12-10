import type { FastifyRequest } from "fastify";
import { AppContractError, createAuthSecurityError } from "../errors.js";
import { isRequestOriginAllowed, verifyCsrfTokenHash } from "./csrf.js";
import type { AuthConfig, AuthService, AuthenticatedSession } from "./service.js";

const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

export interface AuthGuards {
  ensureOriginAllowed: (request: FastifyRequest) => void;
  requireAuthenticatedSession: (request: FastifyRequest) => Promise<AuthenticatedSession>;
  requireValidCsrfHeader: (request: FastifyRequest, session: AuthenticatedSession) => void;
  requireMutatingAuth: (request: FastifyRequest) => Promise<AuthenticatedSession>;
}

export function createAuthGuards(params: {
  authService: AuthService | null;
  authConfig: AuthConfig;
}): AuthGuards {
  function ensureOriginAllowed(request: FastifyRequest): void {
    if (!MUTATING_METHODS.has(request.method.toUpperCase())) {
      return;
    }
    const origin =
      typeof request.headers.origin === "string" ? request.headers.origin : undefined;
    const referer =
      typeof request.headers.referer === "string" ? request.headers.referer : undefined;

    if (!isRequestOriginAllowed(origin, referer, params.authConfig.allowedOrigins)) {
      throw createAuthSecurityError({
        code: "CSRF_INVALID",
        message: "Origin or Referer header is missing or not allowed",
        requiresRelogin: false,
      });
    }
  }

  async function requireAuthenticatedSession(
    request: FastifyRequest,
  ): Promise<AuthenticatedSession> {
    if (!params.authService) {
      throw new AppContractError(
        503,
        "INTERNAL_ERROR",
        "Database is not configured for authentication",
      );
    }
    const rawToken = request.cookies[params.authConfig.cookieName];
    if (!rawToken) {
      throw new AppContractError(401, "UNAUTHORIZED", "Authentication required");
    }
    const session = await params.authService.authenticateSession(rawToken);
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

  async function requireMutatingAuth(request: FastifyRequest): Promise<AuthenticatedSession> {
    ensureOriginAllowed(request);
    const session = await requireAuthenticatedSession(request);
    requireValidCsrfHeader(request, session);
    return session;
  }

  return {
    ensureOriginAllowed,
    requireAuthenticatedSession,
    requireValidCsrfHeader,
    requireMutatingAuth,
  };
}
