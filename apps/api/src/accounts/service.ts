import { type AppDatabase, accounts } from "@work-image/db";
import {
  type Account,
  type AccountExactMatchOutcome,
  type AccountImportCommitResponse,
  type AccountImportCommitRow,
  type AccountImportPreviewResponse,
  type AccountImportPreviewRow,
  type AccountImportRequest,
  type AccountsSummary,
  type CreateAccountRequest,
  type ListAccountsQuery,
  type Platform,
  type ProfileBackfillRequest,
  type ProfileBackfillResponse,
  type ProfileBackfillRowResult,
  type ProfileBindStatus,
  QuotePresetSchema,
  type UpdateAccountRequest,
  type UpdatePostingListRequest,
} from "@work-image/shared";
import { and, count, desc, eq, ilike, inArray, or, type SQL } from "drizzle-orm";
import { z } from "zod";
import { AppContractError } from "../errors.js";
import {
  evaluateExactProfileMatch,
  NoopProfileExactMatchAdapter,
  type ProfileExactMatchAdapter,
} from "./profile-match-adapter.js";
import {
  detectFileType,
  looksLikeScientificNotationCode,
  mapMatrixToAccountRows,
  normalizeTextAccountCode,
  type ParsedAccountSpreadsheetRow,
  parseDelimitedText,
  parseProfileBackfillPaste,
  parseXlsxBuffer,
  SpreadsheetParseError,
} from "./spreadsheet-parser.js";

type AccountRow = typeof accounts.$inferSelect;

interface PgErrorWithCode {
  code?: string;
  cause?: { code?: string };
}

function getPgErrorCode(error: unknown): string | undefined {
  if (!error || typeof error !== "object") return undefined;
  const err = error as PgErrorWithCode;
  return err.code ?? err.cause?.code;
}

function mapAccountRow(row: AccountRow): Account {
  const parsedPresets = z.array(QuotePresetSchema).safeParse(row.defaultQuotePresets);
  return {
    id: row.id,
    platform: row.platform as Platform,
    platformAccountCode: row.platformAccountCode,
    platformUid: row.platformUid,
    nickname: row.nickname,
    profileUrl: row.profileUrl,
    profileBindStatus: row.profileBindStatus as ProfileBindStatus,
    isMyPostingAccount: row.isMyPostingAccount,
    phoneGroupId: row.phoneGroupId,
    city: row.city,
    tradeRole: row.tradeRole,
    publicTitle: row.publicTitle,
    serviceArea: row.serviceArea,
    teamAdvantages: Array.isArray(row.teamAdvantages) ? row.teamAdvantages : [],
    defaultTone: row.defaultTone,
    defaultWritingTemplateId: row.defaultWritingTemplateId,
    defaultQuotePresets: parsedPresets.success ? parsedPresets.data : [],
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function parseAndCanonicalizeProfileUrl(raw: string): { normalized: string; canonical: string } | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 500) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    const cleanPathname =
      parsed.pathname.length > 1 ? parsed.pathname.replace(/\/+$/, "") : parsed.pathname;
    const canonical = `${parsed.protocol.toLowerCase()}//${parsed.host.toLowerCase()}${cleanPathname}${parsed.search}`;
    return {
      normalized: parsed.toString(),
      canonical,
    };
  } catch {
    return null;
  }
}

function makeAccountKey(platform: Platform, platformAccountCode: string): string {
  return `${platform}::${platformAccountCode}`;
}

function makePlatformUrlKey(platform: Platform, canonicalUrl: string): string {
  return `${platform}::${canonicalUrl}`;
}

export interface AccountsServiceOptions {
  profileExactMatchAdapter?: ProfileExactMatchAdapter;
}

interface EvaluatedImportPlan {
  summary: AccountImportPreviewResponse["summary"];
  rows: AccountImportPreviewRow[];
}

export class AccountsService {
  private readonly profileExactMatchAdapter: ProfileExactMatchAdapter;

  constructor(
    private readonly db: AppDatabase,
    options?: AccountsServiceOptions,
  ) {
    this.profileExactMatchAdapter =
      options?.profileExactMatchAdapter ?? new NoopProfileExactMatchAdapter();
  }

  async getSummary(ownerUserId: string): Promise<AccountsSummary> {
    const rows = await this.db
      .select({
        profileBindStatus: accounts.profileBindStatus,
        isMyPostingAccount: accounts.isMyPostingAccount,
      })
      .from(accounts)
      .where(eq(accounts.ownerUserId, ownerUserId));

    let boundCount = 0;
    let pendingProfileCount = 0;
    let myPostingCount = 0;
    for (const row of rows) {
      if (row.profileBindStatus === "bound") {
        boundCount += 1;
      } else {
        pendingProfileCount += 1;
      }
      if (row.isMyPostingAccount) {
        myPostingCount += 1;
      }
    }

    return {
      totalCount: rows.length,
      boundCount,
      pendingProfileCount,
      myPostingCount,
    };
  }

