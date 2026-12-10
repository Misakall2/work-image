import { randomBytes, randomUUID } from "node:crypto";
import {
  type AppDatabase,
  accounts,
  deviceBindTokens,
  deviceGroupAuditLogs,
  devices,
  phoneGroups,
  userSessions,
  users,
} from "@work-image/db";
import type {
  BindDeviceRequest,
  CreatePhoneGroupRequest,
  DeviceDetail,
  DeviceGroupAuditAction,
  DeviceGroupAuditLog,
  DeviceType,
  ListDeviceAuditLogsQuery,
  PhoneGroup,
  Platform,
  UpdatePhoneGroupRequest,
} from "@work-image/shared";
import { and, asc, count, desc, eq, gt, inArray, isNull, type SQL } from "drizzle-orm";
import { deriveCsrfToken, generateSessionToken, sha256Hex } from "../auth/csrf.js";
import { verifyPassword } from "../auth/password.js";
import type { AuthConfig, AuthenticatedSession } from "../auth/service.js";
import { AppContractError } from "../errors.js";

const BIND_TOKEN_TTL_SECONDS = 10 * 60; // Spec §2.2: 10 minutes, single-use
const BIND_TOKEN_ENTROPY_BYTES = 18; // 144 bits (>= 128 bits requirement)

interface PgErrorWithCode {
  code?: string;
  cause?: { code?: string };
}

function getPgErrorCode(error: unknown): string | undefined {
  if (!error || typeof error !== "object") return undefined;
  const err = error as PgErrorWithCode;
  return err.code ?? err.cause?.code;
}

function assertDesktopActor(actor: AuthenticatedSession, actionLabel: string): void {
  if (actor.deviceType !== "pc") {
    throw new AppContractError(
      403,
      "FORBIDDEN",
      `Mobile devices cannot ${actionLabel}; please perform this action on desktop workbench`,
    );
  }
}

export interface IssuedBindToken {
  bindTokenId: string;
  phoneGroupId: string;
  phoneGroupName: string;
  bindCode: string;
  bindUrlPath: string;
  expiresAt: Date;
  ttlSeconds: number;
}

export interface BindMobileResult {
  sessionToken: string;
  session: AuthenticatedSession;
  bindAction: "bind" | "rebind";
  phoneGroupName: string;
  previousPhoneGroupId: string | null;
}

export class DevicesService {
  constructor(
    private readonly db: AppDatabase,
    private readonly authConfig: AuthConfig,
    private readonly now: () => Date = () => new Date(),
  ) {}

  private computeSessionExpiries(base: Date): { expiresAt: Date; idleExpiresAt: Date } {
    const absoluteMs = this.authConfig.absoluteTtlDays * 24 * 60 * 60 * 1000;
    const idleMs = this.authConfig.idleTtlDays * 24 * 60 * 60 * 1000;
    const expiresAt = new Date(base.getTime() + absoluteMs);
    const idleExpiresAt = new Date(Math.min(expiresAt.getTime(), base.getTime() + idleMs));
    return { expiresAt, idleExpiresAt };
  }

