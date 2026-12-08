import assert from "node:assert/strict";
import { createDb, createDbPool, resetDatabaseSchema, runMigrations, users } from "@work-image/db";
import {
  AccountImportCommitResponseSchema,
  AccountImportPreviewResponseSchema,
  AccountListResponseSchema,
  AccountResponseSchema,
  AccountsSummaryResponseSchema,
  AuthSecurityErrorSchema,
  AuthSessionResponseSchema,
  GenericApiErrorSchema,
  ProfileBackfillResponseSchema,
  UpdatePostingListResponseSchema,
} from "@work-image/shared";
import { buildApp } from "../app.js";
import { parseAllowedOrigins, resolveCsrfHmacKey } from "../auth/csrf.js";
import { hashPassword } from "../auth/password.js";
import { buildStoreZip } from "../claims/zip-store.js";
import type { ProfileExactMatchAdapter } from "./profile-match-adapter.js";

function extractCookieValue(setCookieHeader: string | string[] | undefined, name: string): string {
  const list = Array.isArray(setCookieHeader)
    ? setCookieHeader
    : setCookieHeader
      ? [setCookieHeader]
      : [];
  for (const entry of list) {
    const firstPart = entry.split(";")[0]?.trim() ?? "";
    if (firstPart.startsWith(`${name}=`)) {
      return firstPart.slice(name.length + 1);
    }
  }
  throw new Error(`Cookie ${name} not found in Set-Cookie header`);
}