  async list(
    ownerUserId: string,
    query: ListAccountsQuery,
  ): Promise<{ items: Account[]; total: number }> {
    const conditions: SQL[] = [eq(accounts.ownerUserId, ownerUserId)];

    if (query.platform) {
      conditions.push(eq(accounts.platform, query.platform));
    }
    if (query.profileBindStatus) {
      conditions.push(eq(accounts.profileBindStatus, query.profileBindStatus));
    }
    if (typeof query.isMyPostingAccount === "boolean") {
      conditions.push(eq(accounts.isMyPostingAccount, query.isMyPostingAccount));
    }
    if (query.q && query.q.length > 0) {
      const pattern = `%${query.q}%`;
      const searchCond = or(
        ilike(accounts.nickname, pattern),
        ilike(accounts.platformAccountCode, pattern),
        ilike(accounts.city, pattern),
        ilike(accounts.tradeRole, pattern),
      );
      if (searchCond) {
        conditions.push(searchCond);
      }
    }

    const whereClause = and(...conditions);
    const offset = (query.page - 1) * query.pageSize;

    const [totalRows, rows] = await Promise.all([
      this.db.select({ total: count() }).from(accounts).where(whereClause),
      this.db
        .select()
        .from(accounts)
        .where(whereClause)
        .orderBy(desc(accounts.updatedAt), desc(accounts.createdAt))
        .limit(query.pageSize)
        .offset(offset),
    ]);

    return {
      items: rows.map(mapAccountRow),
      total: Number(totalRows[0]?.total ?? 0),
    };
  }

  async getById(ownerUserId: string, accountId: string): Promise<Account> {
    const rows = await this.db
      .select()
      .from(accounts)
      .where(and(eq(accounts.id, accountId), eq(accounts.ownerUserId, ownerUserId)))
      .limit(1);

    const row = rows[0];
    if (!row) {
      throw new AppContractError(404, "NOT_FOUND", "Account not found");
    }
    return mapAccountRow(row);
  }

  async create(ownerUserId: string, input: CreateAccountRequest): Promise<Account> {
    const profileUrl = input.profileUrl ?? null;
    const profileBindStatus: ProfileBindStatus = profileUrl ? "bound" : "pending_profile";

    try {
      const inserted = await this.db
        .insert(accounts)
        .values({
          ownerUserId,
          platform: input.platform,
          platformAccountCode: input.platformAccountCode,
          platformUid: input.platformUid ?? null,
          nickname: input.nickname,
          profileUrl,
          profileBindStatus,
          isMyPostingAccount: input.isMyPostingAccount,
          phoneGroupId: input.phoneGroupId ?? null,
          city: input.city ?? null,
          tradeRole: input.tradeRole ?? null,
          publicTitle: input.publicTitle ?? null,
          serviceArea: input.serviceArea ?? null,
          teamAdvantages: input.teamAdvantages,
          defaultTone: input.defaultTone ?? null,
          defaultWritingTemplateId: input.defaultWritingTemplateId ?? null,
          defaultQuotePresets: input.defaultQuotePresets,
        })
        .returning();

      const row = inserted[0];
      if (!row) {
        throw new Error("Failed to insert account");
      }
      return mapAccountRow(row);
    } catch (error) {
      const code = getPgErrorCode(error);
      if (code === "23505") {
        throw new AppContractError(
          409,
          "CONFLICT",
          `Platform account code "${input.platformAccountCode}" already exists on ${input.platform}`,
        );
      }
      if (code === "23503") {
        throw new AppContractError(
          400,
          "VALIDATION_ERROR",
          "Referenced phoneGroupId or defaultWritingTemplateId does not exist for this user",
        );
      }
      throw error;
    }
  }

  async update(
    ownerUserId: string,
    accountId: string,
    patch: UpdateAccountRequest,
  ): Promise<Account> {
    const updateValues: Partial<typeof accounts.$inferInsert> = {
      updatedAt: new Date(),
    };

    if (patch.platformAccountCode !== undefined) {
      updateValues.platformAccountCode = patch.platformAccountCode;
    }
    if (patch.platformUid !== undefined) {
      updateValues.platformUid = patch.platformUid;
    }
    if (patch.nickname !== undefined) {
      updateValues.nickname = patch.nickname;
    }
    if (patch.profileUrl !== undefined) {
      updateValues.profileUrl = patch.profileUrl;
      updateValues.profileBindStatus = patch.profileUrl ? "bound" : "pending_profile";
    }
    if (patch.isMyPostingAccount !== undefined) {
      updateValues.isMyPostingAccount = patch.isMyPostingAccount;
    }
    if (patch.phoneGroupId !== undefined) {
      updateValues.phoneGroupId = patch.phoneGroupId;
    }
    if (patch.city !== undefined) {
      updateValues.city = patch.city;
    }
    if (patch.tradeRole !== undefined) {
      updateValues.tradeRole = patch.tradeRole;
    }
    if (patch.publicTitle !== undefined) {
      updateValues.publicTitle = patch.publicTitle;
    }
    if (patch.serviceArea !== undefined) {
      updateValues.serviceArea = patch.serviceArea;
    }
    if (patch.teamAdvantages !== undefined) {
      updateValues.teamAdvantages = patch.teamAdvantages;
    }
    if (patch.defaultTone !== undefined) {
      updateValues.defaultTone = patch.defaultTone;
    }
    if (patch.defaultWritingTemplateId !== undefined) {
      updateValues.defaultWritingTemplateId = patch.defaultWritingTemplateId;
    }
    if (patch.defaultQuotePresets !== undefined) {
      updateValues.defaultQuotePresets = patch.defaultQuotePresets;
    }

    try {
      const updated = await this.db
        .update(accounts)
        .set(updateValues)
        .where(and(eq(accounts.id, accountId), eq(accounts.ownerUserId, ownerUserId)))
        .returning();

      const row = updated[0];
      if (!row) {
        throw new AppContractError(404, "NOT_FOUND", "Account not found");
      }
      return mapAccountRow(row);
    } catch (error) {
      const code = getPgErrorCode(error);
      if (code === "23505") {
        throw new AppContractError(
          409,
          "CONFLICT",
          "Another account with the same platform account code already exists",
        );
      }
      if (code === "23503") {
        throw new AppContractError(
          400,
          "VALIDATION_ERROR",
          "Referenced phoneGroupId or defaultWritingTemplateId does not exist for this user",
        );
      }
      throw error;
    }
  }

