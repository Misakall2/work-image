import { randomUUID } from "node:crypto";
import {
  type AppDatabase,
  deviceGroupAuditLogs,
  devices,
  userSessions,
  users,
} from "@work-image/db";
import type { DeviceType } from "@work-image/shared";
import { and, eq, isNull } from "drizzle-orm";
import { AppContractError, createAuthSecurityError } from "../errors.js";
import { deriveCsrfToken, generateSessionToken, sha256Hex } from "./csrf.js";
import { hashPassword, verifyPassword } from "./password.js";

export interface AuthConfig {
  cookieName: string;
  cookieSecure: boolean;
  absoluteTtlDays: number;
  idleTtlDays: number;
  csrfHmacKey: Buffer;
  allowedOrigins: Set<string>;
}

export interface AuthenticatedSession {
  sessionId: string;
  userId: string;
  username: string;
  deviceId: string;
  deviceType: DeviceType;
  deviceName: string;
  phoneGroupId: string | null;
  csrfEpoch: number;
  csrfTokenHash: string;
  csrfToken: string;
  expiresAt: Date;
  idleExpiresAt: Date;
}

export interface LoginResult {
  sessionToken: string;
  session: AuthenticatedSession;
}

export class AuthService {
  constructor(
    private readonly db: AppDatabase,
    private readonly config: AuthConfig,
    private readonly now: () => Date = () => new Date(),
  ) {}

  private computeExpiries(base: Date): { expiresAt: Date; idleExpiresAt: Date } {
    const absoluteMs = this.config.absoluteTtlDays * 24 * 60 * 60 * 1000;
    const idleMs = this.config.idleTtlDays * 24 * 60 * 60 * 1000;
    const expiresAt = new Date(base.getTime() + absoluteMs);
    const idleExpiresAt = new Date(Math.min(expiresAt.getTime(), base.getTime() + idleMs));
    return { expiresAt, idleExpiresAt };
  }

  async login(params: {
    username: string;
    password: string;
    deviceName?: string;
    deviceId?: string;
    ipAddress?: string;
    userAgent?: string;
  }): Promise<LoginResult | null> {
    const userRows = await this.db
      .select({
        id: users.id,
        username: users.username,
        passwordHash: users.passwordHash,
      })
      .from(users)
      .where(eq(users.username, params.username))
      .limit(1);

    const user = userRows[0];
    if (!user) {
      return null;
    }

    const passwordOk = await verifyPassword(user.passwordHash, params.password);
    if (!passwordOk) {
      return null;
    }

    const current = this.now();
    const { expiresAt, idleExpiresAt } = this.computeExpiries(current);
    const sessionId = randomUUID();
    const sessionToken = generateSessionToken();
    const sessionTokenHash = sha256Hex(sessionToken);
    const csrfEpoch = 1;
    const csrfToken = deriveCsrfToken(this.config.csrfHmacKey, sessionId, csrfEpoch);
    const csrfTokenHash = sha256Hex(csrfToken);

    const result = await this.db.transaction(async (tx) => {
      let deviceRecord:
        | { id: string; deviceType: string; deviceName: string; phoneGroupId: string | null }
        | undefined;

      if (params.deviceId) {
        const existingDevices = await tx
          .select({
            id: devices.id,
            deviceType: devices.deviceType,
            deviceName: devices.deviceName,
            phoneGroupId: devices.phoneGroupId,
            revokedAt: devices.revokedAt,
          })
          .from(devices)
          .where(and(eq(devices.id, params.deviceId), eq(devices.ownerUserId, user.id)))
          .limit(1);

        const found = existingDevices[0];
        if (found) {
          if (found.revokedAt) {
            throw createAuthSecurityError({
              code: "DEVICE_REVOKED",
              message: "Device has been revoked; re-authentication on an active device is required",
              requiresRelogin: true,
            });
          }
          await tx
            .update(devices)
            .set({ lastSeenAt: current })
            .where(eq(devices.id, found.id));
          deviceRecord = found;
        }
      }

      if (!deviceRecord) {
        const insertedDevices = await tx
          .insert(devices)
          .values({
            ownerUserId: user.id,
            deviceType: "pc",
            phoneGroupId: null,
            deviceName: params.deviceName?.trim() || "Desktop Browser",
            boundAt: current,
            lastSeenAt: current,
          })
          .returning({
            id: devices.id,
            deviceType: devices.deviceType,
            deviceName: devices.deviceName,
            phoneGroupId: devices.phoneGroupId,
          });
        deviceRecord = insertedDevices[0];
      }

      if (!deviceRecord) {
        throw new Error("Failed to resolve device during login");
      }

      await tx.insert(userSessions).values({
        id: sessionId,
        userId: user.id,
        deviceId: deviceRecord.id,
        sessionTokenHash,
        csrfEpoch,
        csrfTokenHash,
        expiresAt,
        idleExpiresAt,
        ipAddress: params.ipAddress ?? null,
        userAgent: params.userAgent ?? null,
      });

      return deviceRecord;
    });

    return {
      sessionToken,
      session: {
        sessionId,
        userId: user.id,
        username: user.username,
        deviceId: result.id,
        deviceType: result.deviceType as DeviceType,
        deviceName: result.deviceName,
        phoneGroupId: result.phoneGroupId,
        csrfEpoch,
        csrfTokenHash,
        csrfToken,
        expiresAt,
        idleExpiresAt,
      },
    };
  }

