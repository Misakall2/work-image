import {
  DeleteObjectCommand,
  GetObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { execFile, spawn } from "node:child_process";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { promisify } from "node:util";
import { type AppDatabase, backupRuns, createDb, createDbPool } from "@work-image/db";
import {
  type BackupAlertReason,
  type BackupRunItem,
  type RestoreDrillReport,
  type RestoreDrillTableCheck,
  evaluateBackupHealth,
  evaluateBackupRetention,
  extractBackupDateFromKey,
  sanitizeErrorMessage,
  todayBeijingDate,
} from "@work-image/shared";
import { desc, eq, sql } from "drizzle-orm";

const execFileAsync = promisify(execFile);

const BACKUP_CRYPTO_VERSION = 0x01;
const BACKUP_NONCE_BYTES = 12;
const BACKUP_TAG_BYTES = 16;
const BACKUP_AAD = Buffer.from("work-image:pg-backup:v1", "utf8");
const BACKUP_PREFIX = "backups/pg/";

export interface StoredBackupObject {
  storageKey: string;
  sizeBytes: number;
  lastModified: Date;
}

export interface BackupArchiveStorage {
  putBackupArchive(storageKey: string, payload: Buffer): Promise<void>;
  getBackupArchive(storageKey: string): Promise<Buffer>;
  listBackupArchives(prefix?: string): Promise<StoredBackupObject[]>;
  deleteBackupArchive(storageKey: string): Promise<void>;
}

export class S3BackupArchiveStorage implements BackupArchiveStorage {
  private readonly client: S3Client;
  private readonly bucket: string;

  constructor(config: {
    endpoint: string;
    region: string;
    bucket: string;
    accessKeyId: string;
    secretAccessKey: string;
    forcePathStyle?: boolean;
  }) {
    this.bucket = config.bucket;
    this.client = new S3Client({
      endpoint: config.endpoint,
      region: config.region,
      forcePathStyle: config.forcePathStyle ?? true,
      credentials: {
        accessKeyId: config.accessKeyId,
        secretAccessKey: config.secretAccessKey,
      },
    });
  }

  async putBackupArchive(storageKey: string, payload: Buffer): Promise<void> {
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: storageKey,
        Body: payload,
        ContentType: "application/octet-stream",
        ContentLength: payload.length,
      }),
    );
  }

  async getBackupArchive(storageKey: string): Promise<Buffer> {
    const res = await this.client.send(
      new GetObjectCommand({
        Bucket: this.bucket,
        Key: storageKey,
      }),
    );
    if (!res.Body) {
      throw new Error(`Backup archive not found or empty: ${storageKey}`);
    }
    const bytes = await res.Body.transformToByteArray();
    return Buffer.from(bytes);
  }

  async listBackupArchives(prefix: string = BACKUP_PREFIX): Promise<StoredBackupObject[]> {
    const items: StoredBackupObject[] = [];
    let continuationToken: string | undefined;

    do {
      const res = await this.client.send(
        new ListObjectsV2Command({
          Bucket: this.bucket,
          Prefix: prefix,
          ContinuationToken: continuationToken,
        }),
      );
      for (const obj of res.Contents ?? []) {
        if (!obj.Key) continue;
        items.push({
          storageKey: obj.Key,
          sizeBytes: obj.Size ?? 0,
          lastModified: obj.LastModified ?? new Date(0),
        });
      }
      continuationToken = res.IsTruncated ? res.NextContinuationToken : undefined;
    } while (continuationToken);

    return items;
  }

  async deleteBackupArchive(storageKey: string): Promise<void> {
    await this.client.send(
      new DeleteObjectCommand({
        Bucket: this.bucket,
        Key: storageKey,
      }),
    );
  }

  destroy(): void {
    this.client.destroy();
  }
}

export class InMemoryBackupArchiveStorage implements BackupArchiveStorage {
  private readonly objects = new Map<string, { payload: Buffer; lastModified: Date }>();

  async putBackupArchive(storageKey: string, payload: Buffer, lastModified?: Date): Promise<void> {
    this.objects.set(storageKey, {
      payload: Buffer.from(payload),
      lastModified: lastModified ?? new Date(),
    });
  }