  private async hydratePhoneGroups(ownerUserId: string, groupIds?: string[]): Promise<PhoneGroup[]> {
    const groupWhere =
      groupIds && groupIds.length > 0
        ? and(eq(phoneGroups.ownerUserId, ownerUserId), inArray(phoneGroups.id, groupIds))
        : eq(phoneGroups.ownerUserId, ownerUserId);

    const groupRows = await this.db
      .select()
      .from(phoneGroups)
      .where(groupWhere)
      .orderBy(asc(phoneGroups.createdAt), asc(phoneGroups.name));

    if (groupRows.length === 0) {
      return [];
    }

    const ids = groupRows.map((g) => g.id);
    const [accountRows, deviceRows] = await Promise.all([
      this.db
        .select({
          id: accounts.id,
          platform: accounts.platform,
          platformAccountCode: accounts.platformAccountCode,
          nickname: accounts.nickname,
          isMyPostingAccount: accounts.isMyPostingAccount,
          phoneGroupId: accounts.phoneGroupId,
        })
        .from(accounts)
        .where(and(eq(accounts.ownerUserId, ownerUserId), inArray(accounts.phoneGroupId, ids)))
        .orderBy(asc(accounts.nickname), asc(accounts.platformAccountCode)),
      this.db
        .select({
          phoneGroupId: devices.phoneGroupId,
          revokedAt: devices.revokedAt,
        })
        .from(devices)
        .where(and(eq(devices.ownerUserId, ownerUserId), inArray(devices.phoneGroupId, ids))),
    ]);

    const accountsByGroup = new Map<string, PhoneGroup["accounts"]>();
    for (const acc of accountRows) {
      if (!acc.phoneGroupId) continue;
      const list = accountsByGroup.get(acc.phoneGroupId) ?? [];
      list.push({
        id: acc.id,
        platform: acc.platform as Platform,
        platformAccountCode: acc.platformAccountCode,
        nickname: acc.nickname,
        isMyPostingAccount: acc.isMyPostingAccount,
      });
      accountsByGroup.set(acc.phoneGroupId, list);
    }

    const activeCountByGroup = new Map<string, number>();
    const revokedCountByGroup = new Map<string, number>();
    for (const dev of deviceRows) {
      if (!dev.phoneGroupId) continue;
      if (dev.revokedAt) {
        revokedCountByGroup.set(dev.phoneGroupId, (revokedCountByGroup.get(dev.phoneGroupId) ?? 0) + 1);
      } else {
        activeCountByGroup.set(dev.phoneGroupId, (activeCountByGroup.get(dev.phoneGroupId) ?? 0) + 1);
      }
    }

    return groupRows.map((g) => {
      const assigned = accountsByGroup.get(g.id) ?? [];
      return {
        id: g.id,
        name: g.name,
        note: g.note,
        accounts: assigned,
        accountCount: assigned.length,
        activeDeviceCount: activeCountByGroup.get(g.id) ?? 0,
        revokedDeviceCount: revokedCountByGroup.get(g.id) ?? 0,
        createdAt: g.createdAt.toISOString(),
        updatedAt: g.updatedAt.toISOString(),
      };
    });
  }

  async listPhoneGroups(ownerUserId: string): Promise<PhoneGroup[]> {
    return this.hydratePhoneGroups(ownerUserId);
  }

  async createPhoneGroup(
    actor: AuthenticatedSession,
    input: CreatePhoneGroupRequest,
  ): Promise<PhoneGroup> {
    assertDesktopActor(actor, "create phone groups");

    const uniqueAccountIds = input.accountIds ? Array.from(new Set(input.accountIds)) : [];
    const current = this.now();

    let createdId: string;
    try {
      createdId = await this.db.transaction(async (tx) => {
        if (uniqueAccountIds.length > 0) {
          const owned = await tx
            .select({ id: accounts.id })
            .from(accounts)
            .where(and(eq(accounts.ownerUserId, actor.userId), inArray(accounts.id, uniqueAccountIds)));
          if (owned.length !== uniqueAccountIds.length) {
            throw new AppContractError(
              404,
              "NOT_FOUND",
              "One or more specified accounts were not found for the current operator",
            );
          }
        }

        const inserted = await tx
          .insert(phoneGroups)
          .values({
            ownerUserId: actor.userId,
            name: input.name,
            note: input.note ?? null,
            createdAt: current,
            updatedAt: current,
          })
          .returning({ id: phoneGroups.id });

        const groupId = inserted[0]?.id;
        if (!groupId) {
          throw new Error("Failed to insert phone group");
        }

        if (uniqueAccountIds.length > 0) {
          await tx
            .update(accounts)
            .set({ phoneGroupId: groupId, updatedAt: current })
            .where(and(eq(accounts.ownerUserId, actor.userId), inArray(accounts.id, uniqueAccountIds)));
        }

        return groupId;
      });
    } catch (error) {
      if (getPgErrorCode(error) === "23505") {
        throw new AppContractError(
          409,
          "CONFLICT",
          `手机分组名称「${input.name}」已存在，请使用不同名称`,
        );
      }
      throw error;
    }

    const hydrated = await this.hydratePhoneGroups(actor.userId, [createdId]);
    if (!hydrated[0]) {
      throw new Error("Created phone group could not be reloaded");
    }
    return hydrated[0];
  }

