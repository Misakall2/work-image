import assert from "node:assert/strict";
import { createDbPool } from "./client.js";
import { resetDatabaseSchema, runMigrations } from "./migrate-runner.js";

interface PgErrorLike {
  code?: string;
  constraint?: string;
}

async function expectPgError(
  fn: () => Promise<unknown>,
  expectedCode: string,
  label: string,
): Promise<void> {
  try {
    await fn();
  } catch (error) {
    const pgErr = error as PgErrorLike;
    assert.equal(
      pgErr.code,
      expectedCode,
      `[${label}] Expected PG error code ${expectedCode}, got ${String(pgErr.code)} (${String(error)})`,
    );
    return;
  }
  assert.fail(`[${label}] Expected PG error ${expectedCode}, but query succeeded`);
}

async function main(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error("DATABASE_URL is required for PostgreSQL 16 freeze-gate verification");
  }

  // 1. Fresh empty DB migration + idempotent re-run
  await resetDatabaseSchema(databaseUrl);
  await runMigrations(databaseUrl);
  await runMigrations(databaseUrl);

  const pool = createDbPool(databaseUrl, 4);
  const sha = (ch: string) => ch.repeat(64);

  try {
    const tablesRes = await pool.query(
      "SELECT count(*)::int AS cnt FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE'",
    );
    const tableCount = (tablesRes.rows[0] as { cnt: number }).cnt;
    assert.equal(tableCount, 37, `Expected 37 public tables, found ${tableCount}`);
    console.log(`PASS [1/8]: Fresh empty DB migration created all ${tableCount} tables cleanly.`);

    // Seed two isolated users
    const userARes = await pool.query(
      "INSERT INTO users (username, password_hash) VALUES ('owner_a', 'argon2id$stub_a') RETURNING id",
    );
    const userBRes = await pool.query(
      "INSERT INTO users (username, password_hash) VALUES ('owner_b', 'argon2id$stub_b') RETURNING id",
    );
    const userA = (userARes.rows[0] as { id: string }).id;
    const userB = (userBRes.rows[0] as { id: string }).id;

    // Phone groups + devices + CHECK constraint
    const groupARes = await pool.query(
      "INSERT INTO phone_groups (owner_user_id, name) VALUES ($1, 'Phone Group A') RETURNING id",
      [userA],
    );
    const groupA = (groupARes.rows[0] as { id: string }).id;

    await expectPgError(
      () =>
        pool.query(
          "INSERT INTO devices (owner_user_id, device_type, phone_group_id, device_name) VALUES ($1, 'mobile', NULL, 'Invalid Mobile')",
          [userA],
        ),
      "23514",
      "mobile device without phone_group_id must fail CHECK",
    );

    await expectPgError(
      () =>
        pool.query(
          "INSERT INTO devices (owner_user_id, device_type, phone_group_id, device_name) VALUES ($1, 'mobile', $2, 'Cross-User Mobile')",
          [userB, groupA],
        ),
      "23503",
      "cross-user phone_group_id on devices must fail composite FK",
    );

    const deviceARes = await pool.query(
      "INSERT INTO devices (owner_user_id, device_type, phone_group_id, device_name) VALUES ($1, 'mobile', $2, 'Xiaomi 1') RETURNING id",
      [userA, groupA],
    );
    const deviceA = (deviceARes.rows[0] as { id: string }).id;

    await expectPgError(
      () =>
        pool.query(
          "INSERT INTO user_sessions (user_id, device_id, session_token_hash, csrf_token_hash, expires_at, idle_expires_at) VALUES ($1, $2, $3, $4, NOW() + interval '1 day', NOW() + interval '1 day')",
          [userB, deviceA, sha("1"), sha("2")],
        ),
      "23503",
      "cross-user user_sessions referencing userA device must fail composite FK",
    );
    console.log("PASS [2/8]: Device CHECK & cross-user device/session composite FKs verified.");

    // Accounts for userA (accA1 xhs, accA2 xhs, accADouyin douyin) and userB
    const accA1 = (
      (
        await pool.query(
          "INSERT INTO accounts (owner_user_id, platform, platform_account_code, nickname, phone_group_id) VALUES ($1, 'xhs', 'XHS_001', '杭州老王瓦工', $2) RETURNING id",
          [userA, groupA],
        )
      ).rows[0] as { id: string }
    ).id;
    const accA2 = (
      (
        await pool.query(
          "INSERT INTO accounts (owner_user_id, platform, platform_account_code, nickname, phone_group_id) VALUES ($1, 'xhs', 'XHS_002', '杭州老王瓦工', $2) RETURNING id",
          [userA, groupA],
        )
      ).rows[0] as { id: string }
    ).id;
    const accADouyin = (
      (
        await pool.query(
          "INSERT INTO accounts (owner_user_id, platform, platform_account_code, nickname) VALUES ($1, 'douyin', 'DY_001', '老王工长') RETURNING id",
          [userA],
        )
      ).rows[0] as { id: string }
    ).id;
    const accB1 = (
      (
        await pool.query(
          "INSERT INTO accounts (owner_user_id, platform, platform_account_code, nickname) VALUES ($1, 'xhs', 'XHS_B01', '同行账号') RETURNING id",
          [userB],
        )
      ).rows[0] as { id: string }
    ).id;

    // 3. Patrol run + reference_posts 4-column ON CONFLICT + deferred back-pointers
    const patrolRunA = (
      (
        await pool.query(
          "INSERT INTO patrol_runs (owner_user_id, platform, mode, adapter_name) VALUES ($1, 'xhs', 'manual_boot', 'mock_adapter') RETURNING id",
          [userA],
        )
      ).rows[0] as { id: string }
    ).id;

    const refPost1 = (
      (
        await pool.query(
          `INSERT INTO reference_posts (owner_user_id, platform, account_id, platform_post_id, source_type, title, body, body_fetch_status)
           VALUES ($1, 'xhs', $2, 'post_1001', 'patrol', '卫生间贴砖避坑', '人工补录完整正文', 'manual_filled')
           ON CONFLICT (owner_user_id, platform, account_id, platform_post_id)
           DO UPDATE SET title = EXCLUDED.title, body = CASE WHEN reference_posts.body_fetch_status = 'manual_filled' THEN reference_posts.body ELSE EXCLUDED.body END
           RETURNING id`,
          [userA, accA1],
        )
      ).rows[0] as { id: string }
    ).id;

    // Re-upsert same 4 columns with missing body: must update existing row & preserve manual_filled body
    const refPostUpsert = (
      await pool.query(
        `INSERT INTO reference_posts (owner_user_id, platform, account_id, platform_post_id, source_type, title, body, body_fetch_status)
         VALUES ($1, 'xhs', $2, 'post_1001', 'patrol', '卫生间贴砖避坑V2', NULL, 'missing')
         ON CONFLICT (owner_user_id, platform, account_id, platform_post_id)
         DO UPDATE SET title = EXCLUDED.title, body = CASE WHEN reference_posts.body_fetch_status = 'manual_filled' THEN reference_posts.body ELSE EXCLUDED.body END
         RETURNING id, body, body_fetch_status`,
        [userA, accA1],
      )
    ).rows[0] as { id: string; body: string; body_fetch_status: string };
    assert.equal(refPostUpsert.id, refPost1);
    assert.equal(refPostUpsert.body, "人工补录完整正文");
    assert.equal(refPostUpsert.body_fetch_status, "manual_filled");

    const refRev1 = (
      (
        await pool.query(
          `INSERT INTO reference_post_revisions (owner_user_id, post_id, platform, revision_no, source, title, body, content_hash, actor_user_id, patrol_run_id)
           VALUES ($1, $2, 'xhs', 1, 'manual_fill', '卫生间贴砖避坑', '人工补录完整正文', $3, $1, $4) RETURNING id`,
          [userA, refPost1, sha("a"), patrolRunA],
        )
      ).rows[0] as { id: string }
    ).id;

    const snap1 = (
      (
        await pool.query(
          `INSERT INTO post_metric_snapshots (owner_user_id, platform, post_id, patrol_run_id, observation_attempt_no, observed_at, observed_date_bj, day_age, likes_count, comments_count, is_initial_ingest)
           VALUES ($1, 'xhs', $2, $3, 1, NOW(), '2026-11-27', 1, 20, 4, true) RETURNING id`,
          [userA, refPost1, patrolRunA],
        )
      ).rows[0] as { id: string }
    ).id;

    await pool.query(
      "UPDATE reference_posts SET current_revision_id = $1, first_snapshot_id = $2, latest_snapshot_id = $2 WHERE id = $3",
      [refRev1, snap1, refPost1],
    );
    console.log("PASS [3/8]: reference_posts 4-col ON CONFLICT & deferred back-pointer FKs verified.");

    // 4. Cross-account & cross-platform reference reuse vs cross-user rejection
    const taskA1 = (
      (
        await pool.query(
          `INSERT INTO tasks (owner_user_id, platform, account_id, reference_post_id, reference_post_revision_id)
           VALUES ($1, 'xhs', $2, $3, $4) RETURNING id`,
          [userA, accA2, refPost1, refRev1],
        )
      ).rows[0] as { id: string }
    ).id;

    const taskADouyin = (
      (
        await pool.query(
          `INSERT INTO tasks (owner_user_id, platform, account_id, reference_post_id, reference_post_revision_id)
           VALUES ($1, 'douyin', $2, $3, $4) RETURNING id`,
          [userA, accADouyin, refPost1, refRev1],
        )
      ).rows[0] as { id: string }
    ).id;
    assert.ok(taskADouyin);

    await expectPgError(
      () =>
        pool.query(
          `INSERT INTO tasks (owner_user_id, platform, account_id, reference_post_id, reference_post_revision_id)
           VALUES ($1, 'xhs', $2, $3, $4)`,
          [userB, accB1, refPost1, refRev1],
        ),
      "23503",
      "cross-user reference_post reuse must fail composite FK",
    );
    console.log(
      "PASS [4/8]: Cross-account & cross-platform reference reuse allowed; cross-user reuse blocked.",
    );

    // 5. Image generation attempts active partial unique index + explicit retry + circular FKs
    const taskA2 = (
      (
        await pool.query(
          "INSERT INTO tasks (owner_user_id, platform, account_id) VALUES ($1, 'xhs', $2) RETURNING id",
          [userA, accA2],
        )
      ).rows[0] as { id: string }
    ).id;

    const slotA1 = (
      (
        await pool.query(
          "INSERT INTO task_image_slots (task_id, owner_user_id, slot_type, sort_order, is_cover) VALUES ($1, $2, 'before', 1, true) RETURNING id",
          [taskA1, userA],
        )
      ).rows[0] as { id: string }
    ).id;

    const attempt1 = (
      (
        await pool.query(
          `INSERT INTO image_generation_attempts
             (task_id, owner_user_id, slot_id, attempt_no, idempotency_key, endpoint_type, prompt_hash, rendered_prompt, ref_asset_id, slot_epoch_at_start, status)
           VALUES ($1, $2, $3, 1, $4, 'generations', $5, 'tile bathroom before', NULL, 1, 'running')
           RETURNING id`,
          [taskA1, userA, slotA1, sha("3"), sha("4")],
        )
      ).rows[0] as { id: string }
    ).id;

    // Duplicate active attempt (same task/slot/prompt_hash/ref_asset_id NULL/epoch) must fail uq_active_image_attempt
    await expectPgError(
      () =>
        pool.query(
          `INSERT INTO image_generation_attempts
             (task_id, owner_user_id, slot_id, attempt_no, idempotency_key, endpoint_type, prompt_hash, rendered_prompt, ref_asset_id, slot_epoch_at_start, status)
           VALUES ($1, $2, $3, 2, $4, 'generations', $5, 'tile bathroom before', NULL, 1, 'queued')`,
          [taskA1, userA, slotA1, sha("5"), sha("4")],
        ),
      "23505",
      "concurrent active image attempt must hit uq_active_image_attempt",
    );

    // Transition attempt 1 to uncertain_timeout -> explicit retry with attempt_no = 2 succeeds
    await pool.query("UPDATE image_generation_attempts SET status = 'uncertain_timeout' WHERE id = $1", [
      attempt1,
    ]);
    const attempt2 = (
      (
        await pool.query(
          `INSERT INTO image_generation_attempts
             (task_id, owner_user_id, slot_id, attempt_no, idempotency_key, endpoint_type, prompt_hash, rendered_prompt, ref_asset_id, slot_epoch_at_start, status)
           VALUES ($1, $2, $3, 2, $4, 'generations', $5, 'tile bathroom before', NULL, 1, 'succeeded')
           RETURNING id`,
          [taskA1, userA, slotA1, sha("6"), sha("4")],
        )
      ).rows[0] as { id: string }
    ).id;

    const assetA1 = (
      (
        await pool.query(
          `INSERT INTO media_assets (task_id, owner_user_id, slot_id, attempt_id, storage_key, sha256, mime_type, width, height, file_size, asset_kind)
           VALUES ($1, $2, $3, $4, 'assets/a1.png', $5, 'image/png', 1024, 1024, 204800, 'before')
           RETURNING id`,
          [taskA1, userA, slotA1, attempt2, sha("7")],
        )
      ).rows[0] as { id: string }
    ).id;
    const assetA2 = (
      (
        await pool.query(
          `INSERT INTO media_assets (task_id, owner_user_id, storage_key, sha256, mime_type, width, height, file_size, asset_kind)
           VALUES ($1, $2, 'assets/a2.png', $3, 'image/png', 1024, 1024, 204800, 'standalone')
           RETURNING id`,
          [taskA2, userA, sha("8")],
        )
      ).rows[0] as { id: string }
    ).id;

    await pool.query("UPDATE task_image_slots SET selected_asset_id = $1 WHERE id = $2", [
      assetA1,
      slotA1,
    ]);
    console.log(
      "PASS [5/8]: uq_active_image_attempt concurrency guard, uncertain_timeout retry & circular asset FKs verified.",
    );

    // 6. daily_schedules unique constraint & daily_schedule_events audit
    const sched1 = (
      (
        await pool.query(
          `INSERT INTO daily_schedules (owner_user_id, account_id, platform, schedule_date, task_id, updated_by_device_id)
           VALUES ($1, $2, 'xhs', '2026-11-27', $3, $4) RETURNING id`,
          [userA, accA2, taskA1, deviceA],
        )
      ).rows[0] as { id: string }
    ).id;

    await expectPgError(
      () =>
        pool.query(
          `INSERT INTO daily_schedules (owner_user_id, account_id, platform, schedule_date, task_id)
           VALUES ($1, $2, 'xhs', '2026-11-27', $3)`,
          [userA, accA2, taskA2],
        ),
      "23505",
      "duplicate daily schedule for same account+platform+date must fail",
    );

    await pool.query(
      `INSERT INTO daily_schedule_events (owner_user_id, schedule_id, account_id, platform, schedule_date, event_type, new_task_id, actor_user_id, actor_device_id)
       VALUES ($1, $2, $3, 'xhs', '2026-11-27', 'created', $4, $1, $5)`,
      [userA, sched1, accA2, taskA1, deviceA],
    );
    console.log("PASS [6/8]: daily_schedules uniqueness & daily_schedule_events audit FK verified.");

    // 7. task_releases + release_assets dual composite FK + ON DELETE RESTRICT + publish_records 3 uniques
    const copyVer1 = (
      (
        await pool.query(
          `INSERT INTO task_copy_versions (task_id, owner_user_id, version_no, version_kind, is_current, title, body, content_hash)
           VALUES ($1, $2, 1, 'released', true, '标题V1', '正文V1', $3) RETURNING id`,
          [taskA1, userA, sha("b")],
        )
      ).rows[0] as { id: string }
    ).id;

    const releaseV1 = (
      (
        await pool.query(
          `INSERT INTO task_releases (owner_user_id, platform, account_id, task_id, release_no, copy_version_id, content_hash, title_snapshot, body_snapshot, quote_version, release_status, approved_date_bj)
           VALUES ($1, 'xhs', $2, $3, 1, $4, $5, '标题V1', '正文V1', 1, 'active', '2026-11-27') RETURNING id`,
          [userA, accA2, taskA1, copyVer1, sha("b")],
        )
      ).rows[0] as { id: string }
    ).id;

    await pool.query("UPDATE tasks SET active_release_id = $1 WHERE id = $2", [releaseV1, taskA1]);

    // Attach asset from taskA1 -> succeeds; attach asset from taskA2 -> must fail dual composite FK
    await pool.query(
      `INSERT INTO release_assets (release_id, owner_user_id, task_id, asset_id, sort_order, is_cover)
       VALUES ($1, $2, $3, $4, 1, true)`,
      [releaseV1, userA, taskA1, assetA1],
    );

    await expectPgError(
      () =>
        pool.query(
          `INSERT INTO release_assets (release_id, owner_user_id, task_id, asset_id, sort_order, is_cover)
           VALUES ($1, $2, $3, $4, 2, false)`,
          [releaseV1, userA, taskA1, assetA2],
        ),
      "23503",
      "release_assets cross-task asset_id must fail dual composite FK",
    );

    // Deleting released asset must fail ON DELETE RESTRICT
    await expectPgError(
      () => pool.query("DELETE FROM media_assets WHERE id = $1", [assetA1]),
      "23503",
      "deleting media_asset referenced by release_assets must fail ON DELETE RESTRICT",
    );

    // Suspend V1 & approve V2 to test multi-release publish_records 3 unique constraints
    await pool.query("UPDATE task_releases SET release_status = 'superseded' WHERE id = $1", [
      releaseV1,
    ]);
    const releaseV2 = (
      (
        await pool.query(
          `INSERT INTO task_releases (owner_user_id, platform, account_id, task_id, release_no, copy_version_id, content_hash, title_snapshot, body_snapshot, quote_version, release_status, approved_date_bj)
           VALUES ($1, 'xhs', $2, $3, 2, $4, $5, '标题V2', '正文V2', 2, 'active', '2026-11-27') RETURNING id`,
          [userA, accA2, taskA1, copyVer1, sha("b")],
        )
      ).rows[0] as { id: string }
    ).id;

    await pool.query(
      `INSERT INTO publish_records (owner_user_id, platform, account_id, task_id, release_id, is_primary, confirm_method, platform_post_id)
       VALUES ($1, 'xhs', $2, $3, $4, true, 'manual', 'xhs_live_post_001')`,
      [userA, accA2, taskA1, releaseV1],
    );

    // Unique 1: duplicate release_id
    await expectPgError(
      () =>
        pool.query(
          `INSERT INTO publish_records (owner_user_id, platform, account_id, task_id, release_id, is_primary, confirm_method, platform_post_id)
           VALUES ($1, 'xhs', $2, $3, $4, false, 'manual', 'xhs_live_post_002')`,
          [userA, accA2, taskA1, releaseV1],
        ),
      "23505",
      "publish_records duplicate release_id must fail",
    );

    // Unique 2: duplicate primary publish for same task + platform
    await expectPgError(
      () =>
        pool.query(
          `INSERT INTO publish_records (owner_user_id, platform, account_id, task_id, release_id, is_primary, confirm_method, platform_post_id)
           VALUES ($1, 'xhs', $2, $3, $4, true, 'manual', 'xhs_live_post_002')`,
          [userA, accA2, taskA1, releaseV2],
        ),
      "23505",
      "publish_records second primary on same task+platform must fail",
    );

    // Unique 3: duplicate platform_post_id even with is_primary = false
    await expectPgError(
      () =>
        pool.query(
          `INSERT INTO publish_records (owner_user_id, platform, account_id, task_id, release_id, is_primary, confirm_method, platform_post_id)
           VALUES ($1, 'xhs', $2, $3, $4, false, 'manual', 'xhs_live_post_001')`,
          [userA, accA2, taskA1, releaseV2],
        ),
      "23505",
      "publish_records duplicate (platform, platform_post_id) must fail",
    );

    // Secondary release with distinct platform_post_id succeeds (future extensibility verified!)
    await pool.query(
      `INSERT INTO publish_records (owner_user_id, platform, account_id, task_id, release_id, is_primary, confirm_method, platform_post_id)
       VALUES ($1, 'xhs', $2, $3, $4, false, 'manual', 'xhs_live_post_002')`,
      [userA, accA2, taskA1, releaseV2],
    );
    console.log(
      "PASS [7/8]: release_assets dual composite FKs, ON DELETE RESTRICT & publish_records 3 uniques verified.",
    );

    // 8. Strict publish_match_candidates same-account matched_post_id FK + button_bindings XOR CHECK
    await expectPgError(
      () =>
        pool.query(
          `INSERT INTO publish_match_candidates (owner_user_id, platform, account_id, task_id, matched_release_id, matched_post_id, similarity_score)
           VALUES ($1, 'xhs', $2, $3, $4, $5, 0.92)`,
          [userA, accA2, taskA1, releaseV1, refPost1],
        ),
      "23503",
      "publish_match_candidates matched_post_id from different account (accA1 vs accA2) must fail composite FK",
    );

    const tplA = (
      (
        await pool.query(
          "INSERT INTO templates (owner_user_id, kind, name) VALUES ($1, 'skill', 'Doubao Skill') RETURNING id",
          [userA],
        )
      ).rows[0] as { id: string }
    ).id;
    const connA = (
      (
        await pool.query(
          "INSERT INTO tool_connections (owner_user_id, kind, name, base_url, credential_key_version, encrypted_credentials) VALUES ($1, 'remote_mcp', 'MCP Check', 'https://mcp.example.invalid', 1, $2) RETURNING id",
          [userA, Buffer.from("010001mockcipher", "utf8")],
        )
      ).rows[0] as { id: string }
    ).id;

    await expectPgError(
      () =>
        pool.query(
          `INSERT INTO button_bindings (owner_user_id, button_key, target_type, target_template_id, target_connection_id)
           VALUES ($1, 'check_copy', 'mcp', $2, $3)`,
          [userA, tplA, connA],
        ),
      "23514",
      "button_bindings violating target XOR CHECK must fail",
    );
    console.log(
      "PASS [8/8]: publish_match_candidates strict same-account FK & button_bindings XOR CHECK verified.",
    );
    console.log("ALL 8 PG 16 DDL FREEZE-GATE CHECKS PASSED.");
  } finally {
    await pool.end();
  }
}

void main().catch((error) => {
  console.error("PG 16 DDL freeze-gate verification failed:", error);
  process.exitCode = 1;
});