  async getBackupArchive(storageKey: string): Promise<Buffer> {
    const entry = this.objects.get(storageKey);
    if (!entry) {
      throw new Error(`Backup archive not found: ${storageKey}`);
    }
    return Buffer.from(entry.payload);
  }

  async listBackupArchives(prefix: string = BACKUP_PREFIX): Promise<StoredBackupObject[]> {
    const out: StoredBackupObject[] = [];
    for (const [key, entry] of this.objects.entries()) {
      if (key.startsWith(prefix)) {
        out.push({
          storageKey: key,
          sizeBytes: entry.payload.length,
          lastModified: entry.lastModified,
        });
      }
    }
    return out;
  }

  async deleteBackupArchive(storageKey: string): Promise<void> {
    this.objects.delete(storageKey);
  }

  keys(): string[] {
    return [...this.objects.keys()];
  }
}

/**
 * Encrypt/decrypt PostgreSQL backup archive with an independent 32-byte key (Tech Spec §2.8.4).
 * Binary layout: `[1B ver=0x01][12B nonce][16B GCM auth_tag][ciphertext]`
 */
export function encryptBackupArchive(plaintext: Buffer, backupKey32B: Buffer): Buffer {
  if (backupKey32B.length !== 32) {
    throw new Error(`Backup encryption key must be exactly 32 bytes (got ${backupKey32B.length})`);
  }
  const nonce = randomBytes(BACKUP_NONCE_BYTES);
  const cipher = createCipheriv("aes-256-gcm", backupKey32B, nonce, {
    authTagLength: BACKUP_TAG_BYTES,
  });
  cipher.setAAD(BACKUP_AAD);
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return Buffer.concat([Buffer.from([BACKUP_CRYPTO_VERSION]), nonce, authTag, ciphertext]);
}