  async updatePhoneGroup(
    actor: AuthenticatedSession,
    phoneGroupId: string,
    input: UpdatePhoneGroupRequest,
  ): Promise<PhoneGroup> {
    assertDesktopActor(actor, "modify phone groups");

    const current = this.now();
    const uniqueAccountIds =
      input.accountIds !== undefined ? Array.from(new Set(input.accountIds)) : undefined;

    try {
      await this.db.transaction(async (tx) => {
        const existing = await tx
          .select({ id: phoneGroups.id })
          .from(phoneGroups)
          .where(and(eq(phoneGroups.id, phoneGroupId), eq(phoneGroups.ownerUserId, actor.userId)))
          .limit(1);

        if (!existing[0]) {
          throw new AppContractError(404, "NOT_FOUND", "Phone group not found");
        }

        const patch: Partial<typeof phoneGroups.$inferInsert> = {
          updatedAt: current,
        };
        if (input.name !== undefined) patch.name = input.name;
        if (input.note !== undefined) patch.note = input.note;

        await tx
          .update(phoneGroups)
          .set(patch)
          .where(and(eq(phoneGroups.id, phoneGroupId), eq(phoneGroups.ownerUserId, actor.userId)));

        if (uniqueAccountIds !== undefined) {
          if (uniqueAccountIds.length > 0) {
            const owned = await tx
              .select({ id: accounts.id })
              .from(accounts)
              .where(
                and(eq(accounts.ownerUserId, actor.userId), inArray(accounts.id, uniqueAccountIds)),
              );
            if (owned.length !== uniqueAccountIds.length) {
              throw new AppContractError(
                404,
                "NOT_FOUND",
                "One or more specified accounts were not found for the current operator",
              );
            }
          }

          // Unassign accounts currently belonging to this group first, then assign the new list
          await tx
            .update(accounts)
            .set({ phoneGroupId: null, updatedAt: current })
            .where(
              and(eq(accounts.ownerUserId, actor.userId), eq(accounts.phoneGroupId, phoneGroupId)),
            );

          if (uniqueAccountIds.length > 0) {
            await tx
              .update(accounts)
              .set({ phoneGroupId, updatedAt: current })
              .where(
                and(eq(accounts.ownerUserId, actor.userId), inArray(accounts.id, uniqueAccountIds)),
              );
          }
        }
      });
    } catch (error) {
      if (getPgErrorCode(error) === "23505") {
        throw new AppContractError(
          409,
          "CONFLICT",
          `手机分组名称「${input.name ?? ""}」已存在，请使用不同名称`,
        );
      }
      throw error;
    }

    const hydrated = await this.hydratePhoneGroups(actor.userId, [phoneGroupId]);
    if (!hydrated[0]) {
      throw new AppContractError(404, "NOT_FOUND", "Phone group not found");
    }
    return hydrated[0];
  }

