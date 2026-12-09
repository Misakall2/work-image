import type {
  FieldState,
  PatrolAdapterCapabilities,
  PatrolCommentItem,
  PatrolFetchMode,
  PatrolPostItem,
  Platform,
} from "@work-image/shared";

export type ProfileMatchResult =
  | { status: "exact_matched"; profileUrl: string; platformUid?: string }
  | { status: "ambiguous_nickname_only"; candidatesCount: number }
  | { status: "not_found" }
  | { status: "error"; code: string; message: string };

export interface FetchAccountPostsParams {
  accountId: string;
  platformAccountCode: string;
  profileUrl: string;
  mode: PatrolFetchMode;
  cursor?: string;
}

export interface FetchAccountPostsResult {
  fetchStatus: "completed" | "partial_pages" | "failed";
  /** True ONLY when the source positively verified zero posts within the target window. */
  isEmptyVerified: boolean;
  posts: PatrolPostItem[];
  nextCursor?: string;
  errorCode?: string;
}

export interface FetchPostDetailResult {
  title: FieldState<string>;
  body: FieldState<string>;
  commentsMode: "traceable_items" | "count_only" | "unavailable";
  comments: PatrolCommentItem[];
  observedAt: string;
}

/**
 * Unified PatrolSourceAdapter contract (Tech Spec §2.1).
 * Decouples business coverage/recommendation logic from concrete third-party data sources.
 */
export interface PatrolSourceAdapter {
  readonly name: string;
  readonly platform: Platform;
  readonly capabilities: PatrolAdapterCapabilities;

  matchProfileByAccountCode(platformAccountCode: string): Promise<ProfileMatchResult>;
  fetchAccountPosts(params: FetchAccountPostsParams): Promise<FetchAccountPostsResult>;
  fetchPostDetail(params: { platformPostId: string; url: string }): Promise<FetchPostDetailResult>;
}

export type MockAccountScenario =
  | { kind: "valid"; posts: PatrolPostItem[] }
  | { kind: "empty_verified" }
  | { kind: "empty_unverified" }
  | { kind: "partial_pages"; posts: PatrolPostItem[]; nextCursor?: string }
  | { kind: "failed"; errorCode: string };

export interface MockPatrolSourceAdapterOptions {
  platform?: Platform;
  name?: string;
  capabilities?: Partial<PatrolAdapterCapabilities>;
  profileMatches?: Record<string, ProfileMatchResult>;
  accountScenarios?: Record<string, MockAccountScenario>;
  postDetails?: Record<string, FetchPostDetailResult>;
  now?: () => Date;
}

/**
 * Deterministic MockPatrolSourceAdapter for P2B-01 testing and ADR-0001 decoupled development.
 * Explicitly declares itself as a mock adapter and never pretends to be a live external patrol source.
 */
export class MockPatrolSourceAdapter implements PatrolSourceAdapter {
  readonly name: string;
  readonly platform: Platform;
  readonly capabilities: PatrolAdapterCapabilities;

  private readonly profileMatches: Map<string, ProfileMatchResult>;
  private readonly accountScenarios: Map<string, MockAccountScenario>;
  private readonly postDetails: Map<string, FetchPostDetailResult>;
  private readonly now: () => Date;

  constructor(options: MockPatrolSourceAdapterOptions = {}) {
    this.platform = options.platform ?? "xhs";
    this.name = options.name ?? "mock_patrol_adapter";
    this.capabilities = {
      supportsExactProfileMatch: options.capabilities?.supportsExactProfileMatch ?? true,
      supportsPostBody: options.capabilities?.supportsPostBody ?? true,
      supportsCommentDetail: options.capabilities?.supportsCommentDetail ?? true,
      supportsUnattendedSchedule: options.capabilities?.supportsUnattendedSchedule ?? true,
      supportsHistoryPagination: options.capabilities?.supportsHistoryPagination ?? true,
    };
    this.profileMatches = new Map(Object.entries(options.profileMatches ?? {}));
    this.accountScenarios = new Map(Object.entries(options.accountScenarios ?? {}));
    this.postDetails = new Map(Object.entries(options.postDetails ?? {}));
    this.now = options.now ?? (() => new Date());
  }

  setAccountScenario(platformAccountCode: string, scenario: MockAccountScenario): void {
    this.accountScenarios.set(platformAccountCode, scenario);
  }

  async matchProfileByAccountCode(platformAccountCode: string): Promise<ProfileMatchResult> {
    return this.profileMatches.get(platformAccountCode) ?? { status: "not_found" };
  }

  async fetchAccountPosts(params: FetchAccountPostsParams): Promise<FetchAccountPostsResult> {
    const scenario = this.accountScenarios.get(params.platformAccountCode);
    if (!scenario) {
      const observedAt = this.now().toISOString();
      const publishedAt = new Date(this.now().getTime() - 24 * 60 * 60 * 1000).toISOString();
      return {
        fetchStatus: "completed",
        isEmptyVerified: false,
        posts: [
          {
            platformPostId: `mock_${params.platformAccountCode}_1`,
            url: `${params.profileUrl.replace(/\/+$/, "")}/item/mock_${params.platformAccountCode}_1`,
            title: { status: "ok", value: `Mock 装修案例 ${params.platformAccountCode}` },
            body: {
              status: "ok",
              value: `账号 ${params.platformAccountCode} 的模拟公开作品正文，用于 P2B-01 巡查联调。`,
            },
            publishedAt: { status: "ok", value: publishedAt },
            observedAt,
            likesCount: { status: "ok", value: 18 },
            commentsCount: { status: "ok", value: 3 },
          },
        ],
      };
    }

    switch (scenario.kind) {
      case "valid":
        return {
          fetchStatus: "completed",
          isEmptyVerified: false,
          posts: scenario.posts,
        };
      case "empty_verified":
        return {
          fetchStatus: "completed",
          isEmptyVerified: true,
          posts: [],
        };
      case "empty_unverified":
        return {
          fetchStatus: "completed",
          isEmptyVerified: false,
          posts: [],
        };
      case "partial_pages":
        return {
          fetchStatus: "partial_pages",
          isEmptyVerified: false,
          posts: scenario.posts,
          nextCursor: scenario.nextCursor,
        };
      case "failed":
        return {
          fetchStatus: "failed",
          isEmptyVerified: false,
          posts: [],
          errorCode: scenario.errorCode,
        };
    }
  }

  async fetchPostDetail(params: {
    platformPostId: string;
    url: string;
  }): Promise<FetchPostDetailResult> {
    const preset = this.postDetails.get(params.platformPostId);
    if (preset) return preset;
    return {
      title: { status: "ok", value: `Mock Detail ${params.platformPostId}` },
      body: { status: "ok", value: `Mock post body for ${params.platformPostId}` },
      commentsMode: "traceable_items",
      comments: [],
      observedAt: this.now().toISOString(),
    };
  }
}