function buildTestXlsx(rows: string[][]): Buffer {
  const sharedStrings: string[] = [];
  const sharedMap = new Map<string, number>();

  const getSharedIdx = (text: string): number => {
    const existing = sharedMap.get(text);
    if (existing !== undefined) return existing;
    const idx = sharedStrings.length;
    sharedStrings.push(text);
    sharedMap.set(text, idx);
    return idx;
  };

  const escapeXml = (s: string) =>
    s
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");

  const colLetter = (idx: number) => String.fromCharCode(65 + idx);

  const sheetRowsXml = rows
    .map((cells, rIdx) => {
      const cellsXml = cells
        .map((cell, cIdx) => {
          if (cell === "") return "";
          const ref = `${colLetter(cIdx)}${rIdx + 1}`;
          const sIdx = getSharedIdx(cell);
          return `<c r="${ref}" t="s"><v>${sIdx}</v></c>`;
        })
        .join("");
      return `<row r="${rIdx + 1}">${cellsXml}</row>`;
    })
    .join("");

  const sharedStringsXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${sharedStrings.length}" uniqueCount="${sharedStrings.length}">` +
    sharedStrings.map((s) => `<si><t>${escapeXml(s)}</t></si>`).join("") +
    `</sst>`;

  const sheetXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${sheetRowsXml}</sheetData></worksheet>`;

  const workbookXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>`;

  const relsXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`;

  return buildStoreZip([
    { name: "xl/workbook.xml", data: Buffer.from(workbookXml, "utf8") },
    { name: "xl/_rels/workbook.xml.rels", data: Buffer.from(relsXml, "utf8") },
    { name: "xl/sharedStrings.xml", data: Buffer.from(sharedStringsXml, "utf8") },
    { name: "xl/worksheets/sheet1.xml", data: Buffer.from(sheetXml, "utf8") },
  ]);
}

async function main(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error("DATABASE_URL is required for accounts integration test");
  }

  await resetDatabaseSchema(databaseUrl);
  await runMigrations(databaseUrl);

  const pool = createDbPool(databaseUrl, 4);
  const db = createDb(pool);

  const authConfig = {
    cookieName: "wi_session",
    cookieSecure: false,
    absoluteTtlDays: 30,
    idleTtlDays: 7,
    csrfHmacKey: resolveCsrfHmacKey("CHANGE_ME_BASE64_32_BYTE_CSRF_HMAC_KEY"),
    allowedOrigins: parseAllowedOrigins("http://localhost:3000"),
  };

  const healthDeps = {
    checkDatabase: async () => ({ status: "ok" as const, latencyMs: 1 }),
    checkStorage: async () => ({ status: "ok" as const, latencyMs: 1 }),
    checkQueue: async () => ({ status: "ok" as const, latencyMs: 1 }),
  };

  // Default app (ADR-0001 NoopProfileExactMatchAdapter)
  const app = buildApp({
    logLevel: "silent",
    db,
    authConfig,
    healthDeps,
  });

  // Mock exact-match app for PRD §7.1 50-account exact-match & nickname-only rejection verification
  const mockMatchAdapter: ProfileExactMatchAdapter = {
    supportsExactProfileMatch: true,
    async lookupCandidates({ platformAccountCode, nickname }) {
      // Exact match for codes 000011..000047
      const num = Number.parseInt(platformAccountCode, 10);
      if (num >= 11 && num <= 47) {
        return [
          {
            profileUrl: `https://www.xiaohongshu.com/user/profile/matched_${platformAccountCode}`,
            platformUid: `uid_${platformAccountCode}`,
            matchedPlatformAccountCode: platformAccountCode,
            matchedNickname: nickname,
          },
        ];
      }
      // Code 000048: ONLY same-nickname candidate with different code -> MUST NOT auto-bind!
      if (platformAccountCode === "000048") {
        return [
          {
            profileUrl: "https://www.xiaohongshu.com/user/profile/wrong_same_nickname_999",
            platformUid: "uid_wrong_999",
            matchedPlatformAccountCode: "999999",
            matchedNickname: nickname,
          },
        ];
      }
      // Codes 000049 and 000050: no match found
      return [];
    },
    async verifyProfileUrlOwner({ profileUrl }) {
      if (profileUrl.includes("external_conflict_owner")) {
        return {
          verified: true,
          platformAccountCode: "000001",
          nickname: "贵阳装修工长",
        };
      }
      return { verified: false, platformAccountCode: null };
    },
  };

  const matchApp = buildApp({
    logLevel: "silent",
    db,
    authConfig,
    healthDeps,
    profileExactMatchAdapter: mockMatchAdapter,
  });

  try {
    const pwHash = await hashPassword("OperatorPass!2026");
    await db.insert(users).values([
      { username: "operator_a", passwordHash: pwHash },
      { username: "operator_b", passwordHash: pwHash },
      { username: "operator_c", passwordHash: pwHash },
    ]);

    // 1. Unauthenticated request blocked with 401
    const unauthRes = await app.inject({ method: "GET", url: "/api/accounts" });
    assert.equal(unauthRes.statusCode, 401);

    const login = async (targetApp: typeof app, username: string) => {
      const res = await targetApp.inject({
        method: "POST",
        url: "/api/auth/login",
        headers: { origin: "http://localhost:3000" },
        payload: { username, password: "OperatorPass!2026", deviceName: `PC-${username}` },
      });
      assert.equal(res.statusCode, 200);
      const cookie = extractCookieValue(res.headers["set-cookie"], "wi_session");
      const csrf = AuthSessionResponseSchema.parse(res.json()).csrfToken;
      return {
        cookie,
        csrf,
        headers: {
          origin: "http://localhost:3000",
          cookie: `wi_session=${cookie}`,
          "x-csrf-token": csrf,
        },
        readHeaders: {
          cookie: `wi_session=${cookie}`,
        },
      };
    };

    const sessA = await login(app, "operator_a");
    const sessB = await login(app, "operator_b");
    const sessC = await login(matchApp, "operator_c");

    // 2. Missing X-CSRF-Token on POST /api/accounts blocked with 403 CSRF_INVALID
    const noCsrfRes = await app.inject({
      method: "POST",
      url: "/api/accounts",
      headers: { origin: "http://localhost:3000", cookie: `wi_session=${sessA.cookie}` },
      payload: { platform: "xhs", platformAccountCode: "0095270001", nickname: "贵阳老王瓦工" },
    });
    assert.equal(noCsrfRes.statusCode, 403);
    assert.equal(AuthSecurityErrorSchema.parse(noCsrfRes.json()).code, "CSRF_INVALID");
    console.log("PASS [1/12]: /api/accounts enforces 401 session auth and 403 CSRF_INVALID.");

    // 3. Create two accounts with identical nickname & distinct leading-zero codes
    const create1 = await app.inject({
      method: "POST",
      url: "/api/accounts",
      headers: sessA.headers,
      payload: {
        platform: "xhs",
        platformAccountCode: "0095270001",
        nickname: "贵阳老王瓦工",
        profileUrl: "https://www.xiaohongshu.com/user/profile/0095270001",
        isMyPostingAccount: true,
        city: "贵阳",
        tradeRole: "瓦工",
        publicTitle: "老王师傅",
        serviceArea: "观山湖、南明",
        teamAdvantages: ["12年手艺", "自有固定工人"],
        defaultTone: "第一人称，用现场做法解释",
        defaultQuotePresets: [
          { itemName: "卫生间贴砖", unit: "元/平", scopeNote: "不含辅料" },
          { itemName: "地面找平", unit: "元/平" },
        ],
      },
    });
    assert.equal(create1.statusCode, 201);
    const acc1 = AccountResponseSchema.parse(create1.json()).account;
    assert.equal(acc1.platformAccountCode, "0095270001");
    assert.equal(acc1.profileBindStatus, "bound");

    const create2 = await app.inject({
      method: "POST",
      url: "/api/accounts",
      headers: sessA.headers,
      payload: {
        platform: "xhs",
        platformAccountCode: "0095270002",
        nickname: "贵阳老王瓦工",
        profileUrl: "",
        isMyPostingAccount: false,
        city: "贵阳",
        tradeRole: "瓦工",
      },
    });
    assert.equal(create2.statusCode, 201);
    const acc2 = AccountResponseSchema.parse(create2.json()).account;
    assert.equal(acc2.platformAccountCode, "0095270002");
    assert.equal(acc2.nickname, acc1.nickname);
    assert.equal(acc2.profileBindStatus, "pending_profile");
    console.log(
      "PASS [2/12]: Two same-nickname accounts with distinct leading-zero codes created & preserved cleanly.",
    );

    // 4. Duplicate (owner, platform, platformAccountCode) returns 409 CONFLICT
    const dupRes = await app.inject({
      method: "POST",
      url: "/api/accounts",
      headers: sessA.headers,
      payload: {
        platform: "xhs",
        platformAccountCode: "0095270001",
        nickname: "重复测试号",
      },
    });
    assert.equal(dupRes.statusCode, 409);
    assert.equal(GenericApiErrorSchema.parse(dupRes.json()).code, "CONFLICT");
    console.log("PASS [3/12]: Duplicate platformAccountCode rejected with 409 CONFLICT.");

    // 5. List & filter by keyword + posting list + profileBindStatus
    const listAll = await app.inject({
      method: "GET",
      url: "/api/accounts?q=0095270002",
      headers: sessA.readHeaders,
    });
    assert.equal(listAll.statusCode, 200);
    assert.equal(AccountListResponseSchema.parse(listAll.json()).items[0]?.id, acc2.id);

    const listPending = await app.inject({
      method: "GET",
      url: "/api/accounts?profileBindStatus=pending_profile",
      headers: sessA.readHeaders,
    });
    assert.equal(listPending.statusCode, 200);
    assert.equal(AccountListResponseSchema.parse(listPending.json()).items.length, 1);
    console.log(
      "PASS [4/12]: Account search by code/nickname, posting-list & profileBindStatus filter verified.",
    );

    // 6. Update account default profile & verify bind status transitions + conflict check
    const patchRes = await app.inject({
      method: "PATCH",
      url: `/api/accounts/${acc2.id}`,
      headers: sessA.headers,
      payload: {
        profileUrl: "https://www.xiaohongshu.com/user/profile/0095270002",
        defaultTone: "语气直接，突出工期透明",
        isMyPostingAccount: true,
      },
    });
    assert.equal(patchRes.statusCode, 200);
    const updatedAcc2 = AccountResponseSchema.parse(patchRes.json()).account;
    assert.equal(updatedAcc2.profileBindStatus, "bound");
    assert.equal(updatedAcc2.isMyPostingAccount, true);

    const patchConflict = await app.inject({
      method: "PATCH",
      url: `/api/accounts/${acc2.id}`,
      headers: sessA.headers,
      payload: { platformAccountCode: "0095270001" },
    });
    assert.equal(patchConflict.statusCode, 409);
    console.log("PASS [5/12]: Account profile update, bind status sync & 409 code conflict verified.");

    // 7. Strict cross-user isolation on basic CRUD
    const crossGet = await app.inject({
      method: "GET",
      url: `/api/accounts/${acc1.id}`,
      headers: sessB.readHeaders,
    });
    assert.equal(crossGet.statusCode, 404);

    const createB = await app.inject({
      method: "POST",
      url: "/api/accounts",
      headers: sessB.headers,
      payload: {
        platform: "xhs",
        platformAccountCode: "0095270001",
        nickname: "运营B独立账号",
      },
    });
    assert.equal(createB.statusCode, 201);
    console.log(
      "PASS [6/12]: Cross-user owner isolation verified (404 on cross-read, isolated uniqueness).",
    );

    // -------------------------------------------------------------------------
    // P2A-01 Check 7: Default ADR-0001 Noop adapter honesty on missing URLs
    // -------------------------------------------------------------------------
    const noopPreviewRes = await app.inject({
      method: "POST",
      url: "/api/accounts/import/preview",
      headers: sessB.headers,
      payload: {
        defaultPlatform: "xhs",
        csvText: [
          "小红书昵称,小红书号,主页链接,城市",
          "贵阳木工号,00880011,,贵阳",
          "科学计数法损坏号,1.23457E+11,,贵阳",
          "贵阳木工号,00880011,,贵阳",
        ].join("\n"),
      },
    });
    assert.equal(noopPreviewRes.statusCode, 200);
    const noopPreview = AccountImportPreviewResponseSchema.parse(noopPreviewRes.json());
    assert.equal(noopPreview.summary.adapterSupportsExactMatch, false);
    assert.equal(noopPreview.summary.createCount, 1);
    assert.equal(noopPreview.summary.invalidCount, 1);
    assert.equal(noopPreview.summary.duplicateInFileCount, 1);
    assert.equal(noopPreview.rows[0]?.exactMatchOutcome, "adapter_unavailable");
    assert.equal(noopPreview.rows[0]?.resolvedBindStatus, "pending_profile");
    assert.equal(noopPreview.rows[1]?.action, "invalid");
    assert.equal(noopPreview.rows[2]?.action, "duplicate_in_file");
    console.log(
      "PASS [7/12]: Default ADR-0001 Noop adapter keeps missing-URL rows pending_profile & flags scientific notation/duplicates.",
    );

    // -------------------------------------------------------------------------
    // P2A-01 Check 8 & 9: 50-account .xlsx import (PRD §7.1: 50 accounts, same-nickname
    // distinct codes, 10 with URLs + 37 exact-matched = 47 bound, 3 pending including
    // 1 nickname-only candidate strictly rejected from auto-binding)
    // -------------------------------------------------------------------------
    const xlsxMatrix: string[][] = [["小红书昵称", "小红书号", "主页链接", "城市", "工种"]];
    for (let i = 1; i <= 50; i += 1) {
      const code = String(i).padStart(6, "0"); // leading zeros preserved! e.g. 000001 .. 000050
      // Deliberately give accounts 1..3 and 48 identical nickname to verify same-nickname isolation
      const nickname = i <= 3 || i === 48 ? "贵阳装修工长" : `贵阳工长_${i}号`;
      const profileUrl =
        i <= 10 ? `https://www.xiaohongshu.com/user/profile/direct_${code}` : "";
      xlsxMatrix.push([nickname, code, profileUrl, "贵阳", "瓦工"]);
    }
    const xlsxBase64 = buildTestXlsx(xlsxMatrix).toString("base64");

    const preview50Res = await matchApp.inject({
      method: "POST",
      url: "/api/accounts/import/preview",
      headers: sessC.headers,
      payload: {
        defaultPlatform: "xhs",
        fileName: "company-50-accounts.xlsx",
        fileType: "xlsx",
        contentBase64: xlsxBase64,
        tryExactProfileMatch: true,
      },
    });
    assert.equal(preview50Res.statusCode, 200);
    const preview50 = AccountImportPreviewResponseSchema.parse(preview50Res.json());
    assert.equal(preview50.summary.totalRows, 50);
    assert.equal(preview50.summary.createCount, 50);
    assert.equal(preview50.summary.invalidCount, 0);
    assert.equal(preview50.summary.exactMatchedCount, 37);
    assert.equal(preview50.summary.nicknameOnlyRejectedCount, 1);
    assert.equal(preview50.summary.missingProfileUrlCount, 3);
    assert.equal(preview50.rows[47]?.platformAccountCode, "000048");
    assert.equal(preview50.rows[47]?.exactMatchOutcome, "nickname_only_rejected");
    assert.equal(preview50.rows[47]?.resolvedBindStatus, "pending_profile");
    console.log(
      "PASS [8/12]: 50-account .xlsx preview verified exact code match (37), strict nickname-only rejection (000048), & leading-zero preservation.",
    );

    const commit50Res = await matchApp.inject({
      method: "POST",
      url: "/api/accounts/import/commit",
      headers: sessC.headers,
      payload: {
        defaultPlatform: "xhs",
        fileName: "company-50-accounts.xlsx",
        fileType: "xlsx",
        contentBase64: xlsxBase64,
        tryExactProfileMatch: true,
      },
    });
    assert.equal(commit50Res.statusCode, 200);
    const commit50 = AccountImportCommitResponseSchema.parse(commit50Res.json());
    assert.equal(commit50.summary.createdCount, 50);
    assert.equal(commit50.summary.boundCount, 47);
    assert.equal(commit50.summary.pendingProfileCount, 3);
    assert.equal(commit50.summary.totalAccountsAfterImport, 50);

    const summaryBeforeBackfill = AccountsSummaryResponseSchema.parse(
      (
        await matchApp.inject({
          method: "GET",
          url: "/api/accounts/summary",
          headers: sessC.readHeaders,
        })
      ).json(),
    ).summary;
    assert.deepEqual(summaryBeforeBackfill, {
      totalCount: 50,
      boundCount: 47,
      pendingProfileCount: 3,
      myPostingCount: 0,
    });
    console.log(
      "PASS [9/12]: 50-account .xlsx commit created 50 distinct accounts (47 bound, 3 pending_profile).",
    );

    // -------------------------------------------------------------------------
    // P2A-01 Check 10: Fixed posting list (15 accounts) + idempotent re-import
    // -------------------------------------------------------------------------
    const first15Ids = commit50.accounts.slice(0, 15).map((a) => a.id);
    const postingRes = await matchApp.inject({
      method: "PATCH",
      url: "/api/accounts/posting-list",
      headers: sessC.headers,
      payload: {
        mode: "replace",
        accountIds: first15Ids,
      },
    });
    assert.equal(postingRes.statusCode, 200);
    const postingData = UpdatePostingListResponseSchema.parse(postingRes.json());
    assert.equal(postingData.myPostingCount, 15);
    assert.equal(postingData.totalAccountCount, 50);

    // Re-import the exact same 50-account .xlsx (with tryExactProfileMatch=false to prove existing URLs are preserved too!)
    const reimportRes = await matchApp.inject({
      method: "POST",
      url: "/api/accounts/import/commit",
      headers: sessC.headers,
      payload: {
        defaultPlatform: "xhs",
        fileName: "company-50-accounts.xlsx",
        fileType: "xlsx",
        contentBase64: xlsxBase64,
        tryExactProfileMatch: false,
      },
    });
    assert.equal(reimportRes.statusCode, 200);
    const reimport = AccountImportCommitResponseSchema.parse(reimportRes.json());
    assert.equal(reimport.summary.createdCount, 0);
    assert.equal(reimport.summary.updatedCount, 50);
    assert.equal(reimport.summary.totalAccountsAfterImport, 50);
    assert.equal(reimport.summary.myPostingCountAfterImport, 15);
    assert.equal(reimport.summary.preservedPostingAccountCount, 15);
    assert.equal(reimport.summary.boundCount, 47);
    assert.equal(reimport.summary.pendingProfileCount, 3);
    console.log(
      "PASS [10/12]: Re-importing identical 50-account table stayed at 50 accounts, preserved 15 posting selections & 47 bound URLs.",
    );

    // -------------------------------------------------------------------------
    // P2A-01 Check 11: Centralized profile URL backfill preview & commit + ownership conflict check
    // -------------------------------------------------------------------------
    const backfillPaste = [
      "小红书号\t主页链接",
      // Valid #1 (for 000048)
      "000048\thttps://www.xiaohongshu.com/user/profile/backfilled_000048",
      // Valid #2 (for 000049)
      "000049,https://www.xiaohongshu.com/user/profile/backfilled_000049",
      // Conflict #1: URL already bound to 000001
      "000050\thttps://www.xiaohongshu.com/user/profile/direct_000001/",
      // Unknown account code
      "999888\thttps://www.xiaohongshu.com/user/profile/unknown_999888",
    ].join("\n");

    const bfPreviewRes = await matchApp.inject({
      method: "POST",
      url: "/api/accounts/profile-backfill/preview",
      headers: sessC.headers,
      payload: {
        defaultPlatform: "xhs",
        pasteText: backfillPaste,
      },
    });
    assert.equal(bfPreviewRes.statusCode, 200);
    const bfPreview = ProfileBackfillResponseSchema.parse(bfPreviewRes.json());
    assert.equal(bfPreview.summary.readyCount, 2);
    assert.equal(bfPreview.summary.conflictCount, 1);
    assert.equal(bfPreview.summary.notFoundCount, 1);
    assert.equal(bfPreview.rows[2]?.status, "url_ownership_conflict");
    assert.equal(bfPreview.rows[2]?.conflictAccountCode, "000001");

    // Also test external-source ownership conflict on 000050
    const extConflictRes = await matchApp.inject({
      method: "POST",
      url: "/api/accounts/profile-backfill/preview",
      headers: sessC.headers,
      payload: {
        defaultPlatform: "xhs",
        entries: [
          {
            platform: "xhs",
            platformAccountCode: "000050",
            profileUrl: "https://www.xiaohongshu.com/user/profile/external_conflict_owner",
          },
        ],
      },
    });
    assert.equal(extConflictRes.statusCode, 200);
    const extConflict = ProfileBackfillResponseSchema.parse(extConflictRes.json());
    assert.equal(extConflict.rows[0]?.status, "url_ownership_conflict");
    assert.equal(extConflict.rows[0]?.conflictAccountCode, "000001");

    // Commit the mixed paste -> binds 000048 & 000049, skips conflict on 000050 -> pending drops 3 -> 1!
    const bfCommitRes = await matchApp.inject({
      method: "POST",
      url: "/api/accounts/profile-backfill/commit",
      headers: sessC.headers,
      payload: {
        defaultPlatform: "xhs",
        pasteText: backfillPaste,
      },
    });
    assert.equal(bfCommitRes.statusCode, 200);
    const bfCommit = ProfileBackfillResponseSchema.parse(bfCommitRes.json());
    assert.equal(bfCommit.summary.updatedCount, 2);
    assert.equal(bfCommit.summary.conflictCount, 1);
    assert.equal(bfCommit.summary.remainingPendingProfileCount, 1);

    const remainingPending = AccountListResponseSchema.parse(
      (
        await matchApp.inject({
          method: "GET",
          url: "/api/accounts?profileBindStatus=pending_profile",
          headers: sessC.readHeaders,
        })
      ).json(),
    );
    assert.equal(remainingPending.items.length, 1);
    assert.equal(remainingPending.items[0]?.platformAccountCode, "000050");
    console.log(
      "PASS [11/12]: Centralized profile backfill blocked ownership conflicts and reduced pending_profile count 3 -> 1.",
    );

    // -------------------------------------------------------------------------
    // P2A-01 Check 12: Cross-user isolation on posting-list & profile backfill
    // -------------------------------------------------------------------------
    const crossPosting = await app.inject({
      method: "PATCH",
      url: "/api/accounts/posting-list",
      headers: sessB.headers,
      payload: {
        mode: "add",
        accountIds: [acc1.id],
      },
    });
    assert.equal(crossPosting.statusCode, 404);

    const crossBackfill = await app.inject({
      method: "POST",
      url: "/api/accounts/profile-backfill/commit",
      headers: sessB.headers,
      payload: {
        defaultPlatform: "xhs",
        entries: [
          {
            platform: "xhs",
            platformAccountCode: "0095270002",
            profileUrl: "https://www.xiaohongshu.com/user/profile/cross_attack",
          },
        ],
      },
    });
    assert.equal(crossBackfill.statusCode, 200);
    const crossBfData = ProfileBackfillResponseSchema.parse(crossBackfill.json());
    assert.equal(crossBfData.rows[0]?.status, "account_not_found");
    console.log(
      "PASS [12/12]: Cross-user isolation enforced across posting-list (404) & profile backfill.",
    );

    console.log("ALL 12 PG 16 ACCOUNTS, BATCH IMPORT & EXACT MATCH INTEGRATION CHECKS PASSED.");
  } finally {
    await app.close();
    await matchApp.close();
    await pool.end();
  }
}

void main().catch((error) => {
  console.error("PG 16 accounts integration test failed:", error);
  process.exitCode = 1;
});
