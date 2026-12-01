import type {
  CheckRunStatus,
  CheckRunSummaryMeta,
  DupMatch,
  MustKeepCheckItem,
  PlaceholderHit,
  RiskHit,
  RiskWordRuleItem,
} from "@work-image/shared";

export const DUP_MIN_MATCH_LEN = 12;
export const DUP_WARN_THRESHOLD = 0.05;

export interface DupCorpusDocument {
  sourceType: "task_reference" | "reference_post" | "other_task_draft";
  sourceId: string;
  sourceTitle: string;
  text: string;
}

export interface BuiltinCheckInput {
  title: string;
  body: string;
  hashtags: string[];
  mustKeepItems: string[];
  riskRules: RiskWordRuleItem[];
  corpus: DupCorpusDocument[];
  charLimit: number;
  lexiconScope: string;
  sampleScope: {
    referenceCount: number;
    otherTaskCount: number;
  };
}

export interface BuiltinCheckEvaluation {
  status: CheckRunStatus;
  charCount: number;
  placeholderHits: PlaceholderHit[];
  riskHits: RiskHit[];
  dupNumerator: number;
  dupDenominator: number;
  dupRatio: number;
  dupMatches: DupMatch[];
  sanitizedResult: CheckRunSummaryMeta;
}

const PLACEHOLDER_RE = /【待填[^】]*】|\[待填[^\]]*\]/g;
const SENTENCE_BOUNDARY_RE = /[。！？!?\n；;]/;

/**
 * Visible character count per PRD §5.2: includes punctuation, ignores whitespace.
 */
export function countVisibleChars(text: string): number {
  return Array.from(text.replace(/\s+/g, "")).length;
}

/**
 * Normalization for 5% union deduplication per PRD §5.2 & Tech Spec §2.6:
 * strip whitespace and Chinese/English punctuation/symbols.
 */
export function normalizeForDedup(text: string): string {
  return text.replace(/[\s\p{P}\p{S}]+/gu, "").toLowerCase();
}

export function extractCompleteSentence(text: string, startIndex: number, matchLen: number): string {
  let start = startIndex;
  while (start > 0 && !SENTENCE_BOUNDARY_RE.test(text[start - 1] ?? "")) {
    start -= 1;
  }

  let end = startIndex + matchLen;
  while (end < text.length && !SENTENCE_BOUNDARY_RE.test(text[end] ?? "")) {
    end += 1;
  }
  if (end < text.length && text[end] !== "\n") {
    end += 1;
  }

  return text.slice(start, end).trim();
}

function scanPlaceholdersInField(
  field: "title" | "body" | "hashtag",
  text: string,
): PlaceholderHit[] {
  const hits: PlaceholderHit[] = [];
  PLACEHOLDER_RE.lastIndex = 0;
  let match = PLACEHOLDER_RE.exec(text);
  while (match !== null) {
    hits.push({
      field,
      matchText: match[0],
      sentence: extractCompleteSentence(text, match.index, match[0].length),
      index: match.index,
    });
    match = PLACEHOLDER_RE.exec(text);
  }
  return hits;
}

function scanRiskWordsInField(
  field: "title" | "body" | "hashtag",
  text: string,
  rules: RiskWordRuleItem[],
): RiskHit[] {
  if (!text || rules.length === 0) return [];
  const lowerText = text.toLowerCase();
  const hits: RiskHit[] = [];

  for (const rule of rules) {
    const needle = rule.word.toLowerCase();
    if (!needle) continue;
    let searchFrom = 0;
    while (searchFrom < lowerText.length) {
      const idx = lowerText.indexOf(needle, searchFrom);
      if (idx === -1) break;
      hits.push({
        field,
        word: rule.word,
        severity: rule.severity,
        reason: rule.reason,
        suggestion: rule.suggestion,
        sentence: extractCompleteSentence(text, idx, needle.length),
        index: idx,
      });
      searchFrom = idx + needle.length;
    }
  }
  return hits;
}