  private extractImportRows(input: AccountImportRequest): ParsedAccountSpreadsheetRow[] {
    if (input.rows && input.rows.length > 0) {
      return input.rows.map((row, idx) => ({
        rowNumber: idx + 1,
        platform: row.platform ?? input.defaultPlatform,
        platformRaw: row.platform ?? null,
        platformInvalid: false,
        platformAccountCode: normalizeTextAccountCode(row.platformAccountCode ?? ""),
        nickname: (row.nickname ?? "").trim(),
        profileUrl: row.profileUrl?.trim() ? row.profileUrl.trim() : null,
        platformUid: row.platformUid?.trim() ? row.platformUid.trim() : null,
        city: row.city?.trim() ? row.city.trim() : null,
        tradeRole: row.tradeRole?.trim() ? row.tradeRole.trim() : null,
        publicTitle: row.publicTitle?.trim() ? row.publicTitle.trim() : null,
        serviceArea: row.serviceArea?.trim() ? row.serviceArea.trim() : null,
        defaultTone: row.defaultTone?.trim() ? row.defaultTone.trim() : null,
      }));
    }

    try {
      if (input.contentBase64 && input.contentBase64.trim().length > 0) {
        const cleanedBase64 = input.contentBase64.includes(",")
          ? input.contentBase64.slice(input.contentBase64.indexOf(",") + 1)
          : input.contentBase64;
        const buf = Buffer.from(cleanedBase64.trim(), "base64");
        if (buf.length === 0) {
          throw new SpreadsheetParseError("上传的文件内容为空");
        }
        const fileType = detectFileType(input.fileName, input.fileType, buf);
        const matrix =
          fileType === "xlsx"
            ? parseXlsxBuffer(buf)
            : parseDelimitedText(buf.toString("utf8"), fileType === "tsv" ? "\t" : undefined);
        return mapMatrixToAccountRows(matrix, input.defaultPlatform);
      }

      if (input.csvText && input.csvText.trim().length > 0) {
        const forced =
          input.fileType === "tsv" ? "\t" : input.fileType === "csv" ? "," : undefined;
        const matrix = parseDelimitedText(input.csvText, forced);
        return mapMatrixToAccountRows(matrix, input.defaultPlatform);
      }
    } catch (error) {
      if (error instanceof SpreadsheetParseError) {
        throw new AppContractError(400, "VALIDATION_ERROR", error.message);
      }
      throw error;
    }

    throw new AppContractError(
      400,
      "VALIDATION_ERROR",
      "请上传 Excel (.xlsx) / CSV 文件，或粘贴包含表头的表格文本",
    );
  }