export function decryptBackupArchive(envelope: Buffer, backupKey32B: Buffer): Buffer {
  if (backupKey32B.length !== 32) {
    throw new Error(`Backup decryption key must be exactly 32 bytes (got ${backupKey32B.length})`);
  }
  const headerLen = 1 + BACKUP_NONCE_BYTES + BACKUP_TAG_BYTES;
  if (envelope.length < headerLen) {
    throw new Error("Encrypted backup archive is truncated");
  }
  if (envelope.readUInt8(0) !== BACKUP_CRYPTO_VERSION) {
    throw new Error(`Unsupported encrypted backup archive format: ${envelope.readUInt8(0)}`);
  }
  const nonce = envelope.subarray(1, 1 + BACKUP_NONCE_BYTES);
  const authTag = envelope.subarray(1 + BACKUP_NONCE_BYTES, headerLen);
  const ciphertext = envelope.subarray(headerLen);

  const decipher = createDecipheriv("aes-256-gcm", backupKey32B, nonce, {
    authTagLength: BACKUP_TAG_BYTES,
  });
  decipher.setAAD(BACKUP_AAD);
  decipher.setAuthTag(authTag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}

export interface OpsAlertEvent {
  severity: "critical" | "warning";
  reason: BackupAlertReason;
  backupDateBj: string;
  message: string;
  backupRunId?: string;
}

export interface OpsAlertDispatcher {
  send(event: OpsAlertEvent): Promise<void>;
}

export class WebhookOpsAlertDispatcher implements OpsAlertDispatcher {
  constructor(private readonly webhookUrl: string) {}

  async send(event: OpsAlertEvent): Promise<void> {
    const payload = {
      msg_type: "text",
      severity: event.severity,
      reason: event.reason,
      backupDateBj: event.backupDateBj,
      backupRunId: event.backupRunId ?? null,
      text: `[work-image 运维告警] ${event.reason} (${event.backupDateBj}): ${event.message}`,
      content: {
        text: `[work-image 运维告警] ${event.reason} (${event.backupDateBj}): ${event.message}`,
      },
    };
    const response = await fetch(this.webhookUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) {
      throw new Error(`Ops alert webhook returned HTTP ${response.status}`);
    }
  }
}

export class InMemoryOpsAlertDispatcher implements OpsAlertDispatcher {
  public readonly events: OpsAlertEvent[] = [];

  async send(event: OpsAlertEvent): Promise<void> {
    this.events.push(event);
  }
}

interface ParsedPgConnection {
  host: string;
  port: string;
  user: string;
  password: string;
  database: string;
}

function parsePgConnectionUrl(databaseUrl: string): ParsedPgConnection {
  const url = new URL(databaseUrl);
  return {
    host: url.hostname || "127.0.0.1",
    port: url.port || "5432",
    user: decodeURIComponent(url.username || "postgres"),
    password: decodeURIComponent(url.password || ""),
    database: decodeURIComponent(url.pathname.replace(/^\//, "") || "postgres"),
  };
}

interface PgToolExecutor {
  mode: "native" | "docker";
  pgDumpBin?: string;
  pgRestoreBin?: string;
  dockerContainer?: string;
}

const TARGET_PG_MAJOR = 16;

async function tryNativePgBinary(binPath: string): Promise<boolean> {
  try {
    const { stdout } = await execFileAsync(binPath, ["--version"], { timeout: 5_000 });
    const match = /(\d+)\./.exec(stdout);
    const major = match ? Number(match[1]) : 0;
    // Match exact PG 16 major version so PG 17+ clients don't emit `SET transaction_timeout = 0;`
    // which fails when restoring into a PostgreSQL 16 server.
    return major === TARGET_PG_MAJOR;
  } catch {
    return false;
  }
}

async function detectPgToolExecutor(preferredContainer?: string): Promise<PgToolExecutor> {
  if (await tryNativePgBinary("pg_dump")) {
    return { mode: "native", pgDumpBin: "pg_dump", pgRestoreBin: "pg_restore" };
  }

  const pg16UsrBin = "/usr/lib/postgresql/16/bin/pg_dump";
  if (await tryNativePgBinary(pg16UsrBin)) {
    return {
      mode: "native",
      pgDumpBin: pg16UsrBin,
      pgRestoreBin: "/usr/lib/postgresql/16/bin/pg_restore",
    };
  }

  const candidateContainer = preferredContainer || process.env.PG_DOCKER_CONTAINER;
  if (candidateContainer) {
    return { mode: "docker", dockerContainer: candidateContainer };
  }

  try {
    const { stdout } = await execFileAsync(
      "docker",
      ["ps", "--filter", "ancestor=postgres:16-alpine", "--format", "{{.ID}}"],
      { timeout: 5_000 },
    );
    const containerId = stdout
      .split(/\r?\n/)
      .map((s) => s.trim())
      .find(Boolean);
    if (containerId) {
      return { mode: "docker", dockerContainer: containerId };
    }
  } catch {
    // Fall through to error below.
  }

  throw new Error(
    "Neither PostgreSQL 16 native pg_dump nor a running postgres:16-alpine Docker container is available",
  );
}

function spawnCollect(params: {
  cmd: string;
  args: string[];
  env?: NodeJS.ProcessEnv;
  stdinBuffer?: Buffer;
  timeoutMs?: number;
}): Promise<{ stdout: Buffer; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(params.cmd, params.args, {
      env: params.env ?? process.env,
      stdio: ["pipe", "pipe", "pipe"],
    });

    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let settled = false;

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill("SIGKILL");
      reject(new Error(`${params.cmd} timed out after ${params.timeoutMs ?? 60_000}ms`));
    }, params.timeoutMs ?? 60_000);

    child.stdout.on("data", (chunk: Buffer) => stdoutChunks.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => stderrChunks.push(chunk));

    child.on("error", (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    });

    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const stderrText = Buffer.concat(stderrChunks).toString("utf8").trim();
      if (code !== 0) {
        reject(new Error(`${params.cmd} exited with code ${code}: ${stderrText.slice(0, 400)}`));
        return;
      }
      resolve({
        stdout: Buffer.concat(stdoutChunks),
        stderr: stderrText,
      });
    });

    if (params.stdinBuffer) {
      child.stdin.end(params.stdinBuffer);
    } else {
      child.stdin.end();
    }
  });
}

export interface PgDumpRestoreTools {
  dumpCustomArchive(databaseUrl: string): Promise<Buffer>;
  verifyArchiveList(archive: Buffer): Promise<{ tocEntriesCount: number }>;
  restoreCustomArchive(targetDatabaseUrl: string, archive: Buffer): Promise<void>;
}

