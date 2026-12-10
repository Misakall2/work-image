import { type Algorithm, hash } from "@node-rs/argon2";
import { sanitizeErrorMessage } from "@work-image/shared";
import { eq } from "drizzle-orm";
import { createDb, createDbPool } from "./client.js";
import { users } from "./schema/core.js";

// @node-rs/argon2 Algorithm.Argon2id === 2 (ambient const enum cannot be read under isolatedModules)
const ARGON2ID = 2 as Algorithm;

async function main(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL;
  const username = process.env.OPERATOR_USERNAME?.trim();
  const password = process.env.OPERATOR_PASSWORD;

  if (!databaseUrl || !username || !password) {
    console.error(
      "ERROR: DATABASE_URL, OPERATOR_USERNAME, and OPERATOR_PASSWORD environment variables are required.",
    );
    process.exitCode = 1;
    return;
  }

  if (password.length < 10) {
    console.error("ERROR: OPERATOR_PASSWORD must be at least 10 characters long.");
    process.exitCode = 1;
    return;
  }

  const pool = createDbPool(databaseUrl, 2);
  try {
    const db = createDb(pool);
    const existing = await db.select({ id: users.id }).from(users).where(eq(users.username, username));
    if (existing.length > 0) {
      console.log(`INFO: Operator user "${username}" already exists (id=${existing[0]?.id}).`);
      return;
    }

    const passwordHash = await hash(password, {
      algorithm: ARGON2ID,
      memoryCost: 19_456,
      timeCost: 2,
      parallelism: 1,
    });

    const inserted = await db
      .insert(users)
      .values({ username, passwordHash })
      .returning({ id: users.id });

    console.log(`OK: Created operator user "${username}" (id=${inserted[0]?.id}).`);
  } catch (error) {
    console.error(`ERROR: Failed to seed operator user: ${sanitizeErrorMessage(error)}`);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}

void main();