  private async evaluateImportPlan(
    ownerUserId: string,
    input: AccountImportRequest,
  ): Promise<EvaluatedImportPlan> {
    const parsedRows = this.extractImportRows(input);

    const existingRows = await this.db
      .select()
      .from(accounts)
      .where(eq(accounts.ownerUserId, ownerUserId));

    const existingByKey = new Map<string, AccountRow>();
    const existingByUrl = new Map<string, AccountRow>();
    for (const row of existingRows) {
      existingByKey.set(makeAccountKey(row.platform as Platform, row.platformAccountCode), row);
      if (row.profileUrl) {
        const parsedUrl = parseAndCanonicalizeProfileUrl(row.profileUrl);
        if (parsedUrl) {
          existingByUrl.set(makePlatformUrlKey(row.platform as Platform, parsedUrl.canonical), row);
        }
      }
    }

    const seenKeysInFile = new Map<string, number>();
    const claimedUrlInFile = new Map<string, { rowNumber: number; accountCode: string }>();

    const previewRows: AccountImportPreviewRow[] = [];
    let createCount = 0;
    let updateCount = 0;
    let invalidCount = 0;
    let duplicateInFileCount = 0;
    let missingProfileUrlCount = 0;
    let exactMatchedCount = 0;
    let nicknameOnlyRejectedCount = 0;

    for (const row of parsedRows) {
      const errors: string[] = [];
      const warnings: string[] = [];

      if (row.platformInvalid) {
        errors.push(`无法识别平台「${row.platformRaw ?? ""}」，仅支持 小红书(xhs) 或 抖音(douyin)`);
      }
      if (!row.platformAccountCode) {
        errors.push("缺少平台账号号（小红书号/抖音号）");
      } else {
        if (row.platformAccountCode.length > 80) {
          errors.push("平台账号号超过 80 个字符");
        }
        if (looksLikeScientificNotationCode(row.platformAccountCode)) {
          errors.push(
            `平台账号号「${row.platformAccountCode}」疑似被 Excel 转成科学计数法，请将列设为文本格式后重新导出`,
          );
        }
      }

      if (!row.nickname) {
        errors.push("缺少账号昵称");
      } else if (row.nickname.length > 100) {
        errors.push("账号昵称超过 100 个字符");
      }

      let normalizedInputUrl: string | null = null;
      let canonicalInputUrl: string | null = null;
      if (row.profileUrl) {
        const parsedUrl = parseAndCanonicalizeProfileUrl(row.profileUrl);
        if (!parsedUrl) {
          errors.push(`主页链接格式无效：${row.profileUrl}`);
        } else {
          normalizedInputUrl = parsedUrl.normalized;
          canonicalInputUrl = parsedUrl.canonical;
        }
      }

      const key = makeAccountKey(row.platform, row.platformAccountCode);
      const existing = row.platformAccountCode ? existingByKey.get(key) ?? null : null;

      const firstSeenRow = row.platformAccountCode ? seenKeysInFile.get(key) : undefined;
      if (firstSeenRow !== undefined) {
        duplicateInFileCount += 1;
        previewRows.push({
          rowNumber: row.rowNumber,
          action: "duplicate_in_file",
          existingAccountId: existing?.id ?? null,
          platform: row.platform,
          platformAccountCode: row.platformAccountCode,
          nickname: row.nickname,
          profileUrl: row.profileUrl,
          resolvedProfileUrl: null,
          resolvedBindStatus: "pending_profile",
          exactMatchOutcome: "not_needed",
          preservesExistingPostingFlag: Boolean(existing?.isMyPostingAccount),
          preservesExistingProfileUrl: false,
          city: row.city,
          tradeRole: row.tradeRole,
          publicTitle: row.publicTitle,
          serviceArea: row.serviceArea,
          defaultTone: row.defaultTone,
          platformUid: row.platformUid,
          errors: [
            `与第 ${firstSeenRow} 行平台账号号「${row.platformAccountCode}」重复，已跳过防覆盖`,
          ],
          warnings,
        });
        continue;
      }

      // Check URL ownership conflict before marking row valid
      if (canonicalInputUrl) {
        const urlKey = makePlatformUrlKey(row.platform, canonicalInputUrl);
        const existingOwner = existingByUrl.get(urlKey);
        if (existingOwner && existingOwner.id !== existing?.id) {
          errors.push(
            `主页链接已归属另一账号「${existingOwner.nickname}」（号：${existingOwner.platformAccountCode}），请核对修正`,
          );
        } else {
          const batchOwner = claimedUrlInFile.get(urlKey);
          if (batchOwner && batchOwner.accountCode !== row.platformAccountCode) {
            errors.push(
              `主页链接与第 ${batchOwner.rowNumber} 行账号（号：${batchOwner.accountCode}）重复，请核对修正`,
            );
          }
        }
      }

      if (errors.length > 0) {
        invalidCount += 1;
        previewRows.push({
          rowNumber: row.rowNumber,
          action: "invalid",
          existingAccountId: existing?.id ?? null,
          platform: row.platform,
          platformAccountCode: row.platformAccountCode,
          nickname: row.nickname,
          profileUrl: row.profileUrl,
          resolvedProfileUrl: null,
          resolvedBindStatus: "pending_profile",
          exactMatchOutcome: "not_needed",
          preservesExistingPostingFlag: Boolean(existing?.isMyPostingAccount),
          preservesExistingProfileUrl: false,
          city: row.city,
          tradeRole: row.tradeRole,
          publicTitle: row.publicTitle,
          serviceArea: row.serviceArea,
          defaultTone: row.defaultTone,
          platformUid: row.platformUid,
          errors,
          warnings,
        });
        continue;
      }

      seenKeysInFile.set(key, row.rowNumber);

      let resolvedProfileUrl: string | null = normalizedInputUrl;
      let resolvedPlatformUid: string | null = row.platformUid ?? existing?.platformUid ?? null;
      let preservesExistingProfileUrl = false;
      let exactMatchOutcome: AccountExactMatchOutcome = "not_needed";

      if (!resolvedProfileUrl && existing?.profileUrl) {
        resolvedProfileUrl = existing.profileUrl;
        preservesExistingProfileUrl = true;
        exactMatchOutcome = "not_needed";
      } else if (!resolvedProfileUrl) {
        if (input.tryExactProfileMatch) {
          const matchResult = await evaluateExactProfileMatch(this.profileExactMatchAdapter, {
            platform: row.platform,
            platformAccountCode: row.platformAccountCode,
            nickname: row.nickname,
          });
          exactMatchOutcome = matchResult.outcome;
          if (matchResult.warning) {
            warnings.push(matchResult.warning);
          }
          if (matchResult.outcome === "matched" && matchResult.profileUrl) {
            const parsedMatched = parseAndCanonicalizeProfileUrl(matchResult.profileUrl);
            if (parsedMatched) {
              const matchedUrlKey = makePlatformUrlKey(row.platform, parsedMatched.canonical);
              const existingOwner = existingByUrl.get(matchedUrlKey);
              const batchOwner = claimedUrlInFile.get(matchedUrlKey);
              if (
                (existingOwner && existingOwner.id !== existing?.id) ||
                (batchOwner && batchOwner.accountCode !== row.platformAccountCode)
              ) {
                exactMatchOutcome = "unmatched";
                warnings.push("精确匹配返回的主页链接与其他账号冲突，已转入「待补主页」由人工确认");
              } else {
                resolvedProfileUrl = parsedMatched.normalized;
                resolvedPlatformUid = row.platformUid ?? matchResult.platformUid ?? resolvedPlatformUid;
                exactMatchedCount += 1;
              }
            }
          } else if (matchResult.outcome === "nickname_only_rejected") {
            nicknameOnlyRejectedCount += 1;
          }
        } else {
          exactMatchOutcome = "unmatched";
        }
      }

      if (resolvedProfileUrl) {
        const parsedResolved = parseAndCanonicalizeProfileUrl(resolvedProfileUrl);
        if (parsedResolved) {
          claimedUrlInFile.set(makePlatformUrlKey(row.platform, parsedResolved.canonical), {
            rowNumber: row.rowNumber,
            accountCode: row.platformAccountCode,
          });
        }
      } else {
        missingProfileUrlCount += 1;
      }

      const resolvedBindStatus: ProfileBindStatus = resolvedProfileUrl ? "bound" : "pending_profile";
      const action = existing ? "update" : "create";
      if (action === "create") {
        createCount += 1;
      } else {
        updateCount += 1;
      }

      previewRows.push({
        rowNumber: row.rowNumber,
        action,
        existingAccountId: existing?.id ?? null,
        platform: row.platform,
        platformAccountCode: row.platformAccountCode,
        nickname: row.nickname,
        profileUrl: normalizedInputUrl,
        resolvedProfileUrl,
        resolvedBindStatus,
        exactMatchOutcome,
        preservesExistingPostingFlag: Boolean(existing?.isMyPostingAccount),
        preservesExistingProfileUrl,
        city: row.city,
        tradeRole: row.tradeRole,
        publicTitle: row.publicTitle,
        serviceArea: row.serviceArea,
        defaultTone: row.defaultTone,
        platformUid: resolvedPlatformUid,
        errors,
        warnings,
      });
    }

    return {
      summary: {
        totalRows: parsedRows.length,
        createCount,
        updateCount,
        invalidCount,
        duplicateInFileCount,
        missingProfileUrlCount,
        exactMatchedCount,
        nicknameOnlyRejectedCount,
        adapterSupportsExactMatch: this.profileExactMatchAdapter.supportsExactProfileMatch,
      },
      rows: previewRows,
    };
  }

