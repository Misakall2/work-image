import { z } from "zod";
import { BEIJING_TIMEZONE } from "./time.js";

export const DependencyStateSchema = z.enum(["ok", "degraded", "down", "unconfigured"]);
export type DependencyState = z.infer<typeof DependencyStateSchema>;

export const DependencyCheckSchema = z.object({
  status: DependencyStateSchema,
  latencyMs: z.number().int().nonnegative(),
  detail: z.string().max(300).optional(),
});
export type DependencyCheck = z.infer<typeof DependencyCheckSchema>;

export const HealthResponseSchema = z.object({
  status: z.enum(["ok", "degraded"]),
  service: z.enum(["api", "worker", "web"]),
  requestId: z.string().min(1),
  timestamp: z.string().datetime(),
  timezone: z.literal(BEIJING_TIMEZONE),
  todayBeijingDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  dependencies: z.record(z.string(), DependencyCheckSchema),
});
export type HealthResponse = z.infer<typeof HealthResponseSchema>;