  async deletePhoneGroup(actor: AuthenticatedSession, phoneGroupId: string): Promise<string> {
    assertDesktopActor(actor, "delete phone groups");

    const current = this.now();
    return this.db.transaction(async (tx) => {
      const existing = await tx
        .select({ id: phoneGroups.id })
        .from(phoneGroups)
        .where(and(eq(phoneGroups.id, phoneGroupId), eq(phoneGroups.ownerUserId, actor.userId)))
        .limit(1);

      if (!existing[0]) {
        throw new AppContractError(404, "NOT_FOUND", "Phone group not found");
      }

      const linkedDevices = await tx
        .select({ id: devices.id, revokedAt: devices.revokedAt })
        .from(devices)
        .where(and(eq(devices.ownerUserId, actor.userId), eq(devices.phoneGroupId, phoneGroupId)))
        .limit(1);

      if (linkedDevices.length > 0) {
        throw new AppContractError(
          409,
          "CONFLICT",
          "该分组下仍有关联手机设备记录（含历史审计引用），请先重绑设备或保留分组",
        );
      }

      const linkedTokens = await tx
        .select({ id: deviceBindTokens.id })
        .from(deviceBindTokens)
        .where(
          and(
            eq(deviceBindTokens.ownerUserId, actor.userId),
            eq(deviceBindTokens.phoneGroupId, phoneGroupId),
          ),
        )
        .limit(1);

      if (linkedTokens.length > 0) {
        throw new AppContractError(
          409,
          "CONFLICT",
          "该分组已签发过设备绑定码历史记录，为保持审计完整性不可物理删除，建议改名复用",
        );
      }

      await tx
        .update(accounts)
        .set({ phoneGroupId: null, updatedAt: current })
        .where(and(eq(accounts.ownerUserId, actor.userId), eq(accounts.phoneGroupId, phoneGroupId)));

      await tx
        .delete(phoneGroups)
        .where(and(eq(phoneGroups.id, phoneGroupId), eq(phoneGroups.ownerUserId, actor.userId)));

      return phoneGroupId;
    });
  }

  async issueBindToken(
    actor: AuthenticatedSession,
    phoneGroupId: string,
  ): Promise<IssuedBindToken> {
    assertDesktopActor(actor, "issue mobile device bind tokens");

    const groupRows = await this.db
      .select({ id: phoneGroups.id, name: phoneGroups.name })
      .from(phoneGroups)
      .where(and(eq(phoneGroups.id, phoneGroupId), eq(phoneGroups.ownerUserId, actor.userId)))
      .limit(1);

    const group = groupRows[0];
    if (!group) {
      throw new AppContractError(404, "NOT_FOUND", "Phone group not found");
    }

    const current = this.now();
    const expiresAt = new Date(current.getTime() + BIND_TOKEN_TTL_SECONDS * 1_000);
    const bindCode = randomBytes(BIND_TOKEN_ENTROPY_BYTES).toString("base64url");
    const tokenHash = sha256Hex(bindCode);

    const inserted = await this.db
      .insert(deviceBindTokens)
      .values({
        ownerUserId: actor.userId,
        phoneGroupId: group.id,
        tokenHash,
        expiresAt,
        consumedAt: null,
        createdByUserId: actor.userId,
        createdAt: current,
      })
      .returning({ id: deviceBindTokens.id });

    const tokenId = inserted[0]?.id;
    if (!tokenId) {
      throw new Error("Failed to issue device bind token");
    }

    return {
      bindTokenId: tokenId,
      phoneGroupId: group.id,
      phoneGroupName: group.name,
      bindCode,
      bindUrlPath: `/m?bindCode=${encodeURIComponent(bindCode)}`,
      expiresAt,
      ttlSeconds: BIND_TOKEN_TTL_SECONDS,
    };
  }