  async previewImport(
    ownerUserId: string,
    input: AccountImportRequest,
  ): Promise<Omit<AccountImportPreviewResponse, "requestId">> {
    return this.evaluateImportPlan(ownerUserId, input);
  }

  async commitImport(
    ownerUserId: string,
    input: AccountImportRequest,
  ): Promise<Omit<AccountImportCommitResponse, "requestId">> {
    const plan = await this.evaluateImportPlan(ownerUserId, input);

    return this.db.transaction(async (tx) => {
      const commitRows: AccountImportCommitRow[] = [];
      const savedAccounts: Account[] = [];
      let createdCount = 0;
      let updatedCount = 0;
      let skippedInvalidCount = 0;
      let skippedDuplicateCount = 0;
      let boundCount = 0;
      let pendingProfileCount = 0;
      let preservedPostingAccountCount = 0;

      for (const row of plan.rows) {
        if (row.action === "invalid") {
          skippedInvalidCount += 1;
          commitRows.push({
            rowNumber: row.rowNumber,
            action: "invalid",
            accountId: null,
            platform: row.platform,
            platformAccountCode: row.platformAccountCode,
            nickname: row.nickname,
            profileBindStatus: null,
            exactMatchOutcome: row.exactMatchOutcome,
            errors: row.errors,
            warnings: row.warnings,
          });
          continue;
        }

        if (row.action === "duplicate_in_file") {
          skippedDuplicateCount += 1;
          commitRows.push({
            rowNumber: row.rowNumber,
            action: "duplicate_in_file",
            accountId: row.existingAccountId,
            platform: row.platform,
            platformAccountCode: row.platformAccountCode,
            nickname: row.nickname,
            profileBindStatus: null,
            exactMatchOutcome: row.exactMatchOutcome,
            errors: row.errors,
            warnings: row.warnings,
          });
          continue;
        }

        if (row.action === "create") {
          const inserted = await tx
            .insert(accounts)
            .values({
              ownerUserId,
              platform: row.platform,
              platformAccountCode: row.platformAccountCode,
              platformUid: row.platformUid,
              nickname: row.nickname,
              profileUrl: row.resolvedProfileUrl,
              profileBindStatus: row.resolvedBindStatus,
              isMyPostingAccount: false,
              phoneGroupId: null,
              city: row.city,
              tradeRole: row.tradeRole,
              publicTitle: row.publicTitle,
              serviceArea: row.serviceArea,
              teamAdvantages: [],
              defaultTone: row.defaultTone,
              defaultWritingTemplateId: null,
              defaultQuotePresets: [],
            })
            .returning();

          const saved = inserted[0];
          if (!saved) {
            throw new Error("Failed to insert imported account");
          }
          createdCount += 1;
          if (saved.profileBindStatus === "bound") boundCount += 1;
          else pendingProfileCount += 1;

          const mapped = mapAccountRow(saved);
          savedAccounts.push(mapped);
          commitRows.push({
            rowNumber: row.rowNumber,
            action: "create",
            accountId: mapped.id,
            platform: mapped.platform,
            platformAccountCode: mapped.platformAccountCode,
            nickname: mapped.nickname,
            profileBindStatus: mapped.profileBindStatus,
            exactMatchOutcome: row.exactMatchOutcome,
            errors: [],
            warnings: row.warnings,
          });
          continue;
        }

        // Update existing account while strictly preserving existing isMyPostingAccount, phoneGroupId,
        // templates, quote presets, teamAdvantages, and non-empty profileUrl when import left it blank.
        const updateSet: Partial<typeof accounts.$inferInsert> = {
          nickname: row.nickname,
          profileUrl: row.resolvedProfileUrl,
          profileBindStatus: row.resolvedBindStatus,
          updatedAt: new Date(),
        };
        if (row.platformUid !== null) updateSet.platformUid = row.platformUid;
        if (row.city !== null) updateSet.city = row.city;
        if (row.tradeRole !== null) updateSet.tradeRole = row.tradeRole;
        if (row.publicTitle !== null) updateSet.publicTitle = row.publicTitle;
        if (row.serviceArea !== null) updateSet.serviceArea = row.serviceArea;
        if (row.defaultTone !== null) updateSet.defaultTone = row.defaultTone;

        const updated = await tx
          .update(accounts)
          .set(updateSet)
          .where(
            and(
              eq(accounts.id, row.existingAccountId!),
              eq(accounts.ownerUserId, ownerUserId),
            ),
          )
          .returning();

        const saved = updated[0];
        if (!saved) {
          throw new AppContractError(
            409,
            "CONFLICT",
            `导入期间账号 ${row.platformAccountCode} 发生并发变更，请重新预览后提交`,
          );
        }
        updatedCount += 1;
        if (saved.isMyPostingAccount) {
          preservedPostingAccountCount += 1;
        }
        if (saved.profileBindStatus === "bound") boundCount += 1;
        else pendingProfileCount += 1;

        const mapped = mapAccountRow(saved);
        savedAccounts.push(mapped);
        commitRows.push({
          rowNumber: row.rowNumber,
          action: "update",
          accountId: mapped.id,
          platform: mapped.platform,
          platformAccountCode: mapped.platformAccountCode,
          nickname: mapped.nickname,
          profileBindStatus: mapped.profileBindStatus,
          exactMatchOutcome: row.exactMatchOutcome,
          errors: [],
          warnings: row.warnings,
        });
      }

      const totals = await tx
        .select({
          isMyPostingAccount: accounts.isMyPostingAccount,
        })
        .from(accounts)
        .where(eq(accounts.ownerUserId, ownerUserId));

      const totalAccountsAfterImport = totals.length;
      const myPostingCountAfterImport = totals.filter((r) => r.isMyPostingAccount).length;

      return {
        summary: {
          totalRows: plan.summary.totalRows,
          createdCount,
          updatedCount,
          skippedInvalidCount,
          skippedDuplicateCount,
          boundCount,
          pendingProfileCount,
          exactMatchedCount: plan.summary.exactMatchedCount,
          nicknameOnlyRejectedCount: plan.summary.nicknameOnlyRejectedCount,
          preservedPostingAccountCount,
          totalAccountsAfterImport,
          myPostingCountAfterImport,
        },
        rows: commitRows,
        accounts: savedAccounts,
      };
    });
  }