export function createRealPgDumpRestoreTools(options?: {
  dockerContainer?: string;
}): PgDumpRestoreTools {
  return {
    async dumpCustomArchive(databaseUrl: string): Promise<Buffer> {
      const executor = await detectPgToolExecutor(options?.dockerContainer);
      const conn = parsePgConnectionUrl(databaseUrl);

      if (executor.mode === "native") {
        const { stdout } = await spawnCollect({
          cmd: executor.pgDumpBin ?? "pg_dump",
          args: [
            "--format=custom",
            "--compress=9",
            "--no-owner",
            "--no-privileges",
            "-h",
            conn.host,
            "-p",
            conn.port,
            "-U",
            conn.user,
            "-d",
            conn.database,
          ],
          env: { ...process.env, PGPASSWORD: conn.password },
          timeoutMs: 120_000,
        });
        return stdout;
      }

      const { stdout } = await spawnCollect({
        cmd: "docker",
        args: [
          "exec",
          "-i",
          "-e",
          `PGPASSWORD=${conn.password}`,
          executor.dockerContainer!,
          "pg_dump",
          "--format=custom",
          "--compress=9",
          "--no-owner",
          "--no-privileges",
          "-h",
          "127.0.0.1",
          "-p",
          "5432",
          "-U",
          conn.user,
          "-d",
          conn.database,
        ],
        timeoutMs: 120_000,
      });
      return stdout;
    },

    async verifyArchiveList(archive: Buffer): Promise<{ tocEntriesCount: number }> {
      if (archive.length === 0) {
        throw new Error("Backup archive is empty (0 bytes)");
      }
      const executor = await detectPgToolExecutor(options?.dockerContainer);
      const { stdout } =
        executor.mode === "native"
          ? await spawnCollect({
              cmd: executor.pgRestoreBin ?? "pg_restore",
              args: ["--list"],
              stdinBuffer: archive,
              timeoutMs: 30_000,
            })
          : await spawnCollect({
              cmd: "docker",
              args: ["exec", "-i", executor.dockerContainer!, "pg_restore", "--list"],
              stdinBuffer: archive,
              timeoutMs: 30_000,
            });

      const lines = stdout
        .toString("utf8")
        .split(/\r?\n/)
        .filter((line) => line.trim() !== "" && !line.trim().startsWith(";"));
      if (lines.length === 0) {
        throw new Error("pg_restore --list returned zero TOC entries");
      }
      return { tocEntriesCount: lines.length };
    },

    async restoreCustomArchive(targetDatabaseUrl: string, archive: Buffer): Promise<void> {
      const executor = await detectPgToolExecutor(options?.dockerContainer);
      const conn = parsePgConnectionUrl(targetDatabaseUrl);

      if (executor.mode === "native") {
        await spawnCollect({
          cmd: executor.pgRestoreBin ?? "pg_restore",
          args: [
            "--no-owner",
            "--no-privileges",
            "--exit-on-error",
            "-h",
            conn.host,
            "-p",
            conn.port,
            "-U",
            conn.user,
            "-d",
            conn.database,
          ],
          env: { ...process.env, PGPASSWORD: conn.password },
          stdinBuffer: archive,
          timeoutMs: 120_000,
        });
        return;
      }

      await spawnCollect({
        cmd: "docker",
        args: [
          "exec",
          "-i",
          "-e",
          `PGPASSWORD=${conn.password}`,
          executor.dockerContainer!,
          "pg_restore",
          "--no-owner",
          "--no-privileges",
          "--exit-on-error",
          "-h",
          "127.0.0.1",
          "-p",
          "5432",
          "-U",
          conn.user,
          "-d",
          conn.database,
        ],
        stdinBuffer: archive,
        timeoutMs: 120_000,
      });
    },
  };
}

function toBackupRunItem(row: typeof backupRuns.$inferSelect): BackupRunItem {
  return {
    id: row.id,
    backupDateBj: row.backupDateBj,
    target: row.target as BackupRunItem["target"],
    status: row.status as BackupRunItem["status"],
    storageKey: row.storageKey ?? null,
    sizeBytes: row.sizeBytes ?? null,
    verifiedOk: row.verifiedOk,
    errorSummary: row.errorSummary ?? null,
    startedAt: row.startedAt.toISOString(),
    finishedAt: row.finishedAt ? row.finishedAt.toISOString() : null,
  };
}

