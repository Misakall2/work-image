import type { AccountExactMatchOutcome, Platform } from "@work-image/shared";

export interface ProfileMatchCandidate {
  profileUrl: string;
  platformUid?: string | null;
  /** Exact platform account code returned by the external source (e.g. XHS ID). Null if only nickname matched. */
  matchedPlatformAccountCode: string | null;
  matchedNickname?: string | null;
}

export interface ProfileUrlOwnershipVerification {
  /** True only when the data source actually verified ownership for this profile URL. */
  verified: boolean;
  platformAccountCode: string | null;
  platformUid?: string | null;
  nickname?: string | null;
}

/**
 * Decoupled adapter for exact platform-account-code profile matching & optional URL ownership verification.
 * Per ADR-0001, no live external patrol data source is configured in Phase 0/1/2A; the default adapter
 * returns supportsExactProfileMatch=false so missing-URL accounts enter pending_profile honestly.
 */
export interface ProfileExactMatchAdapter {
  readonly supportsExactProfileMatch: boolean;
  lookupCandidates(input: {
    platform: Platform;
    platformAccountCode: string;
    nickname: string;
  }): Promise<ProfileMatchCandidate[]>;
  verifyProfileUrlOwner?(input: {
    platform: Platform;
    profileUrl: string;
  }): Promise<ProfileUrlOwnershipVerification>;
}

export class NoopProfileExactMatchAdapter implements ProfileExactMatchAdapter {
  readonly supportsExactProfileMatch = false;

  async lookupCandidates(): Promise<ProfileMatchCandidate[]> {
    return [];
  }
}

export interface EvaluatedExactMatch {
  outcome: AccountExactMatchOutcome;
  profileUrl: string | null;
  platformUid: string | null;
  warning: string | null;
}

function normalizeHttpUrl(raw: string): string | null {
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

/**
 * Core PRD §3.2 & §7.1 rule: ONLY exact platformAccountCode match may auto-bind a profile URL.
 * Nickname-only candidates are strictly forbidden from auto-binding and must remain pending_profile.
 */
export async function evaluateExactProfileMatch(
  adapter: ProfileExactMatchAdapter,
  input: {
    platform: Platform;
    platformAccountCode: string;
    nickname: string;
  },
): Promise<EvaluatedExactMatch> {
  if (!adapter.supportsExactProfileMatch) {
    return {
      outcome: "adapter_unavailable",
      profileUrl: null,
      platformUid: null,
      warning: "当前未接入可精确匹配主页的数据源（ADR-0001），缺主页链接账号将进入「待补主页」",
    };
  }

  const candidates = await adapter.lookupCandidates(input);
  if (candidates.length === 0) {
    return {
      outcome: "unmatched",
      profileUrl: null,
      platformUid: null,
      warning: null,
    };
  }

  const targetCode = input.platformAccountCode.trim();
  const exactMatches: Array<{ url: string; uid: string | null }> = [];
  let hasNicknameOnlyCandidate = false;

  for (const candidate of candidates) {
    const validUrl = normalizeHttpUrl(candidate.profileUrl);
    if (!validUrl) continue;

    const candidateCode = candidate.matchedPlatformAccountCode?.trim() ?? null;
    if (candidateCode && candidateCode === targetCode) {
      if (!exactMatches.some((item) => item.url === validUrl)) {
        exactMatches.push({
          url: validUrl,
          uid: candidate.platformUid?.trim() || null,
        });
      }
    } else if (
      candidate.matchedNickname &&
      candidate.matchedNickname.trim() === input.nickname.trim()
    ) {
      hasNicknameOnlyCandidate = true;
    }
  }

  if (exactMatches.length === 1) {
    return {
      outcome: "matched",
      profileUrl: exactMatches[0]!.url,
      platformUid: exactMatches[0]!.uid,
      warning: null,
    };
  }

  if (exactMatches.length > 1) {
    return {
      outcome: "unmatched",
      profileUrl: null,
      platformUid: null,
      warning: `按平台账号号 ${targetCode} 返回多个候选主页，已转入「待补主页」由人工确认`,
    };
  }

  if (hasNicknameOnlyCandidate) {
    return {
      outcome: "nickname_only_rejected",
      profileUrl: null,
      platformUid: null,
      warning: `仅发现同昵称候选但平台账号号不匹配，严禁按昵称自动绑定，已转入「待补主页」`,
    };
  }

  return {
    outcome: "unmatched",
    profileUrl: null,
    platformUid: null,
    warning: null,
  };
}
