import { sanitizeErrorMessage } from "@work-image/shared";
import { resetDatabaseSchema, runMigrations } from "./migrate-runner.js";

async function main(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    console.error("ERROR: DATABASE_URL is required to reset database.");
    process.exitCode = 1;
    return;
  }

  try {
    await resetDatabaseSchema(databaseUrl);
    await runMigrations(databaseUrl);
    console.log("OK: Database reset and migrated cleanly from scratch.");
  } catch (error) {
    console.error(`ERROR: Database reset failed: ${sanitizeErrorMessage(error)}`);
    process.exitCode = 1;
  }
}

void main();