  private async evaluateProfileBackfill(
    ownerUserId: string,
    input: ProfileBackfillRequest,
  ): Promise<{
    rows: ProfileBackfillRowResult[];
    existingPendingCount: number;
  }> {
    const parsedEntries =
      input.entries && input.entries.length > 0
        ? input.entries.map((entry, idx) => ({
            lineNumber: idx + 1,
            platform: entry.platform,
            platformAccountCode: normalizeTextAccountCode(entry.platformAccountCode),
            profileUrl: entry.profileUrl.trim(),
          }))
        : input.pasteText && input.pasteText.trim().length > 0
          ? parseProfileBackfillPaste(input.pasteText, input.defaultPlatform)
          : [];

    if (parsedEntries.length === 0) {
      throw new AppContractError(
        400,
        "VALIDATION_ERROR",
        "请至少粘贴或填写一条「平台账号号 + 主页链接」记录",
      );
    }

    const existingRows = await this.db
      .select()
      .from(accounts)
      .where(eq(accounts.ownerUserId, ownerUserId));

    const existingByKey = new Map<string, AccountRow>();
    const existingByUrl = new Map<string, AccountRow>();
    let existingPendingCount = 0;

    for (const row of existingRows) {
      if (row.profileBindStatus === "pending_profile") {
        existingPendingCount += 1;
      }
      existingByKey.set(makeAccountKey(row.platform as Platform, row.platformAccountCode), row);
      if (row.profileUrl) {
        const parsed = parseAndCanonicalizeProfileUrl(row.profileUrl);
        if (parsed) {
          existingByUrl.set(makePlatformUrlKey(row.platform as Platform, parsed.canonical), row);
        }
      }
    }

    const seenAccountKeys = new Set<string>();
    const claimedUrlInBatch = new Map<string, { code: string; nickname: string }>();
    const results: ProfileBackfillRowResult[] = [];

    for (const entry of parsedEntries) {
      if (!entry.platformAccountCode || !entry.profileUrl) {
        results.push({
          lineNumber: entry.lineNumber,
          platform: entry.platform,
          platformAccountCode: entry.platformAccountCode,
          profileUrl: entry.profileUrl,
          status: "invalid_url",
          accountId: null,
          nickname: null,
          conflictAccountCode: null,
          conflictAccountNickname: null,
          message: "格式不完整：每行需同时包含平台账号号和主页链接",
        });
        continue;
      }

      const parsedUrl = parseAndCanonicalizeProfileUrl(entry.profileUrl);
      if (!parsedUrl) {
        results.push({
          lineNumber: entry.lineNumber,
          platform: entry.platform,
          platformAccountCode: entry.platformAccountCode,
          profileUrl: entry.profileUrl,
          status: "invalid_url",
          accountId: null,
          nickname: null,
          conflictAccountCode: null,
          conflictAccountNickname: null,
          message: `主页链接格式无效：${entry.profileUrl}`,
        });
        continue;
      }

      const key = makeAccountKey(entry.platform, entry.platformAccountCode);
      const target = existingByKey.get(key);
      if (!target) {
        results.push({
          lineNumber: entry.lineNumber,
          platform: entry.platform,
          platformAccountCode: entry.platformAccountCode,
          profileUrl: parsedUrl.normalized,
          status: "account_not_found",
          accountId: null,
          nickname: null,
          conflictAccountCode: null,
          conflictAccountNickname: null,
          message: `公司账号库中未找到平台账号号「${entry.platformAccountCode}」`,
        });
        continue;
      }

      if (seenAccountKeys.has(key)) {
        results.push({
          lineNumber: entry.lineNumber,
          platform: entry.platform,
          platformAccountCode: entry.platformAccountCode,
          profileUrl: parsedUrl.normalized,
          status: "duplicate_in_batch",
          accountId: target.id,
          nickname: target.nickname,
          conflictAccountCode: null,
          conflictAccountNickname: null,
          message: `本次粘贴中重复出现账号「${entry.platformAccountCode}」，已忽略后续重复行`,
        });
        continue;
      }

      const urlKey = makePlatformUrlKey(entry.platform, parsedUrl.canonical);
      const existingUrlOwner = existingByUrl.get(urlKey);
      if (existingUrlOwner && existingUrlOwner.id !== target.id) {
        results.push({
          lineNumber: entry.lineNumber,
          platform: entry.platform,
          platformAccountCode: entry.platformAccountCode,
          profileUrl: parsedUrl.normalized,
          status: "url_ownership_conflict",
          accountId: target.id,
          nickname: target.nickname,
          conflictAccountCode: existingUrlOwner.platformAccountCode,
          conflictAccountNickname: existingUrlOwner.nickname,
          message: `链接归属冲突：该主页链接已绑定给「${existingUrlOwner.nickname}」（号：${existingUrlOwner.platformAccountCode}），请核对修正`,
        });
        continue;
      }

      const batchUrlOwner = claimedUrlInBatch.get(urlKey);
      if (batchUrlOwner && batchUrlOwner.code !== target.platformAccountCode) {
        results.push({
          lineNumber: entry.lineNumber,
          platform: entry.platform,
          platformAccountCode: entry.platformAccountCode,
          profileUrl: parsedUrl.normalized,
          status: "url_ownership_conflict",
          accountId: target.id,
          nickname: target.nickname,
          conflictAccountCode: batchUrlOwner.code,
          conflictAccountNickname: batchUrlOwner.nickname,
          message: `链接归属冲突：本次批量粘贴中已将该链接分配给「${batchUrlOwner.nickname}」（号：${batchUrlOwner.code}），请核对修正`,
        });
        continue;
      }

      if (this.profileExactMatchAdapter.verifyProfileUrlOwner) {
        const verification = await this.profileExactMatchAdapter.verifyProfileUrlOwner({
          platform: entry.platform,
          profileUrl: parsedUrl.normalized,
        });
        if (
          verification.verified &&
          verification.platformAccountCode &&
          verification.platformAccountCode.trim() !== target.platformAccountCode
        ) {
          results.push({
            lineNumber: entry.lineNumber,
            platform: entry.platform,
            platformAccountCode: entry.platformAccountCode,
            profileUrl: parsedUrl.normalized,
            status: "url_ownership_conflict",
            accountId: target.id,
            nickname: target.nickname,
            conflictAccountCode: verification.platformAccountCode.trim(),
            conflictAccountNickname: verification.nickname?.trim() || null,
            message: `外部核验归属冲突：该链接实际属于平台账号号「${verification.platformAccountCode.trim()}」，与当前行「${target.platformAccountCode}」不符，请修正`,
          });
          continue;
        }
      }

      seenAccountKeys.add(key);
      claimedUrlInBatch.set(urlKey, {
        code: target.platformAccountCode,
        nickname: target.nickname,
      });

      const currentCanonical = target.profileUrl
        ? parseAndCanonicalizeProfileUrl(target.profileUrl)?.canonical
        : null;
      if (currentCanonical === parsedUrl.canonical && target.profileBindStatus === "bound") {
        results.push({
          lineNumber: entry.lineNumber,
          platform: entry.platform,
          platformAccountCode: entry.platformAccountCode,
          profileUrl: parsedUrl.normalized,
          status: "already_same_url",
          accountId: target.id,
          nickname: target.nickname,
          conflictAccountCode: null,
          conflictAccountNickname: null,
          message: "该账号已绑定相同主页链接，无需变更",
        });
        continue;
      }

      results.push({
        lineNumber: entry.lineNumber,
        platform: entry.platform,
        platformAccountCode: entry.platformAccountCode,
        profileUrl: parsedUrl.normalized,
        status: "ready_to_bind",
        accountId: target.id,
        nickname: target.nickname,
        conflictAccountCode: null,
        conflictAccountNickname: null,
        message: `可绑定至「${target.nickname}」（号：${target.platformAccountCode}）`,
      });
    }

    return { rows: results, existingPendingCount };
  }