  /**
   * Resolve and validate session cookie; slide idle_expires_at WITHOUT altering csrf_epoch/csrf_token_hash.
   */
  async authenticateSession(rawSessionToken: string): Promise<AuthenticatedSession> {
    if (!rawSessionToken) {
      throw new AppContractError(401, "UNAUTHORIZED", "Authentication required");
    }

    const tokenHash = sha256Hex(rawSessionToken);
    const rows = await this.db
      .select({
        sessionId: userSessions.id,
        userId: userSessions.userId,
        deviceId: userSessions.deviceId,
        csrfEpoch: userSessions.csrfEpoch,
        csrfTokenHash: userSessions.csrfTokenHash,
        expiresAt: userSessions.expiresAt,
        idleExpiresAt: userSessions.idleExpiresAt,
        sessionRevokedAt: userSessions.revokedAt,
        deviceType: devices.deviceType,
        deviceName: devices.deviceName,
        phoneGroupId: devices.phoneGroupId,
        deviceRevokedAt: devices.revokedAt,
        username: users.username,
      })
      .from(userSessions)
      .innerJoin(devices, and(eq(userSessions.deviceId, devices.id), eq(userSessions.userId, devices.ownerUserId)))
      .innerJoin(users, eq(userSessions.userId, users.id))
      .where(eq(userSessions.sessionTokenHash, tokenHash))
      .limit(1);

    const row = rows[0];
    if (!row) {
      throw new AppContractError(401, "UNAUTHORIZED", "Invalid or expired session");
    }

    if (row.deviceRevokedAt) {
      throw createAuthSecurityError({
        code: "DEVICE_REVOKED",
        message: "This device has been revoked by the desktop workbench",
        requiresRelogin: true,
      });
    }

    const current = this.now();
    if (row.sessionRevokedAt || row.expiresAt <= current || row.idleExpiresAt <= current) {
      throw new AppContractError(401, "UNAUTHORIZED", "Session expired or revoked");
    }

    // Sliding idle renewal: preserve csrf_epoch and csrf_token_hash per Spec §2.2
    const idleMs = this.config.idleTtlDays * 24 * 60 * 60 * 1000;
    const nextIdleExpiresAt = new Date(
      Math.min(row.expiresAt.getTime(), current.getTime() + idleMs),
    );

    if (nextIdleExpiresAt.getTime() > row.idleExpiresAt.getTime()) {
      await this.db
        .update(userSessions)
        .set({ idleExpiresAt: nextIdleExpiresAt })
        .where(eq(userSessions.id, row.sessionId));
    }

    await this.db
      .update(devices)
      .set({ lastSeenAt: current })
      .where(eq(devices.id, row.deviceId));

    const csrfToken = deriveCsrfToken(this.config.csrfHmacKey, row.sessionId, row.csrfEpoch);

    return {
      sessionId: row.sessionId,
      userId: row.userId,
      username: row.username,
      deviceId: row.deviceId,
      deviceType: row.deviceType as DeviceType,
      deviceName: row.deviceName,
      phoneGroupId: row.phoneGroupId,
      csrfEpoch: row.csrfEpoch,
      csrfTokenHash: row.csrfTokenHash,
      csrfToken,
      expiresAt: row.expiresAt,
      idleExpiresAt: nextIdleExpiresAt,
    };
  }

