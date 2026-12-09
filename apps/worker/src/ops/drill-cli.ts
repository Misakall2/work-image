import { createDb, createDbPool } from "@work-image/db";
import { sanitizeErrorMessage } from "@work-image/shared";
import {
  InMemoryBackupArchiveStorage,
  S3BackupArchiveStorage,
  runPostgresBackup,
  runPostgresRestoreDrill,
} from "./backup.js";

/**
 * Executable backup + automated restore drill CLI (Tech Spec §4.2):
 * Runs real `pg_dump --format=custom --compress=9`, verifies `pg_restore --list`,
 * optionally encrypts with `BACKUP_ENCRYPTION_KEY_B64`, restores into a fresh scratch DB,
 * checks table row counts & composite FK enforcement, then drops the scratch DB.
 */
async function main(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error("DATABASE_URL is required for ops backup & restore drill");
  }

  const backupKeyB64 = process.env.BACKUP_ENCRYPTION_KEY_B64;
  const backupEncryptionKey32B = backupKeyB64 ? Buffer.from(backupKeyB64, "base64") : undefined;

  const useS3 =
    Boolean(process.env.S3_ENDPOINT) &&
    Boolean(process.env.S3_BUCKET) &&
    Boolean(process.env.S3_ACCESS_KEY_ID) &&
    Boolean(process.env.S3_SECRET_ACCESS_KEY);

  const s3Storage = useS3
    ? new S3BackupArchiveStorage({
        endpoint: process.env.S3_ENDPOINT!,
        region: process.env.S3_REGION ?? "us-east-1",
        bucket: process.env.S3_BUCKET!,
        accessKeyId: process.env.S3_ACCESS_KEY_ID!,
        secretAccessKey: process.env.S3_SECRET_ACCESS_KEY!,
        forcePathStyle: process.env.S3_FORCE_PATH_STYLE !== "false",
      })
    : null;
  const storage = s3Storage ?? new InMemoryBackupArchiveStorage();

  const pool = createDbPool(databaseUrl, 4);
  const db = createDb(pool);
  try {
    const backupResult = await runPostgresBackup({
      db,
      databaseUrl,
      storage,
      backupEncryptionKey32B,
    });

    if (backupResult.run.status !== "succeeded" || !backupResult.run.verifiedOk) {
      throw new Error(`Backup failed: ${backupResult.run.errorSummary ?? "unknown error"}`);
    }

    const drillReport = await runPostgresRestoreDrill({
      sourceDb: db,
      databaseUrl,
      storage,
      storageKey: backupResult.run.storageKey ?? undefined,
      backupRunId: backupResult.run.id,
      backupEncryptionKey32B,
    });

    console.log(
      JSON.stringify(
        {
          backupRunId: backupResult.run.id,
          storageKey: backupResult.run.storageKey,
          sizeBytes: backupResult.run.sizeBytes,
          tocEntriesCount: backupResult.tocEntriesCount,
          drillReport,
        },
        null,
        2,
      ),
    );

    if (!drillReport.ok) {
      process.exitCode = 1;
    }
  } finally {
    await pool.end();
    s3Storage?.destroy();
  }
}

main().catch((err) => {
  console.error("OPS BACKUP/RESTORE DRILL FAILED:", sanitizeErrorMessage(err));
  process.exit(1);
});
