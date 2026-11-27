import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { sanitizeErrorMessage } from "@work-image/shared";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { checkDatabaseHealth, createDb, createDbPool } from "./client.js";

const currentDir = path.dirname(fileURLToPath(import.meta.url));
const migrationsFolder = path.resolve(currentDir, "../drizzle");
const journalPath = path.join(migrationsFolder, "meta/_journal.json");

async function main(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL;

  if (!existsSync(journalPath)) {
    if (databaseUrl) {
      const pool = createDbPool(databaseUrl, 2);
      try {
        const health = await checkDatabaseHealth(pool);
        if (health.status !== "ok") {
          console.error(`Database connectivity check failed: ${health.detail ?? "unknown error"}`);
          process.exitCode = 1;
          return;
        }
      } finally {
        await pool.end();
      }
    }
    console.log(
      "INFO: No Drizzle SQL migrations present yet (scheduled for P1A-04). Baseline check completed.",
    );
    return;
  }

  if (!databaseUrl) {
    console.error("ERROR: DATABASE_URL is required to execute Drizzle migrations.");
    process.exitCode = 1;
    return;
  }

  const pool = createDbPool(databaseUrl, 2);
  try {
    const db = createDb(pool);
    await migrate(db, { migrationsFolder });
    console.log("OK: Drizzle migrations applied successfully.");
  } catch (error) {
    console.error(`ERROR: Migration failed: ${sanitizeErrorMessage(error)}`);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}

void main();