  /**
   * Atomically consume a single-use bind token under SELECT ... FOR UPDATE row lock (Spec §2.2),
   * create or rebind a mobile device, write device_group_audit_logs, and rotate session + CSRF.
   */
  async bindMobileDevice(params: {
    input: BindDeviceRequest;
    existingSession: AuthenticatedSession | null;
    ipAddress?: string;
    userAgent?: string;
  }): Promise<BindMobileResult> {
    const { input, existingSession } = params;

    let resolvedUser: { id: string; username: string };
    if (input.username && input.password) {
      const userRows = await this.db
        .select({
          id: users.id,
          username: users.username,
          passwordHash: users.passwordHash,
        })
        .from(users)
        .where(eq(users.username, input.username))
        .limit(1);
      const found = userRows[0];
      if (!found || !(await verifyPassword(found.passwordHash, input.password))) {
        throw new AppContractError(401, "UNAUTHORIZED", "Invalid username or password");
      }
      resolvedUser = { id: found.id, username: found.username };
    } else if (existingSession) {
      resolvedUser = { id: existingSession.userId, username: existingSession.username };
    } else {
      throw new AppContractError(
        401,
        "UNAUTHORIZED",
        "请先登录工作台或在绑定表单中填写工作台账号与密码",
      );
    }

    const tokenHash = sha256Hex(input.bindCode.trim());
    const current = this.now();
    const { expiresAt, idleExpiresAt } = this.computeSessionExpiries(current);
    const newSessionId = randomUUID();
    const newSessionToken = generateSessionToken();
    const newSessionTokenHash = sha256Hex(newSessionToken);
    const csrfEpoch = 1;
    const newCsrfToken = deriveCsrfToken(this.authConfig.csrfHmacKey, newSessionId, csrfEpoch);
    const newCsrfTokenHash = sha256Hex(newCsrfToken);

    return this.db.transaction(async (tx) => {
      // Spec §2.2: Lock bind token row with SELECT ... FOR UPDATE before validating & consuming
      const tokenRows = await tx
        .select({
          id: deviceBindTokens.id,
          ownerUserId: deviceBindTokens.ownerUserId,
          phoneGroupId: deviceBindTokens.phoneGroupId,
          expiresAt: deviceBindTokens.expiresAt,
          consumedAt: deviceBindTokens.consumedAt,
        })
        .from(deviceBindTokens)
        .where(eq(deviceBindTokens.tokenHash, tokenHash))
        .for("update")
        .limit(1);

      const token = tokenRows[0];
      if (!token) {
        throw new AppContractError(400, "VALIDATION_ERROR", "绑定码无效或不存在，请从电脑端重新生成");
      }

      if (token.ownerUserId !== resolvedUser.id) {
        throw new AppContractError(403, "FORBIDDEN", "该绑定码不属于当前工作台账号");
      }

      if (token.consumedAt !== null) {
        throw new AppContractError(409, "CONFLICT", "该绑定码已被使用，请从电脑端重新生成一次性绑定码");
      }

      if (token.expiresAt <= current) {
        throw new AppContractError(400, "VALIDATION_ERROR", "该绑定码已超过 10 分钟有效期，请重新生成");
      }

      const groupRows = await tx
        .select({ id: phoneGroups.id, name: phoneGroups.name })
        .from(phoneGroups)
        .where(and(eq(phoneGroups.id, token.phoneGroupId), eq(phoneGroups.ownerUserId, resolvedUser.id)))
        .limit(1);

      const group = groupRows[0];
      if (!group) {
        throw new AppContractError(404, "NOT_FOUND", "绑定码指向的手机分组不存在");
      }

      // Mark bind token consumed atomically inside the row-locked transaction
      await tx
        .update(deviceBindTokens)
        .set({ consumedAt: current })
        .where(eq(deviceBindTokens.id, token.id));

      let targetDeviceId: string;
      let targetDeviceName: string;
      let bindAction: "bind" | "rebind";
      let previousPhoneGroupId: string | null = null;

      const canRebindExistingMobile =
        existingSession !== null &&
        existingSession.userId === resolvedUser.id &&
        existingSession.deviceType === "mobile" &&
        input.rebindCurrentDevice;

      if (canRebindExistingMobile) {
        const existingDevRows = await tx
          .select({
            id: devices.id,
            deviceName: devices.deviceName,
            phoneGroupId: devices.phoneGroupId,
            revokedAt: devices.revokedAt,
          })
          .from(devices)
          .where(and(eq(devices.id, existingSession.deviceId), eq(devices.ownerUserId, resolvedUser.id)))
          .for("update")
          .limit(1);

        const existingDev = existingDevRows[0];
        if (existingDev && !existingDev.revokedAt) {
          previousPhoneGroupId = existingDev.phoneGroupId;
          targetDeviceName = input.deviceName?.trim() || existingDev.deviceName;
          await tx
            .update(devices)
            .set({
              phoneGroupId: group.id,
              deviceName: targetDeviceName,
              boundAt: current,
              lastSeenAt: current,
            })
            .where(eq(devices.id, existingDev.id));

          targetDeviceId = existingDev.id;
          bindAction = "rebind";
        } else {
          targetDeviceName = input.deviceName?.trim() || "Mobile Workbench";
          const insertedDev = await tx
            .insert(devices)
            .values({
              ownerUserId: resolvedUser.id,
              deviceType: "mobile",
              phoneGroupId: group.id,
              deviceName: targetDeviceName,
              boundAt: current,
              lastSeenAt: current,
              createdAt: current,
            })
            .returning({ id: devices.id });
          targetDeviceId = insertedDev[0]!.id;
          bindAction = "bind";
        }
      } else {
        targetDeviceName = input.deviceName?.trim() || "Mobile Workbench";
        const insertedDev = await tx
          .insert(devices)
          .values({
            ownerUserId: resolvedUser.id,
            deviceType: "mobile",
            phoneGroupId: group.id,
            deviceName: targetDeviceName,
            boundAt: current,
            lastSeenAt: current,
            createdAt: current,
          })
          .returning({ id: devices.id });
        targetDeviceId = insertedDev[0]!.id;
        bindAction = "bind";
      }

      // Append immutable device group audit log in the same transaction
      await tx.insert(deviceGroupAuditLogs).values({
        ownerUserId: resolvedUser.id,
        deviceId: targetDeviceId,
        actorUserId: resolvedUser.id,
        action: bindAction,
        oldPhoneGroupId: previousPhoneGroupId,
        newPhoneGroupId: group.id,
        createdAt: current,
      });

      // Rotate session: revoke current session if present (only when same user rebinding or replacing session)
      if (existingSession && existingSession.userId === resolvedUser.id) {
        await tx
          .update(userSessions)
          .set({ revokedAt: current })
          .where(and(eq(userSessions.id, existingSession.sessionId), isNull(userSessions.revokedAt)));
      }

      await tx.insert(userSessions).values({
        id: newSessionId,
        userId: resolvedUser.id,
        deviceId: targetDeviceId,
        sessionTokenHash: newSessionTokenHash,
        csrfEpoch,
        csrfTokenHash: newCsrfTokenHash,
        expiresAt,
        idleExpiresAt,
        ipAddress: params.ipAddress ?? null,
        userAgent: params.userAgent ?? null,
        createdAt: current,
      });

      return {
        sessionToken: newSessionToken,
        bindAction,
        phoneGroupName: group.name,
        previousPhoneGroupId,
        session: {
          sessionId: newSessionId,
          userId: resolvedUser.id,
          username: resolvedUser.username,
          deviceId: targetDeviceId,
          deviceType: "mobile",
          deviceName: targetDeviceName,
          phoneGroupId: group.id,
          csrfEpoch,
          csrfTokenHash: newCsrfTokenHash,
          csrfToken: newCsrfToken,
          expiresAt,
          idleExpiresAt,
        },
      };
    });
  }

