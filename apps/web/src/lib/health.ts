import {
  type HealthResponse,
  HealthResponseSchema,
  sanitizeErrorMessage,
} from "@work-image/shared";

export type ApiHealthProbeResult =
  | { reachable: true; httpStatus: number; data: HealthResponse }
  | { reachable: false; detail: string };

export async function fetchApiHealth(
  apiBaseUrl: string,
  fetchImpl: typeof fetch = fetch,
): Promise<ApiHealthProbeResult> {
  const normalizedBase = apiBaseUrl.replace(/\/+$/, "");
  try {
    const response = await fetchImpl(`${normalizedBase}/health`, {
      cache: "no-store",
      signal: AbortSignal.timeout(3_000),
    });
    const raw: unknown = await response.json();
    const parsed = HealthResponseSchema.safeParse(raw);
    if (!parsed.success) {
      return {
        reachable: false,
        detail: "API /health response did not match HealthResponseSchema",
      };
    }
    return {
      reachable: true,
      httpStatus: response.status,
      data: parsed.data,
    };
  } catch (error) {
    return {
      reachable: false,
      detail: sanitizeErrorMessage(error),
    };
  }
}