  private buildBackfillSummary(
    rows: ProfileBackfillRowResult[],
    remainingPendingProfileCount: number,
  ): ProfileBackfillResponse["summary"] {
    let readyCount = 0;
    let updatedCount = 0;
    let alreadySameCount = 0;
    let conflictCount = 0;
    let notFoundCount = 0;
    let invalidCount = 0;

    for (const row of rows) {
      switch (row.status) {
        case "ready_to_bind":
          readyCount += 1;
          break;
        case "updated":
          updatedCount += 1;
          break;
        case "already_same_url":
          alreadySameCount += 1;
          break;
        case "url_ownership_conflict":
          conflictCount += 1;
          break;
        case "account_not_found":
          notFoundCount += 1;
          break;
        case "invalid_url":
        case "duplicate_in_batch":
          invalidCount += 1;
          break;
      }
    }

    return {
      totalLines: rows.length,
      readyCount,
      updatedCount,
      alreadySameCount,
      conflictCount,
      notFoundCount,
      invalidCount,
      remainingPendingProfileCount,
    };
  }

  async previewProfileBackfill(
    ownerUserId: string,
    input: ProfileBackfillRequest,
  ): Promise<Omit<ProfileBackfillResponse, "requestId">> {
    const { rows, existingPendingCount } = await this.evaluateProfileBackfill(ownerUserId, input);
    return {
      summary: this.buildBackfillSummary(rows, existingPendingCount),
      rows,
    };
  }

