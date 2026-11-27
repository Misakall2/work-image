import { type AppDatabase, accounts } from "@work-image/db";
import {
  type Account,
  type CreateAccountRequest,
  type ListAccountsQuery,
  type Platform,
  type ProfileBindStatus,
  QuotePresetSchema,
  type UpdateAccountRequest,
} from "@work-image/shared";
import { and, count, desc, eq, ilike, or, type SQL } from "drizzle-orm";
import { z } from "zod";
import { AppContractError } from "../errors.js";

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

export class AccountsService {
  constructor(private readonly db: AppDatabase) {}

  async list(
    ownerUserId: string,
    query: ListAccountsQuery,
  ): Promise<{ items: Account[]; total: number }> {
    const conditions: SQL[] = [eq(accounts.ownerUserId, ownerUserId)];

    if (query.platform) {
      conditions.push(eq(accounts.platform, query.platform));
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
}