  async listDevices(actor: AuthenticatedSession): Promise<DeviceDetail[]> {
    const current = this.now();
    const [deviceRows, groupRows, activeSessionRows] = await Promise.all([
      this.db
        .select()
        .from(devices)
        .where(eq(devices.ownerUserId, actor.userId))
        .orderBy(desc(devices.lastSeenAt), desc(devices.createdAt)),
      this.db
        .select({ id: phoneGroups.id, name: phoneGroups.name })
        .from(phoneGroups)
        .where(eq(phoneGroups.ownerUserId, actor.userId)),
      this.db
        .select({ deviceId: userSessions.deviceId })
        .from(userSessions)
        .where(
          and(
            eq(userSessions.userId, actor.userId),
            isNull(userSessions.revokedAt),
            gt(userSessions.expiresAt, current),
            gt(userSessions.idleExpiresAt, current),
          ),
        ),
    ]);

    const groupNameById = new Map(groupRows.map((g) => [g.id, g.name]));
    const activeCountByDevice = new Map<string, number>();
    for (const s of activeSessionRows) {
      activeCountByDevice.set(s.deviceId, (activeCountByDevice.get(s.deviceId) ?? 0) + 1);
    }

    return deviceRows.map((d) => ({
      id: d.id,
      deviceType: d.deviceType as DeviceType,
      deviceName: d.deviceName,
      phoneGroupId: d.phoneGroupId,
      phoneGroupName: d.phoneGroupId ? groupNameById.get(d.phoneGroupId) ?? null : null,
      boundAt: d.boundAt ? d.boundAt.toISOString() : null,
      lastSeenAt: d.lastSeenAt ? d.lastSeenAt.toISOString() : null,
      revokedAt: d.revokedAt ? d.revokedAt.toISOString() : null,
      revokedReason: d.revokedReason,
      activeSessionCount: activeCountByDevice.get(d.id) ?? 0,
      isCurrentDevice: d.id === actor.deviceId,
      createdAt: d.createdAt.toISOString(),
    }));
  }