  async logout(sessionId: string): Promise<void> {
    const current = this.now();
    await this.db
      .update(userSessions)
      .set({ revokedAt: current })
      .where(and(eq(userSessions.id, sessionId), isNull(userSessions.revokedAt)));
  }

  async changePassword(params: {
    auth: AuthenticatedSession;
    currentPassword: string;
    newPassword: string;
    ipAddress?: string;
    userAgent?: string;
  }): Promise<LoginResult> {
    const userRows = await this.db
      .select({ passwordHash: users.passwordHash })
      .from(users)
      .where(eq(users.id, params.auth.userId))
      .limit(1);

    const existing = userRows[0];
    if (!existing || !(await verifyPassword(existing.passwordHash, params.currentPassword))) {
      throw new AppContractError(401, "UNAUTHORIZED", "Current password is incorrect");
    }

    const newPasswordHash = await hashPassword(params.newPassword);
    const current = this.now();
    const { expiresAt, idleExpiresAt } = this.computeExpiries(current);
    const newSessionId = randomUUID();
    const newSessionToken = generateSessionToken();
    const newSessionTokenHash = sha256Hex(newSessionToken);
    const csrfEpoch = 1;
    const newCsrfToken = deriveCsrfToken(this.config.csrfHmacKey, newSessionId, csrfEpoch);
    const newCsrfTokenHash = sha256Hex(newCsrfToken);

    await this.db.transaction(async (tx) => {
      await tx
        .update(users)
        .set({ passwordHash: newPasswordHash })
        .where(eq(users.id, params.auth.userId));

      // Revoke all previous sessions for this user and issue a fresh rotated session
      await tx
        .update(userSessions)
        .set({ revokedAt: current })
        .where(and(eq(userSessions.userId, params.auth.userId), isNull(userSessions.revokedAt)));

      await tx.insert(userSessions).values({
        id: newSessionId,
        userId: params.auth.userId,
        deviceId: params.auth.deviceId,
        sessionTokenHash: newSessionTokenHash,
        csrfEpoch,
        csrfTokenHash: newCsrfTokenHash,
        expiresAt,
        idleExpiresAt,
        ipAddress: params.ipAddress ?? null,
        userAgent: params.userAgent ?? null,
      });
    });

    return {
      sessionToken: newSessionToken,
      session: {
        ...params.auth,
        sessionId: newSessionId,
        csrfEpoch,
        csrfTokenHash: newCsrfTokenHash,
        csrfToken: newCsrfToken,
        expiresAt,
        idleExpiresAt,
      },
    };
  }

  async revokeDevice(params: {
    actor: AuthenticatedSession;
    targetDeviceId: string;
    reason?: string;
  }): Promise<{ revokedAt: Date; revokedSessionsCount: number }> {
    if (params.actor.deviceType !== "pc") {
      throw new AppContractError(403, "FORBIDDEN", "Only desktop devices can revoke other devices");
    }

    const current = this.now();

    return this.db.transaction(async (tx) => {
      const targetRows = await tx
        .select({
          id: devices.id,
          phoneGroupId: devices.phoneGroupId,
          revokedAt: devices.revokedAt,
        })
        .from(devices)
        .where(and(eq(devices.id, params.targetDeviceId), eq(devices.ownerUserId, params.actor.userId)))
        .limit(1);

      const target = targetRows[0];
      if (!target) {
        throw new AppContractError(404, "NOT_FOUND", "Device not found");
      }

      if (!target.revokedAt) {
        await tx
          .update(devices)
          .set({
            revokedAt: current,
            revokedReason: params.reason ?? "Revoked from desktop workbench",
          })
          .where(eq(devices.id, target.id));
      }

      const revokedSessions = await tx
        .update(userSessions)
        .set({ revokedAt: current })
        .where(and(eq(userSessions.deviceId, target.id), isNull(userSessions.revokedAt)))
        .returning({ id: userSessions.id });

      await tx.insert(deviceGroupAuditLogs).values({
        ownerUserId: params.actor.userId,
        deviceId: target.id,
        actorUserId: params.actor.userId,
        action: "revoke",
        oldPhoneGroupId: target.phoneGroupId,
        newPhoneGroupId: null,
      });

      return {
        revokedAt: target.revokedAt ?? current,
        revokedSessionsCount: revokedSessions.length,
      };
    });
  }
}
