import { sanitizeErrorMessage } from "@work-image/shared";
import { runMigrations } from "./migrate-runner.js";

async function main(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    console.error("ERROR: DATABASE_URL is required to execute Drizzle migrations.");
    process.exitCode = 1;
    return;
  }

  try {
    await runMigrations(databaseUrl);
    console.log("OK: Drizzle migrations applied successfully.");
  } catch (error) {
    console.error(`ERROR: Migration failed: ${sanitizeErrorMessage(error)}`);
    process.exitCode = 1;
  }
}

void main();