  async commitProfileBackfill(
    ownerUserId: string,
    input: ProfileBackfillRequest,
  ): Promise<Omit<ProfileBackfillResponse, "requestId">> {
    const { rows } = await this.evaluateProfileBackfill(ownerUserId, input);

    return this.db.transaction(async (tx) => {
      const committedRows: ProfileBackfillRowResult[] = [];

      for (const row of rows) {
        if (row.status !== "ready_to_bind" || !row.accountId) {
          committedRows.push(row);
          continue;
        }

        const updated = await tx
          .update(accounts)
          .set({
            profileUrl: row.profileUrl,
            profileBindStatus: "bound",
            updatedAt: new Date(),
          })
          .where(and(eq(accounts.id, row.accountId), eq(accounts.ownerUserId, ownerUserId)))
          .returning();

        if (!updated[0]) {
          committedRows.push({
            ...row,
            status: "account_not_found",
            message: "保存时账号不存在，未更新",
          });
          continue;
        }

        committedRows.push({
          ...row,
          status: "updated",
          message: `已绑定主页链接至「${updated[0].nickname}」（号：${updated[0].platformAccountCode}）`,
        });
      }

      const pendingRows = await tx
        .select({ total: count() })
        .from(accounts)
        .where(
          and(
            eq(accounts.ownerUserId, ownerUserId),
            eq(accounts.profileBindStatus, "pending_profile"),
          ),
        );

      const remainingPendingProfileCount = Number(pendingRows[0]?.total ?? 0);
      return {
        summary: this.buildBackfillSummary(committedRows, remainingPendingProfileCount),
        rows: committedRows,
      };
    });
  }

  async updatePostingList(
    ownerUserId: string,
    input: UpdatePostingListRequest,
  ): Promise<{
    myPostingAccountIds: string[];
    myPostingCount: number;
    totalAccountCount: number;
  }> {
    const uniqueIds = Array.from(new Set(input.accountIds));

    return this.db.transaction(async (tx) => {
      if (uniqueIds.length > 0) {
        const ownedMatches = await tx
          .select({ id: accounts.id })
          .from(accounts)
          .where(and(eq(accounts.ownerUserId, ownerUserId), inArray(accounts.id, uniqueIds)));

        if (ownedMatches.length !== uniqueIds.length) {
          throw new AppContractError(
            404,
            "NOT_FOUND",
            "One or more specified accounts were not found for the current operator",
          );
        }
      }

      const now = new Date();
      if (input.mode === "replace") {
        await tx
          .update(accounts)
          .set({ isMyPostingAccount: false, updatedAt: now })
          .where(eq(accounts.ownerUserId, ownerUserId));

        if (uniqueIds.length > 0) {
          await tx
            .update(accounts)
            .set({ isMyPostingAccount: true, updatedAt: now })
            .where(and(eq(accounts.ownerUserId, ownerUserId), inArray(accounts.id, uniqueIds)));
        }
      } else if (input.mode === "add") {
        if (uniqueIds.length > 0) {
          await tx
            .update(accounts)
            .set({ isMyPostingAccount: true, updatedAt: now })
            .where(and(eq(accounts.ownerUserId, ownerUserId), inArray(accounts.id, uniqueIds)));
        }
      } else if (input.mode === "remove") {
        if (uniqueIds.length > 0) {
          await tx
            .update(accounts)
            .set({ isMyPostingAccount: false, updatedAt: now })
            .where(and(eq(accounts.ownerUserId, ownerUserId), inArray(accounts.id, uniqueIds)));
        }
      }

      const allOwned = await tx
        .select({ id: accounts.id, isMyPostingAccount: accounts.isMyPostingAccount })
        .from(accounts)
        .where(eq(accounts.ownerUserId, ownerUserId));

      const myPostingAccountIds = allOwned
        .filter((row) => row.isMyPostingAccount)
        .map((row) => row.id);

      return {
        myPostingAccountIds,
        myPostingCount: myPostingAccountIds.length,
        totalAccountCount: allOwned.length,
      };
    });
  }
}