  async listAuditLogs(
    ownerUserId: string,
    query: ListDeviceAuditLogsQuery,
  ): Promise<{ items: DeviceGroupAuditLog[]; total: number }> {
    const conditions: SQL[] = [eq(deviceGroupAuditLogs.ownerUserId, ownerUserId)];
    if (query.deviceId) {
      conditions.push(eq(deviceGroupAuditLogs.deviceId, query.deviceId));
    }
    if (query.action) {
      conditions.push(eq(deviceGroupAuditLogs.action, query.action));
    }

    const whereClause = and(...conditions);
    const offset = (query.page - 1) * query.pageSize;

    const [totalRows, logRows, deviceRows, groupRows, userRows] = await Promise.all([
      this.db.select({ total: count() }).from(deviceGroupAuditLogs).where(whereClause),
      this.db
        .select()
        .from(deviceGroupAuditLogs)
        .where(whereClause)
        .orderBy(desc(deviceGroupAuditLogs.createdAt), desc(deviceGroupAuditLogs.id))
        .limit(query.pageSize)
        .offset(offset),
      this.db
        .select({ id: devices.id, deviceName: devices.deviceName, deviceType: devices.deviceType })
        .from(devices)
        .where(eq(devices.ownerUserId, ownerUserId)),
      this.db
        .select({ id: phoneGroups.id, name: phoneGroups.name })
        .from(phoneGroups)
        .where(eq(phoneGroups.ownerUserId, ownerUserId)),
      this.db
        .select({ id: users.id, username: users.username })
        .from(users)
        .where(eq(users.id, ownerUserId))
        .limit(1),
    ]);

    const deviceMap = new Map(deviceRows.map((d) => [d.id, d]));
    const groupMap = new Map(groupRows.map((g) => [g.id, g.name]));
    const actorUsername = userRows[0]?.username ?? "operator";

    return {
      total: Number(totalRows[0]?.total ?? 0),
      items: logRows.map((log) => {
        const dev = deviceMap.get(log.deviceId);
        return {
          id: log.id,
          deviceId: log.deviceId,
          deviceName: dev?.deviceName ?? "Unknown Device",
          deviceType: (dev?.deviceType ?? "mobile") as DeviceType,
          actorUserId: log.actorUserId,
          actorUsername,
          action: log.action as DeviceGroupAuditAction,
          oldPhoneGroupId: log.oldPhoneGroupId,
          oldPhoneGroupName: log.oldPhoneGroupId ? groupMap.get(log.oldPhoneGroupId) ?? null : null,
          newPhoneGroupId: log.newPhoneGroupId,
          newPhoneGroupName: log.newPhoneGroupId ? groupMap.get(log.newPhoneGroupId) ?? null : null,
          createdAt: log.createdAt.toISOString(),
        };
      }),
    };
  }
}
