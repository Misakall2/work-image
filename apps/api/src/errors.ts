import {
  type AuthSecurityError,
  AuthSecurityErrorSchema,
  type DraftRevisionConflictError,
  DraftRevisionConflictErrorSchema,
  GenericApiErrorSchema,
  HTTP_STATUS_BY_HIGH_RISK_CODE,
  type PriceConfirmRequiredError,
  PriceConfirmRequiredErrorSchema,
  type ReleaseClaimError,
  ReleaseClaimErrorSchema,
  type ScheduleConflictError,
  ScheduleConflictErrorSchema,
  type StandardErrorCode,
  sanitizeErrorMessage,
} from "@work-image/shared";
import type { FastifyError, FastifyInstance } from "fastify";
import {
  hasZodFastifySchemaValidationErrors,
  isResponseSerializationError,
} from "fastify-type-provider-zod";

export class AppContractError extends Error {
  readonly statusCode: number;
  readonly code: string;
  readonly extra: Record<string, unknown>;

  constructor(
    statusCode: number,
    code: string,
    message: string,
    extra: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = "AppContractError";
    this.statusCode = statusCode;
    this.code = code;
    this.extra = extra;
  }
}

export function createAuthSecurityError(
  payload: Omit<AuthSecurityError, "requestId">,
): AppContractError {
  const validated = AuthSecurityErrorSchema.parse({ ...payload, requestId: "pending" });
  const { code, message, requestId: _ignored, ...rest } = validated;
  return new AppContractError(HTTP_STATUS_BY_HIGH_RISK_CODE[code], code, message, rest);
}

export function createReleaseClaimError(
  payload: Omit<ReleaseClaimError, "requestId">,
): AppContractError {
  const validated = ReleaseClaimErrorSchema.parse({ ...payload, requestId: "pending" });
  const { code, message, requestId: _ignored, ...rest } = validated;
  return new AppContractError(HTTP_STATUS_BY_HIGH_RISK_CODE[code], code, message, rest);
}

export function createPriceConfirmRequiredError(
  payload: Omit<PriceConfirmRequiredError, "requestId">,
): AppContractError {
  const validated = PriceConfirmRequiredErrorSchema.parse({ ...payload, requestId: "pending" });
  const { code, message, requestId: _ignored, ...rest } = validated;
  return new AppContractError(HTTP_STATUS_BY_HIGH_RISK_CODE[code], code, message, rest);
}

export function createDraftRevisionConflictError(
  payload: Omit<DraftRevisionConflictError, "requestId">,
): AppContractError {
  const validated = DraftRevisionConflictErrorSchema.parse({ ...payload, requestId: "pending" });
  const { code, message, requestId: _ignored, ...rest } = validated;
  return new AppContractError(HTTP_STATUS_BY_HIGH_RISK_CODE[code], code, message, rest);
}

export function createScheduleConflictError(
  payload: Omit<ScheduleConflictError, "requestId">,
): AppContractError {
  const validated = ScheduleConflictErrorSchema.parse({ ...payload, requestId: "pending" });
  const { code, message, requestId: _ignored, ...rest } = validated;
  return new AppContractError(HTTP_STATUS_BY_HIGH_RISK_CODE[code], code, message, rest);
}

function mapStatusToStandardCode(statusCode: number): StandardErrorCode {
  switch (statusCode) {
    case 400:
      return "VALIDATION_ERROR";
    case 401:
      return "UNAUTHORIZED";
    case 403:
      return "FORBIDDEN";
    case 404:
      return "NOT_FOUND";
    case 409:
      return "CONFLICT";
    case 429:
      return "RATE_LIMITED";
    default:
      return "INTERNAL_ERROR";
  }
}

export function registerErrorHandler(app: FastifyInstance): void {
  app.setNotFoundHandler(async (request, reply) => {
    const body = GenericApiErrorSchema.parse({
      code: "NOT_FOUND",
      message: `Route ${request.method} ${request.url} not found`,
      requestId: request.id,
    });
    return reply.code(404).send(body);
  });

  app.setErrorHandler((error: FastifyError | Error, request, reply) => {
    if (error instanceof AppContractError) {
      return reply.code(error.statusCode).send({
        code: error.code,
        message: error.message,
        requestId: request.id,
        ...error.extra,
      });
    }

    if (hasZodFastifySchemaValidationErrors(error)) {
      const details = error.validation.map((issue) => ({
        path: issue.instancePath || issue.keyword || "request",
        message: issue.message ?? "Invalid value",
      }));
      const body = GenericApiErrorSchema.parse({
        code: "VALIDATION_ERROR",
        message: "Request validation failed",
        requestId: request.id,
        details,
      });
      return reply.code(400).send(body);
    }

    if (isResponseSerializationError(error)) {
      request.log.error(
        { err: sanitizeErrorMessage(error), route: request.url },
        "Response serialization contract violation",
      );
      const body = GenericApiErrorSchema.parse({
        code: "INTERNAL_ERROR",
        message: "Internal response serialization error",
        requestId: request.id,
      });
      return reply.code(500).send(body);
    }

    const rawStatus =
      "statusCode" in error && typeof error.statusCode === "number" ? error.statusCode : 500;
    const statusCode = rawStatus >= 400 && rawStatus < 600 ? rawStatus : 500;
    const code = mapStatusToStandardCode(statusCode);
    const isServerError = statusCode >= 500;

    if (isServerError) {
      request.log.error({ err: sanitizeErrorMessage(error) }, "Unhandled API error");
    }

    const body = GenericApiErrorSchema.parse({
      code,
      message:
        isServerError && process.env.NODE_ENV === "production"
          ? "Internal server error"
          : sanitizeErrorMessage(error),
      requestId: request.id,
    });

    return reply.code(statusCode).send(body);
  });
}