export function computeUnionDeduplication(
  body: string,
  corpus: DupCorpusDocument[],
): {
  dupNumerator: number;
  dupDenominator: number;
  dupRatio: number;
  dupMatches: DupMatch[];
} {
  const targetNorm = normalizeForDedup(body);
  const dupDenominator = targetNorm.length;

  if (dupDenominator < DUP_MIN_MATCH_LEN || corpus.length === 0) {
    return {
      dupNumerator: 0,
      dupDenominator,
      dupRatio: 0,
      dupMatches: [],
    };
  }

  const dupMatches: DupMatch[] = [];
  const intervals: Array<[number, number]> = [];

  for (const doc of corpus) {
    const srcNorm = normalizeForDedup(doc.text);
    if (srcNorm.length < DUP_MIN_MATCH_LEN) continue;

    // Build 12-char gram index on source document
    const gramIndex = new Map<string, number[]>();
    for (let j = 0; j <= srcNorm.length - DUP_MIN_MATCH_LEN; j += 1) {
      const gram = srcNorm.slice(j, j + DUP_MIN_MATCH_LEN);
      const list = gramIndex.get(gram);
      if (list) {
        list.push(j);
      } else {
        gramIndex.set(gram, [j]);
      }
    }

    let lastEndForDoc = -1;
    for (let i = 0; i <= dupDenominator - DUP_MIN_MATCH_LEN; i += 1) {
      const gram = targetNorm.slice(i, i + DUP_MIN_MATCH_LEN);
      const positions = gramIndex.get(gram);
      if (!positions) continue;

      let bestLen = DUP_MIN_MATCH_LEN;
      for (const j of positions) {
        let len = DUP_MIN_MATCH_LEN;
        while (
          i + len < dupDenominator &&
          j + len < srcNorm.length &&
          targetNorm[i + len] === srcNorm[j + len]
        ) {
          len += 1;
        }
        if (len > bestLen) {
          bestLen = len;
        }
      }

      const end = i + bestLen;
      if (end > lastEndForDoc) {
        lastEndForDoc = end;
        intervals.push([i, end]);
        dupMatches.push({
          sourceType: doc.sourceType,
          sourceId: doc.sourceId,
          sourceTitle: doc.sourceTitle,
          start: i,
          end,
          length: bestLen,
          matchedText: targetNorm.slice(i, end),
        });
      }
    }
  }

  if (intervals.length === 0) {
    return {
      dupNumerator: 0,
      dupDenominator,
      dupRatio: 0,
      dupMatches: [],
    };
  }

  // Merge overlapping/adjacent intervals on the target body's normalized coordinate axis
  intervals.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let unionLen = 0;
  let curStart = intervals[0]![0];
  let curEnd = intervals[0]![1];

  for (let idx = 1; idx < intervals.length; idx += 1) {
    const [nextStart, nextEnd] = intervals[idx]!;
    if (nextStart <= curEnd) {
      if (nextEnd > curEnd) curEnd = nextEnd;
    } else {
      unionLen += curEnd - curStart;
      curStart = nextStart;
      curEnd = nextEnd;
    }
  }
  unionLen += curEnd - curStart;

  const dupRatio = Number((unionLen / dupDenominator).toFixed(6));

  return {
    dupNumerator: unionLen,
    dupDenominator,
    dupRatio,
    dupMatches,
  };
}

export function evaluateBuiltinCopyCheck(input: BuiltinCheckInput): BuiltinCheckEvaluation {
  const charCount = countVisibleChars(input.body);
  const titleCharCount = countVisibleChars(input.title);
  const isBodyEmpty = charCount === 0;
  const charOverflow = Math.max(0, charCount - input.charLimit);

  const placeholderHits: PlaceholderHit[] = [
    ...scanPlaceholdersInField("title", input.title),
    ...scanPlaceholdersInField("body", input.body),
    ...input.hashtags.flatMap((tag) => scanPlaceholdersInField("hashtag", tag)),
  ];

  const riskHits: RiskHit[] = [
    ...scanRiskWordsInField("title", input.title, input.riskRules),
    ...scanRiskWordsInField("body", input.body, input.riskRules),
    ...input.hashtags.flatMap((tag) => scanRiskWordsInField("hashtag", tag, input.riskRules)),
  ];

  const combinedNormalized = `${input.title}\n${input.body}\n${input.hashtags.join(" ")}`
    .replace(/\s+/g, "")
    .toLowerCase();
  const mustKeepChecks: MustKeepCheckItem[] = input.mustKeepItems.map((item) => {
    const needle = item.replace(/\s+/g, "").toLowerCase();
    return {
      item,
      found: needle.length === 0 ? true : combinedNormalized.includes(needle),
    };
  });

  const { dupNumerator, dupDenominator, dupRatio, dupMatches } = computeUnionDeduplication(
    input.body,
    input.corpus,
  );
  const dupExceeded = dupRatio >= DUP_WARN_THRESHOLD;

  const hasMustFixRisk = riskHits.some((hit) => hit.severity === "must_fix");
  const hasContextWarnRisk = riskHits.some((hit) => hit.severity === "context_warn");
  const hasMissingMustKeep = mustKeepChecks.some((entry) => !entry.found);

  let status: CheckRunStatus = "passed";
  if (isBodyEmpty || placeholderHits.length > 0 || hasMustFixRisk) {
    status = "blocked";
  } else if (charOverflow > 0 || hasContextWarnRisk || dupExceeded || hasMissingMustKeep) {
    status = "warn";
  }

  return {
    status,
    charCount,
    placeholderHits,
    riskHits,
    dupNumerator,
    dupDenominator,
    dupRatio,
    dupMatches,
    sanitizedResult: {
      charLimit: input.charLimit,
      charOverflow,
      titleCharCount,
      hashtagsCount: input.hashtags.length,
      isBodyEmpty,
      mustKeepChecks,
      dupThreshold: DUP_WARN_THRESHOLD,
      dupExceeded,
      sampleScope: input.sampleScope,
      lexiconScope: input.lexiconScope,
    },
  };
}