export interface RunPostgresBackupParams {
  db: AppDatabase;
  databaseUrl: string;
  storage: BackupArchiveStorage;
  pgTools?: PgDumpRestoreTools;
  backupEncryptionKey32B?: Buffer;
  alertDispatcher?: OpsAlertDispatcher;
  now?: Date;
}

export interface RunPostgresBackupResult {
  run: BackupRunItem;
  tocEntriesCount: number;
  prunedBackupKeys: string[];
}

/**
 * Execute daily PostgreSQL full backup per Tech Spec §4.2:
 * 1. Insert `backup_runs(status='running')`
 * 2. Run `pg_dump --format=custom --compress=9`
 * 3. Verify size > 0 and `pg_restore --list` integrity
 * 4. Encrypt with independent backup key (if configured) & upload to `backups/pg/<date>/<runId>.dump[.enc]`
 * 5. Apply 7d daily / 4w Sunday / 3m 1st-of-month retention pruning
 * 6. Update `backup_runs` to `succeeded` + `verified_ok=true` (or on error mark `failed` & fire immediate alert)
 */
export async function runPostgresBackup(
  params: RunPostgresBackupParams,
): Promise<RunPostgresBackupResult> {
  const now = params.now ?? new Date();
  const backupDateBj = todayBeijingDate(now);
  const pgTools = params.pgTools ?? createRealPgDumpRestoreTools();

  const [created] = await params.db
    .insert(backupRuns)
    .values({
      backupDateBj,
      target: "postgres",
      status: "running",
      verifiedOk: false,
      startedAt: now,
    })
    .returning();

  if (!created) {
    throw new Error("Failed to create backup_runs row");
  }

  try {
    const rawDump = await pgTools.dumpCustomArchive(params.databaseUrl);
    if (rawDump.length <= 0) {
      throw new Error("pg_dump produced empty 0-byte archive");
    }

    const { tocEntriesCount } = await pgTools.verifyArchiveList(rawDump);

    const isEncrypted = Boolean(params.backupEncryptionKey32B);
    const payloadToStore = params.backupEncryptionKey32B
      ? encryptBackupArchive(rawDump, params.backupEncryptionKey32B)
      : rawDump;

    const ext = isEncrypted ? "dump.enc" : "dump";
    const storageKey = `${BACKUP_PREFIX}${backupDateBj}/${created.id}.${ext}`;

    await params.storage.putBackupArchive(storageKey, payloadToStore);

    const finishedAt = new Date();
    const [updated] = await params.db
      .update(backupRuns)
      .set({
        status: "succeeded",
        storageKey,
        sizeBytes: payloadToStore.length,
        verifiedOk: true,
        errorSummary: null,
        finishedAt,
      })
      .where(eq(backupRuns.id, created.id))
      .returning();

    // Enforce retention policy on existing backups/pg/ objects
    const listed = await params.storage.listBackupArchives(BACKUP_PREFIX);
    const entries = listed
      .map((obj) => {
        const dt = extractBackupDateFromKey(obj.storageKey);
        return dt ? { storageKey: obj.storageKey, backupDateBj: dt } : null;
      })
      .filter((x): x is { storageKey: string; backupDateBj: string } => x !== null);

    const decision = evaluateBackupRetention(entries, backupDateBj);
    const prunedBackupKeys: string[] = [];
    for (const entry of decision.pruned) {
      if (entry.storageKey === storageKey) continue;
      await params.storage.deleteBackupArchive(entry.storageKey);
      prunedBackupKeys.push(entry.storageKey);
    }

    return {
      run: toBackupRunItem(updated!),
      tocEntriesCount,
      prunedBackupKeys,
    };
  } catch (error) {
    const safeMessage = sanitizeErrorMessage(error);
    const finishedAt = new Date();
    const [failedRow] = await params.db
      .update(backupRuns)
      .set({
        status: "failed",
        verifiedOk: false,
        errorSummary: safeMessage,
        finishedAt,
      })
      .where(eq(backupRuns.id, created.id))
      .returning();

    if (params.alertDispatcher) {
      await params.alertDispatcher.send({
        severity: "critical",
        reason: "BACKUP_FAILED",
        backupDateBj,
        backupRunId: created.id,
        message: safeMessage,
      });
    }

    return {
      run: toBackupRunItem(failedRow!),
      tocEntriesCount: 0,
      prunedBackupKeys: [],
    };
  }
}

