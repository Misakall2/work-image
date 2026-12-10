import { type DependencyCheck, sanitizeErrorMessage } from "@work-image/shared";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { schema } from "./schema/index.js";

export type AppDatabase = NodePgDatabase<typeof schema>;

export interface QueryablePool {
  query: (text: string) => Promise<{ rows: unknown[] }>;
}

export function createDbPool(databaseUrl: string, maxConnections = 20): Pool {
  return new Pool({
    connectionString: databaseUrl,
    max: maxConnections,
    connectionTimeoutMillis: 5_000,
    idleTimeoutMillis: 30_000,
  });
}

export function createDb(pool: Pool): AppDatabase {
  return drizzle(pool, { schema });
}

export async function checkDatabaseHealth(pool: QueryablePool): Promise<DependencyCheck> {
  const startedAt = Date.now();
  try {
    await pool.query("SELECT 1 AS ok");
    return {
      status: "ok",
      latencyMs: Date.now() - startedAt,
    };
  } catch (error) {
    return {
      status: "down",
      latencyMs: Date.now() - startedAt,
      detail: sanitizeErrorMessage(error),
    };
  }
}
