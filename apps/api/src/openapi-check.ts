import { buildApp } from "./app.js";
import { FROZEN_OPENAPI_SCHEMA_NAMES } from "./openapi.js";

async function main(): Promise<void> {
  const app = buildApp({
    logLevel: "silent",
    healthDeps: {
      checkDatabase: async () => ({ status: "ok", latencyMs: 0 }),
      checkStorage: async () => ({ status: "ok", latencyMs: 0 }),
      checkQueue: async () => ({ status: "ok", latencyMs: 0 }),
    },
  });

  try {
    await app.ready();
    const spec = app.swagger() as {
      openapi?: string;
      paths?: Record<string, unknown>;
      components?: { schemas?: Record<string, { type?: string; properties?: Record<string, unknown> }> };
    };

    if (spec.openapi !== "3.1.0") {
      throw new Error(`Expected OpenAPI 3.1.0, received: ${String(spec.openapi)}`);
    }

    for (const requiredPath of [
      "/health",
      "/health/live",
      "/api/auth/login",
      "/api/auth/me",
      "/api/auth/logout",
      "/api/auth/change-password",
      "/api/auth/devices/{deviceId}/revoke",
      "/api/accounts",
      "/api/accounts/{accountId}",
      "/api/reference-posts",
      "/api/reference-posts/{postId}",
      "/api/reference-posts/{postId}/revisions",
      "/api/tasks",
      "/api/tasks/{taskId}",
      "/api/tasks/{taskId}/draft",
      "/api/tasks/{taskId}/versions",
      "/api/tasks/{taskId}/clone",
      "/api/templates",
      "/api/templates/{templateId}",
      "/api/templates/{templateId}/versions",
      "/api/tasks/{taskId}/doubao/prepare",
      "/api/tasks/{taskId}/doubao/import",
      "/api/tasks/doubao/batch-prepare",
      "/api/tasks/doubao/batch-parse",
      "/api/tasks/doubao/batch-import",
      "/api/risk-word-rules",
      "/api/risk-word-rules/versions",
      "/api/tasks/{taskId}/checks",
      "/api/tasks/{taskId}/checks/builtin",
      "/api/tasks/{taskId}/checks/lingke-manual",
      "/api/tasks/{taskId}/checks/{checkRunId}/overrides",
      "/api/tasks/{taskId}/quotes",
      "/api/tasks/{taskId}/quotes/import-presets",
      "/api/tasks/{taskId}/quotes/items",
      "/api/tasks/{taskId}/quotes/items/{itemId}",
      "/api/tasks/{taskId}/quotes/verify-copy",
      "/api/tasks/{taskId}/image-slots",
      "/api/tasks/{taskId}/image-slots/{slotId}",
      "/api/tasks/{taskId}/image-slots/{slotId}/select-asset",
      "/api/tasks/{taskId}/image-slots/{slotId}/attempts",
      "/api/tasks/{taskId}/media/upload",
      "/api/tasks/{taskId}/media/{assetId}/content",
      "/api/tasks/{taskId}/image-slots/{slotId}/render-quote-card",
      "/api/tasks/{taskId}/image-slots/{slotId}/render-quote-overlay",
      "/api/tasks/{taskId}/image-slots/{slotId}/render-collage-cover",
      "/api/tasks/{taskId}/image-slots/{slotId}/quote-edits",
      "/api/tasks/{taskId}/image-slots/{slotId}/confirm-full-image",
      "/api/tasks/{taskId}/review",
      "/api/tasks/{taskId}/releases",
      "/api/tasks/{taskId}/review/submit",
      "/api/tasks/{taskId}/review/reject",
      "/api/tasks/{taskId}/review/approve",
      "/api/tasks/{taskId}/review/revise",
      "/api/releases/{releaseId}/claim-check",
      "/api/releases/{releaseId}/confirm-daily-price",
      "/api/releases/{releaseId}/copy",
      "/api/releases/{releaseId}/assets/{assetId}/content",
      "/api/claims/ready",
      "/api/releases/{releaseId}/bundle.zip",
      "/api/releases/{releaseId}/publish",
      "/api/publish-records/{recordId}",
      "/api/publish-records",
      "/api/claims/history",
    ]) {
      if (!spec.paths?.[requiredPath]) {
        throw new Error(`Missing required OpenAPI path: ${requiredPath}`);
      }
    }

    const schemas = spec.components?.schemas ?? {};
    for (const schemaName of FROZEN_OPENAPI_SCHEMA_NAMES) {
      const definition = schemas[schemaName];
      if (!definition || definition.type !== "object" || !definition.properties) {
        throw new Error(`Missing or invalid OpenAPI component schema: ${schemaName}`);
      }
    }

    console.log(
      `OK: OpenAPI ${spec.openapi} generated cleanly (${Object.keys(spec.paths ?? {}).length} paths, ${Object.keys(schemas).length} component schemas).`,
    );
  } finally {
    await app.close();
  }
}

void main();