/**
 * 04:00 Asia/Shanghai missed-run monitor (Tech Spec §4.2):
 * Verifies today has at least one `postgres` backup with `status = 'succeeded' AND verified_ok = true`.
 * Fires high-priority alert immediately if missing.
 */
export async function runBackupMonitorCheck(params: {
  db: AppDatabase;
  alertDispatcher?: OpsAlertDispatcher;
  now?: Date;
}): Promise<{ ok: boolean; todayDateBj: string; alerted: boolean }> {
  const now = params.now ?? new Date();
  const rows = await params.db
    .select()
    .from(backupRuns)
    .orderBy(desc(backupRuns.startedAt))
    .limit(20);

  const evaluation = evaluateBackupHealth({
    runs: rows.map(toBackupRunItem),
    now,
    forceMissedCheck: true,
  });

  if (evaluation.hasVerifiedTodayBackup) {
    return { ok: true, todayDateBj: evaluation.todayDateBj, alerted: false };
  }

  if (params.alertDispatcher && evaluation.alertReason) {
    await params.alertDispatcher.send({
      severity: "critical",
      reason: evaluation.alertReason,
      backupDateBj: evaluation.todayDateBj,
      backupRunId: evaluation.latestRun?.id,
      message:
        evaluation.alertMessage ??
        `Missing verified PostgreSQL backup for ${evaluation.todayDateBj}`,
    });
  }

  return {
    ok: false,
    todayDateBj: evaluation.todayDateBj,
    alerted: Boolean(params.alertDispatcher && evaluation.alertReason),
  };
}

const DRILL_CHECK_TABLES = [
  "users",
  "accounts",
  "tasks",
  "task_releases",
  "release_assets",
  "media_assets",
  "backup_runs",
] as const;

async function countTableRows(db: AppDatabase, tableName: string): Promise<number> {
  const res = await db.execute(sql.raw(`SELECT COUNT(*)::int AS cnt FROM "${tableName}"`));
  const first = (res.rows as Array<{ cnt?: number }>)[0];
  return Number(first?.cnt ?? 0);
}

/**
 * Automated Restore Drill (Tech Spec §4.2):
 * 1. Fetches latest verified backup archive (or specified storageKey)
 * 2. Decrypts (if `.enc`) and verifies `pg_restore --list`
 * 3. Creates an isolated scratch database on the PostgreSQL server
 * 4. Runs full `pg_restore` into the scratch database
 * 5. Compares row counts for core business tables, verifies FK constraints exist,
 *    and proves a cross-owner composite FK forgery INSERT is rejected inside the restored DB
 * 6. Drops the scratch database unconditionally in `finally`
 */
