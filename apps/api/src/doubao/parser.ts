import type { ParsedDoubaoBlock } from "@work-image/shared";

const PLACEHOLDER_RE = /\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g;
const TOKEN_LINE_RE =
  /^(?:[#*>\-\s]*)(?:\[|【)?\s*TASK_TOKEN\s*[:：]\s*([A-Za-z0-9_-]{4,64})\s*(?:\]|】)?(?:\*{0,2})\s*$/;
const SECTION_DIVIDER_RE = /^(?:={3,}|-{3,})$/;

export interface RenderTemplateResult {
  rendered: string;
  unresolvedVariables: string[];
}

export function renderTemplateBody(
  templateBody: string,
  variables: Record<string, string>,
): RenderTemplateResult {
  const unresolved = new Set<string>();
  const rendered = templateBody.replace(PLACEHOLDER_RE, (fullMatch, rawKey: string) => {
    if (Object.prototype.hasOwnProperty.call(variables, rawKey)) {
      return variables[rawKey] ?? "";
    }
    unresolved.add(rawKey);
    return fullMatch;
  });

  return {
    rendered,
    unresolvedVariables: Array.from(unresolved),
  };
}

function extractHashtags(text: string): string[] {
  const found: string[] = [];
  const seen = new Set<string>();
  const hashMatches = text.match(/#([^\s#，,、。；;]+)/g);
  if (hashMatches && hashMatches.length > 0) {
    for (const raw of hashMatches) {
      const cleaned = raw.slice(1).trim();
      if (cleaned && !seen.has(cleaned)) {
        seen.add(cleaned);
        found.push(cleaned);
      }
    }
    return found;
  }

  for (const part of text.split(/[\s,，、]+/)) {
    const cleaned = part.replace(/^#/, "").trim();
    if (cleaned && !seen.has(cleaned)) {
      seen.add(cleaned);
      found.push(cleaned);
    }
  }
  return found;
}

function parseSingleBlockContent(
  index: number,
  rawToken: string | null,
  rawContent: string,
): ParsedDoubaoBlock {
  const lines = rawContent.split(/\r?\n/);
  let title = "";
  const bodyLines: string[] = [];
  const hashtags: string[] = [];
  let mode: "none" | "body" | "tags" = "none";

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) {
      if (mode === "body" && bodyLines.length > 0) {
        bodyLines.push("");
      }
      continue;
    }

    const titleMatch = /^(?:标题|Title)\s*[:：]\s*(.*)$/i.exec(trimmed);
    if (titleMatch && !title) {
      title = (titleMatch[1] ?? "").trim();
      mode = "none";
      continue;
    }

    const bodyMatch = /^(?:正文|Body)\s*[:：]\s*(.*)$/i.exec(trimmed);
    if (bodyMatch) {
      mode = "body";
      const rest = (bodyMatch[1] ?? "").trim();
      if (rest) bodyLines.push(rest);
      continue;
    }

    const tagsMatch = /^(?:话题|标签|Hashtags?)\s*[:：]\s*(.*)$/i.exec(trimmed);
    if (tagsMatch) {
      mode = "tags";
      const rest = (tagsMatch[1] ?? "").trim();
      if (rest) {
        for (const t of extractHashtags(rest)) {
          if (!hashtags.includes(t)) hashtags.push(t);
        }
      }
      continue;
    }

    if (mode === "tags") {
      for (const t of extractHashtags(trimmed)) {
        if (!hashtags.includes(t)) hashtags.push(t);
      }
    } else if (mode === "body") {
      // Detect standalone hashtag-only trailing line inside body
      if (/^(?:#[^\s#，,]+[\s，,]*)+$/.test(trimmed)) {
        for (const t of extractHashtags(trimmed)) {
          if (!hashtags.includes(t)) hashtags.push(t);
        }
      } else {
        bodyLines.push(rawLine.trimEnd());
      }
    } else if (!title) {
      title = trimmed;
      mode = "body";
    } else {
      bodyLines.push(rawLine.trimEnd());
      mode = "body";
    }
  }

  const body = bodyLines.join("\n").trim();
  const excerptSource = rawContent.trim();
  const rawExcerpt =
    excerptSource.length > 160 ? `${excerptSource.slice(0, 160)}...` : excerptSource;

  return {
    index,
    rawToken,
    title: title.trim(),
    body,
    hashtags,
    rawExcerpt,
  };
}

/**
 * Parse batch Doubao output delimited by `[TASK_TOKEN: <token>]` markers or `===`/`---` dividers.
 * Blocks without a token are preserved with `rawToken: null` so operators can manually pair them.
 */
export function parseBatchDoubaoOutput(rawOutput: string): ParsedDoubaoBlock[] {
  const lines = rawOutput.split(/\r?\n/);
  const segments: Array<{ token: string | null; lines: string[] }> = [];
  let current: { token: string | null; lines: string[] } | null = null;

  const pushCurrentIfNonEmpty = () => {
    if (!current) return;
    const joined = current.lines.join("\n").trim();
    if (joined.length > 0 || current.token !== null) {
      segments.push(current);
    }
    current = null;
  };

  for (const line of lines) {
    const trimmed = line.trim();
    const tokenMatch = TOKEN_LINE_RE.exec(trimmed);
    if (tokenMatch) {
      pushCurrentIfNonEmpty();
      current = { token: tokenMatch[1] ?? null, lines: [] };
      continue;
    }

    if (SECTION_DIVIDER_RE.test(trimmed)) {
      pushCurrentIfNonEmpty();
      continue;
    }

    if (!current) {
      if (!trimmed) continue;
      current = { token: null, lines: [line] };
    } else {
      current.lines.push(line);
    }
  }
  pushCurrentIfNonEmpty();

  return segments.map((seg, idx) =>
    parseSingleBlockContent(idx, seg.token, seg.lines.join("\n")),
  );
}
