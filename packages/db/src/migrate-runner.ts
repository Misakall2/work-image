import path from "node:path";
import { fileURLToPath } from "node:url";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { createDb, createDbPool } from "./client.js";

const currentDir = path.dirname(fileURLToPath(import.meta.url));
export const MIGRATIONS_FOLDER = path.resolve(currentDir, "../drizzle");

export async function runMigrations(databaseUrl: string): Promise<void> {
  const pool = createDbPool(databaseUrl, 2);
  try {
    const db = createDb(pool);
    await migrate(db, { migrationsFolder: MIGRATIONS_FOLDER });
  } finally {
    await pool.end();
  }
}

export async function resetDatabaseSchema(databaseUrl: string): Promise<void> {
  if (process.env.NODE_ENV === "production") {
    throw new Error("Refusing to reset database schema when NODE_ENV=production");
  }
  const pool = createDbPool(databaseUrl, 2);
  try {
    await pool.query("DROP SCHEMA IF EXISTS drizzle CASCADE");
    await pool.query("DROP SCHEMA IF EXISTS public CASCADE");
    await pool.query("CREATE SCHEMA public");
  } finally {
    await pool.end();
  }
}