export async function runPostgresRestoreDrill(params: {
  sourceDb: AppDatabase;
  databaseUrl: string;
  storage: BackupArchiveStorage;
  storageKey?: string;
  backupRunId?: string;
  backupEncryptionKey32B?: Buffer;
  pgTools?: PgDumpRestoreTools;
}): Promise<RestoreDrillReport> {
  const startedAt = Date.now();
  const pgTools = params.pgTools ?? createRealPgDumpRestoreTools();

  let targetKey: string | undefined = params.storageKey;
  let backupRunId: string | null = params.backupRunId ?? null;

  if (!targetKey) {
    const [latestVerified] = await params.sourceDb
      .select()
      .from(backupRuns)
      .where(sql`${backupRuns.target} = 'postgres' AND ${backupRuns.status} = 'succeeded' AND ${backupRuns.verifiedOk} = true`)
      .orderBy(desc(backupRuns.startedAt))
      .limit(1);

    if (!latestVerified?.storageKey) {
      throw new Error("No verified PostgreSQL backup run found for restore drill");
    }
    targetKey = latestVerified.storageKey;
    backupRunId = latestVerified.id;
  }

  const resolvedTargetKey: string = targetKey;
  const storedBytes = await params.storage.getBackupArchive(resolvedTargetKey);
  const rawArchive = resolvedTargetKey.endsWith(".enc")
    ? decryptBackupArchive(
        storedBytes,
        params.backupEncryptionKey32B ??
          (() => {
            throw new Error("Encrypted backup archive requires backupEncryptionKey32B for restore drill");
          })(),
      )
    : storedBytes;

  const { tocEntriesCount } = await pgTools.verifyArchiveList(rawArchive);

  // Capture source row counts BEFORE creating scratch DB
  const sourceCounts = new Map<string, number>();
  for (const table of DRILL_CHECK_TABLES) {
    sourceCounts.set(table, await countTableRows(params.sourceDb, table));
  }

  const suffix = `${Date.now().toString(36)}_${randomBytes(3).toString("hex")}`;
  const drillDbName = `work_image_restore_drill_${suffix}`;

  const adminUrl = new URL(params.databaseUrl);
  adminUrl.pathname = "/postgres";
  const drillUrl = new URL(params.databaseUrl);
  drillUrl.pathname = `/${drillDbName}`;

  const adminPool = createDbPool(adminUrl.toString(), 4);
  const adminDb = createDb(adminPool);
  let drillPool: ReturnType<typeof createDbPool> | null = null;

  try {
    await adminDb.execute(sql.raw(`CREATE DATABASE "${drillDbName}"`));

    await pgTools.restoreCustomArchive(drillUrl.toString(), rawArchive);

    drillPool = createDbPool(drillUrl.toString(), 4);
    const drillDb = createDb(drillPool);

    const tableChecks: RestoreDrillTableCheck[] = [];
    for (const table of DRILL_CHECK_TABLES) {
      const sourceRows = sourceCounts.get(table) ?? 0;
      const restoredRows = await countTableRows(drillDb, table);
      tableChecks.push({
        table,
        sourceRows,
        restoredRows,
        matched: restoredRows === sourceRows,
      });
    }

    const fkRes = await drillDb.execute(
      sql.raw(
        `SELECT COUNT(*)::int AS cnt FROM pg_constraint WHERE contype = 'f' AND connamespace = 'public'::regnamespace`,
      ),
    );
    const foreignKeyConstraintCount = Number(
      ((fkRes.rows as Array<{ cnt?: number }>)[0]?.cnt) ?? 0,
    );

    // Composite FK attack check inside the restored database:
    // Attempting to insert a task with nonexistent/mismatched (account_id, owner_user_id, platform) MUST fail with 23503!
    let crossOwnerFkAttackBlocked = false;
    try {
      await drillDb.execute(
        sql.raw(`
          INSERT INTO tasks (id, owner_user_id, platform, account_id)
          VALUES (
            '00000000-0000-4000-8000-000000000099',
            '00000000-0000-4000-8000-000000000091',
            'xhs',
            '00000000-0000-4000-8000-000000000092'
          )
        `),
      );
    } catch (err) {
      const pgErr = err as { code?: string; cause?: { code?: string } };
      const code = pgErr.code ?? pgErr.cause?.code;
      if (code === "23503") {
        crossOwnerFkAttackBlocked = true;
      }
    }

    const allTablesMatched = tableChecks.every((c) => c.matched);
    const ok = allTablesMatched && foreignKeyConstraintCount > 0 && crossOwnerFkAttackBlocked;

    return {
      ok,
      backupRunId,
      storageKey: resolvedTargetKey,
      restoredDatabase: drillDbName,
      tocEntriesCount,
      foreignKeyConstraintCount,
      crossOwnerFkAttackBlocked,
      tableChecks,
      durationMs: Date.now() - startedAt,
    };
  } finally {
    if (drillPool) {
      await drillPool.end().catch(() => undefined);
    }
    // Terminate any lingering connections to the scratch DB and drop it cleanly
    await adminDb
      .execute(
        sql.raw(
          `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '${drillDbName}' AND pid <> pg_backend_pid()`,
        ),
      )
      .catch(() => undefined);
    await adminDb
      .execute(sql.raw(`DROP DATABASE IF EXISTS "${drillDbName}"`))
      .catch(() => undefined);
    await adminPool.end().catch(() => undefined);
  }
}
