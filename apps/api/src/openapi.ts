import fastifySwagger from "@fastify/swagger";
import {
  AuthSecurityErrorSchema,
  BEIJING_TIMEZONE,
  DraftRevisionConflictErrorSchema,
  GenericApiErrorSchema,
  HealthResponseSchema,
  ImageGenerationAttemptResponseSchema,
  ImageGenerationRetryOptionsSchema,
  PaginationMetaSchema,
  PriceConfirmRequiredErrorSchema,
  ReleaseClaimErrorSchema,
  ScheduleConflictErrorSchema,
  ScheduleReplaceConfirmationSchema,
} from "@work-image/shared";
import type { FastifyInstance } from "fastify";
import { jsonSchemaTransform } from "fastify-type-provider-zod";
import { z } from "zod";
import { zodToJsonSchema } from "zod-to-json-schema";

export const HealthLiveResponseSchema = z.object({
  status: z.literal("ok"),
  service: z.literal("api"),
  requestId: z.string().min(1),
  timezone: z.literal(BEIJING_TIMEZONE),
  todayBeijingDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
});

export const FROZEN_OPENAPI_SCHEMA_NAMES = [
  "HealthResponse",
  "HealthLiveResponse",
  "PaginationMeta",
  "GenericApiError",
  "AuthSecurityError",
  "ReleaseClaimError",
  "PriceConfirmRequiredError",
  "DraftRevisionConflictError",
  "ScheduleConflictError",
  "ScheduleReplaceConfirmation",
  "ImageGenerationAttemptResponse",
  "ImageGenerationRetryOptions",
] as const;

function toOpenApiSchema(schema: z.ZodTypeAny, name: string): Record<string, unknown> {
  const converted = zodToJsonSchema(schema, {
    name,
    target: "openApi3",
    $refStrategy: "none",
  }) as { definitions?: Record<string, Record<string, unknown>> };

  const definition = converted.definitions?.[name];
  if (!definition) {
    throw new Error(`Failed to generate OpenAPI JSON Schema for ${name}`);
  }
  return definition;
}

export function buildComponentSchemas(): Record<string, Record<string, unknown>> {
  return {
    HealthResponse: toOpenApiSchema(HealthResponseSchema, "HealthResponse"),
    HealthLiveResponse: toOpenApiSchema(HealthLiveResponseSchema, "HealthLiveResponse"),
    PaginationMeta: toOpenApiSchema(PaginationMetaSchema, "PaginationMeta"),
    GenericApiError: toOpenApiSchema(GenericApiErrorSchema, "GenericApiError"),
    AuthSecurityError: toOpenApiSchema(AuthSecurityErrorSchema, "AuthSecurityError"),
    ReleaseClaimError: toOpenApiSchema(ReleaseClaimErrorSchema, "ReleaseClaimError"),
    PriceConfirmRequiredError: toOpenApiSchema(
      PriceConfirmRequiredErrorSchema,
      "PriceConfirmRequiredError",
    ),
    DraftRevisionConflictError: toOpenApiSchema(
      DraftRevisionConflictErrorSchema,
      "DraftRevisionConflictError",
    ),
    ScheduleConflictError: toOpenApiSchema(ScheduleConflictErrorSchema, "ScheduleConflictError"),
    ScheduleReplaceConfirmation: toOpenApiSchema(
      ScheduleReplaceConfirmationSchema,
      "ScheduleReplaceConfirmation",
    ),
    ImageGenerationAttemptResponse: toOpenApiSchema(
      ImageGenerationAttemptResponseSchema,
      "ImageGenerationAttemptResponse",
    ),
    ImageGenerationRetryOptions: toOpenApiSchema(
      ImageGenerationRetryOptionsSchema,
      "ImageGenerationRetryOptions",
    ),
  };
}

export function registerOpenApi(app: FastifyInstance): void {
  const componentSchemas = buildComponentSchemas();

  void app.register(fastifySwagger, {
    openapi: {
      openapi: "3.1.0",
      info: {
        title: "work-image API",
        version: "0.1.0",
        description:
          "装修账号内容工作台 API 规范（单一事实源：packages/shared/src/contracts + Fastify Zod Type Provider）",
      },
      components: {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        schemas: componentSchemas as Record<string, any>,
      },
    },
    transform: jsonSchemaTransform,
  });

  app.get(
    "/openapi.json",
    {
      schema: {
        hide: true,
      },
    },
    async () => {
      return app.swagger();
    },
  );
}
