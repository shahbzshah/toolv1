/**
 * Doc health + recovery planning — pure helpers (no DB, no network) shared by
 * the Finish-pack runner (lib/doc-pack.ts), doc generation (lib/docgen.ts) and
 * their tests.
 *
 * The 2026-12-24 failure: a reasoning model returned 0 content chars with
 * finish_reason=length, and a 22-word truncated spec was saved and counted
 * "ready". These helpers decide what counts as a real document and how the
 * recovery ladder escalates before a doc is marked failed.
 */

/** Kinds that regularly overrun one reply — attempt 3 splits them in sections. */
export const LONG_SPLIT_KINDS = new Set([
  "DATABASE_SCHEMA",
  "API_SPEC",
  "TASKS",
  "SYNC_SPEC",
  // Audited by observed output length (2026-12-24): BUILD_GUIDE produced
  // 6,940 words and hit finish_reason=length; its instructions are 5.3k
  // chars vs <= 2.6k for every other kind.
  "BUILD_GUIDE",
]);

/**
 * Kinds split into two halves from the FIRST attempt (2026-12-24: SYNC_SPEC
 * was the last doc still dying at finish_reason=length on every whole-doc
 * plan — a reasoning model burns the full budget thinking about the whole
 * spec). The shortened prompt + 2-half split at every plan is the default.
 */
export const ALWAYS_SPLIT_KINDS = new Set(["SYNC_SPEC"]);

/** Minimum words for a saved document to count as real. */
export const MIN_DOC_WORDS = 100;

/**
 * A document at or above this size is a full document, not a stub — a
 * 6,940-word doc cut by the model's length limit must be salvaged (keep the
 * complete sections, drop the unfinished tail), never discarded and retried
 * with the same request (2026-12-24 BUILD_GUIDE).
 */
export const LARGE_DOC_WORDS = 1500;

export function wordCount(text: string): number {
  const t = String(text ?? "").trim();
  if (!t) return 0;
  return t.split(/\s+/).filter(Boolean).length;
}

/**
 * True when the text cannot count as a finished document: under 100 words,
 * unbalanced code fences (cut mid-block), or a final line that stops mid-word
 * with no terminator after a long run of text.
 *
 * Used to judge FRESH AI output before it is saved. Directory trees, tables,
 * bullets and paths end in a letter without a terminator yet are complete —
 * the FOLDER_STRUCTURE `└── src/app/...` tail used to be read as a cut
 * sentence, which made a ready doc look like a stub forever.
 */
export function isStubDoc(content: string | null | undefined): boolean {
  const t = String(content ?? "").trim();
  if (wordCount(t) < MIN_DOC_WORDS) return true;
  const fences = (t.match(/```/g) ?? []).length;
  if (fences % 2 === 1) return true;
  const lines = t.split(/\r?\n/).filter((l) => l.trim());
  const last = lines[lines.length - 1] ?? "";
  // Markdown structural closers are fine endings.
  if (/[.!?:;)\]}"'`*_|>#]$/.test(last)) return false;
  // Tree / table / bullet / path lines are complete endings even when they
  // end in a letter (files, folders, endpoints).
  if (
    /^\s*(?:[|│├└─]|[-*+]\s|\d+[.)]\s)/.test(last) ||
    /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_./-]*\s*$/.test(last) ||
    /\.[A-Za-z0-9]{1,6}$/.test(last) ||
    /\/$/.test(last)
  ) {
    return false;
  }
  // A long final line with no sentence terminator stops mid-sentence/mid-word.
  if (last.length > 160 && /[A-Za-z0-9]$/.test(last)) return true;
  return false;
}

/**
 * A saved document is only ever treated as "not written yet" when it is below
 * the minimum real-document length. Anything at or above that is a finished
 * document — the Finish pack must never regenerate (and risk timing out on) a
 * doc it already has (2026-12-24: FOLDER_STRUCTURE).
 */
export function isUnfinishedStub(content: string | null | undefined): boolean {
  return wordCount(content ?? "") < MIN_DOC_WORDS;
}

export type ReasoningAnalysis = {
  /** The usable markdown document, or null when the text is not one. */
  doc: string | null;
  /** Why it was accepted or rejected — logged so failures are diagnosable. */
  reason: string;
};

/** Close an unclosed code fence / drop a half-written last line. */
function trimIncompleteTail(text: string): string {
  let t = String(text ?? "").replace(/\s+$/, "");
  const fences = (t.match(/```/g) ?? []).length;
  if (fences % 2 === 1) t += "\n```";
  const lines = t.split("\n");
  const last = lines[lines.length - 1] ?? "";
  const structured = /^\s*(?:[|│├└─]|[-*+]\s|\d+[.)]\s)/.test(last) || /\/$/.test(last);
  if (
    last.length > 160 &&
    /[A-Za-z0-9]$/.test(last) &&
    !/[.!?:;)\]}"'`*_|>#]$/.test(last) &&
    !structured
  ) {
    lines.pop();
    t = lines.join("\n").replace(/\s+$/, "");
  }
  return t;
}

/** Index where the last markdown heading line starts, or -1. */
function lastHeadingStart(text: string): number {
  const re = /^(#{1,3})\s+\S[^\n]*$/gm;
  let last = -1;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) last = m.index;
  return last;
}

export const TRUNCATION_NOTE =
  "\n\n> Note: the model reached its output limit; this document keeps every complete section up to the cut and drops the unfinished tail.";

export type SalvageResult = { content: string | null; note: string };

/**
 * Rescue a huge near-complete document that hit the model's output limit:
 * 6,940 words with complete sections and a cut tail is NOT a stub to discard.
 * Drop the unfinished final section(s) down to the last complete heading
 * boundary (or trim a cut final line) while staying above LARGE_DOC_WORDS, and
 * return the document with an honest truncation note. Returns null when the
 * text is too small or cannot be made valid without losing too much.
 */
export function salvageTruncatedDocument(content: string): SalvageResult {
  const raw = String(content ?? "").replace(/\s+$/, "");
  const totalWords = wordCount(raw);
  if (totalWords < LARGE_DOC_WORDS) return { content: null, note: "" };
  if (!/(?:^|\n)#{1,3}\s+\S/.test(raw)) return { content: null, note: "" };
  let t = raw;
  for (let i = 0; i < 4; i++) {
    if (!isStubDoc(t)) {
      return {
        content: `${t}${TRUNCATION_NOTE}`,
        note:
          i === 0
            ? `kept ${wordCount(t)} of ${totalWords} words (already complete)`
            : `trimmed to last complete section — kept ${wordCount(t)} of ${totalWords} words`,
      };
    }
    const heading = lastHeadingStart(t);
    if (heading <= 0) break;
    const prefix = t.slice(0, heading).replace(/\s+$/, "");
    if (wordCount(prefix) < LARGE_DOC_WORDS) break;
    t = prefix;
  }
  const trimmed = trimIncompleteTail(t);
  if (!isStubDoc(trimmed) && wordCount(trimmed) >= LARGE_DOC_WORDS) {
    return {
      content: `${trimmed}${TRUNCATION_NOTE}`,
      note: `trimmed incomplete tail — kept ${wordCount(trimmed)} of ${totalWords} words`,
    };
  }
  return { content: null, note: "" };
}

const PLANNING_HEADING =
  /^(?:let me|i need|i will|i'll|okay|ok,|sure|thinking|plan\b|step \d|first\b|draft|reasoning|analysis|the user|we need|to write|now\b)/i;

/**
 * Inspect the provider's hidden reasoning text: it counts as the document ONLY
 * when it really contains a markdown document (heading, real length, not a
 * planning preamble). A reasoning model that hit its budget can be cut too —
 * a half-finished final line / open code fence is trimmed, never saved raw.
 */
export function analyzeReasoning(
  reasoning: string | null | undefined,
  minWords = MIN_DOC_WORDS
): ReasoningAnalysis {
  const raw = String(reasoning ?? "").replace(/\r\n/g, "\n");
  if (!raw.trim()) return { doc: null, reason: "empty" };
  if (raw.trim().length < 300) {
    return { doc: null, reason: `too-short (${raw.trim().length} chars)` };
  }
  const heading = raw.match(/(?:^|\n)\s{0,3}#{1,3}\s+\S[^\n]*/);
  if (!heading || heading.index == null) {
    return { doc: null, reason: "no-markdown-heading" };
  }
  const headingText = heading[0].replace(/^[\s#]+/, "").trim();
  if (PLANNING_HEADING.test(headingText)) {
    return {
      doc: null,
      reason: `planning-heading ("${headingText.slice(0, 60)}")`,
    };
  }
  const start = heading.index + (raw[heading.index] === "\n" ? 1 : 0);
  let candidate = raw.slice(start).trim();
  const words = wordCount(candidate);
  if (words < minWords) {
    return { doc: null, reason: `too-few-words (${words})` };
  }
  const trimmed = trimIncompleteTail(candidate);
  let note = "";
  if (trimmed !== candidate) {
    candidate = trimmed;
    note = "; trimmed an incomplete tail";
  }
  if (wordCount(candidate) < minWords) {
    return { doc: null, reason: `too-few-words-after-trim (${wordCount(candidate)})` };
  }
  if (isStubDoc(candidate)) {
    return { doc: null, reason: `stub (${wordCount(candidate)} words, cut)` };
  }
  return { doc: candidate, reason: `accepted${note}` };
}

/**
 * Accept the provider's hidden reasoning text as the document ONLY when it
 * really contains a markdown document. Never saves thinking text as a doc.
 */
export function acceptReasoningAsDoc(
  reasoning: string | null | undefined,
  minWords = MIN_DOC_WORDS
): string | null {
  return analyzeReasoning(reasoning, minWords).doc;
}

/**
 * Cut text at a sentence boundary (never mid-sentence / mid-word). Used for
 * stored pitches and quoted excerpts.
 */
export function sentenceSafeCut(text: string, max: number): string {
  const t = String(text ?? "").replace(/\s+/g, " ").trim();
  if (t.length <= max) return t;
  if (max <= 0) return "";
  const window = t.slice(0, max);
  // Last full sentence inside the window.
  const inside = Math.max(
    window.lastIndexOf(". "),
    window.lastIndexOf("! "),
    window.lastIndexOf("? ")
  );
  if (inside > max * 0.4) return window.slice(0, inside + 1).trim();
  if (/[.!?]$/.test(window.trim())) return window.trim();
  // No sentence ended inside the window — try the first sentence that starts
  // inside it (bounded to 1.5× max so we don't return a giant block).
  const rest = t.slice(max, Math.min(t.length, Math.round(max * 1.5)));
  const next = rest.search(/[.!?](\s|$)/);
  if (next !== -1) return t.slice(0, max + next + 1).trim();

  // Fall back to a word boundary — never split a word.
  const sp = window.lastIndexOf(" ");
  const cut = sp > max * 0.4 ? window.slice(0, sp) : window;
  return `${cut.replace(/[\s,;:.!?–—-]+$/u, "")}…`;
}

export type DocAttemptPlan = {
  index: number;
  maxTokens: number;
  timeoutMs: number;
  compact: boolean;
  split: boolean;
  /** Append a "final markdown only, no reasoning" system reminder. */
  nudge: boolean;
  /** Retry strategy change: ask for the shortest complete document instead. */
  shorten?: boolean;
  useFallbackModel: boolean;
};

/** The strategy an attempt uses — shown in telemetry so retries are provably different. */
export function planStrategy(plan: DocAttemptPlan): string {
  const mode = plan.split ? "split" : "whole";
  return `${plan.compact ? "compact" : "full"}-${mode}${
    plan.shorten ? "-short" : ""
  }${plan.useFallbackModel ? "-fallback" : ""}`;
}

/**
 * Largest reply budget the ladder asks a reasoning model for. The 2026-12-24
 * Duka runs spent 8,192 tokens on hidden thinking for API_SPEC and returned
 * nothing — long doc kinds need a much larger ceiling (the call clamps back to
 * 8,192 automatically when a provider rejects the value).
 */
export const MAX_REPLY_TOKENS = 16384;

/**
 * Wall-clock budget for one audit-repair document (route maxDuration is
 * 300s; 285s leaves room to persist the result). The repair plans below are
 * sized to fit this budget so the ladder can finish its rungs instead of
 * being cut off by the client/server timeout mid-attempt (2026-12-24:
 * ARCHITECTURE + BUILD_GUIDE died "operation aborted due to timeout").
 */
export const REPAIR_DEADLINE_MS = 285_000;

/**
 * Timeout for one ladder call. Split parts share whatever budget is left
 * evenly across the parts still to generate, so an early part can never
 * starve the later parts or the next rung.
 */
export function ladderCallTimeout(opts: {
  planTimeoutMs: number;
  deadlineAt: number;
  now: number;
  part: number | null;
  totalParts: number;
}): number {
  const remaining = Math.max(0, opts.deadlineAt - opts.now);
  const partsLeft =
    opts.part != null && opts.totalParts > 1 ? opts.totalParts - opts.part : 1;
  const share = Math.floor(remaining / Math.max(1, partsLeft));
  return Math.max(10_000, Math.min(opts.planTimeoutMs, share));
}

/** One-line attempt telemetry: strategy, finish_reason, usage, lengths. */
export function attemptSummary(attempts: LadderAttempt[]): string {
  return attempts
    .map(
      (a) =>
        `#${a.plan} ${a.strategy ?? "n/a"} ${a.outcome} finish=${
          a.finishReason ?? "none"
        } usage=${a.promptTokens ?? "n/a"}/${
          a.completionTokens ?? "n/a"
        } content=${a.contentLen} reasoning=${a.reasoningLen}${
          a.note ? ` note="${a.note}"` : ""
        }`
    )
    .join("; ");
}

/**
 * Recovery ladder for one document (at least 3 attempts):
 *   SYNC_SPEC (always split — see ALWAYS_SPLIT_KINDS):
 *     1. compact summary prompt + 2-half split + 8,192 tokens
 *     2. compact + 2-half split + 16,384 tokens
 *     3. compact + 2-half split + 12,288 tokens + fallback model
 *   Long kinds (DATABASE_SCHEMA / API_SPEC / TASKS):
 *     1. normal request (8,192 tokens)
 *     2. COMPACT prompt early + 16,384-token ceiling + final-only nudge
 *     3. compact prompt split into 3 sections, stitched markdown
 *     4. optional fallback model (split, 16,384)
 *   Everything else:
 *     1. normal request (3,500 tokens)
 *     2. 8,192 tokens + final-only nudge
 *     3. compact prompt (6,144)
 *     4. optional fallback model
 * `repair` (the audit Fix path) starts at the strongest rungs directly: the
 * compact prompt from attempt 1, the 16,384-token ceiling, and split
 * generation for long kinds — the same ladder Finish pack converges on,
 * without wasting attempts on the small whole-document requests.
 * `minIndex` drops the early plans when the previous run already proved the
 * model is length-capped, so a resumed Finish pack goes straight to the big
 * budget / split instead of repeating the small request.
 */
export function attemptPlan(
  kind: string,
  opts: { hasFallbackModel: boolean; minIndex?: number; repair?: boolean }
): DocAttemptPlan[] {
  const long = LONG_SPLIT_KINDS.has(kind);
  const alwaysSplit = ALWAYS_SPLIT_KINDS.has(kind);
  if (opts.repair) {
    // Each plan's timeout fits inside REPAIR_DEADLINE_MS with room for the
    // next rung: normal kinds get a 180s compact+16k first attempt and a 105s
    // second (total 285s); split kinds split from attempt 1 (3×90s = 270s for
    // long kinds, 2×130s = 260s for SYNC_SPEC). The per-part share is
    // computed from the remaining budget in ladderCallTimeout().
    const repairPlans: DocAttemptPlan[] = alwaysSplit
      ? [
          {
            index: 1,
            maxTokens: MAX_REPLY_TOKENS,
            timeoutMs: 130_000,
            compact: true,
            split: true,
            nudge: true,
            useFallbackModel: false,
          },
          {
            index: 2,
            maxTokens: MAX_REPLY_TOKENS,
            timeoutMs: 130_000,
            compact: true,
            split: true,
            nudge: true,
            shorten: true,
            useFallbackModel: false,
          },
        ]
      : long
      ? [
          {
            index: 1,
            maxTokens: MAX_REPLY_TOKENS,
            timeoutMs: 90_000,
            compact: true,
            split: true,
            nudge: true,
            useFallbackModel: false,
          },
          {
            index: 2,
            maxTokens: MAX_REPLY_TOKENS,
            timeoutMs: 90_000,
            compact: true,
            split: true,
            nudge: true,
            shorten: true,
            useFallbackModel: false,
          },
        ]
      : [
          {
            index: 1,
            maxTokens: MAX_REPLY_TOKENS,
            timeoutMs: 180_000,
            compact: true,
            split: false,
            nudge: true,
            useFallbackModel: false,
          },
          {
            index: 2,
            maxTokens: MAX_REPLY_TOKENS,
            timeoutMs: 105_000,
            compact: true,
            split: false,
            nudge: true,
            shorten: true,
            useFallbackModel: false,
          },
        ];
    if (opts.hasFallbackModel) {
      repairPlans.push(
        long || alwaysSplit
          ? {
              index: repairPlans.length + 1,
              maxTokens: MAX_REPLY_TOKENS,
              timeoutMs: 90_000,
              compact: true,
              split: true,
              nudge: true,
              shorten: true,
              useFallbackModel: true,
            }
          : {
              index: repairPlans.length + 1,
              maxTokens: MAX_REPLY_TOKENS,
              timeoutMs: 105_000,
              compact: true,
              split: false,
              nudge: true,
              shorten: true,
              useFallbackModel: true,
            }
      );
    }
    const skip = Math.max(
      0,
      Math.min(opts.minIndex ?? 0, repairPlans.length - 1)
    );
    return repairPlans.slice(skip);
  }
  const plans: DocAttemptPlan[] = alwaysSplit
    ? [
        // SYNC_SPEC: compact context summary + 2-half split on EVERY plan.
        {
          index: 1,
          maxTokens: 8192,
          timeoutMs: 70_000,
          compact: true,
          split: true,
          nudge: true,
          useFallbackModel: false,
        },
        {
          index: 2,
          maxTokens: MAX_REPLY_TOKENS,
          timeoutMs: 90_000,
          compact: true,
          split: true,
          nudge: true,
          useFallbackModel: false,
        },
        {
          index: 3,
          maxTokens: 12288,
          timeoutMs: 110_000,
          compact: true,
          split: true,
          nudge: true,
          useFallbackModel: false,
        },
      ]
    : long
    ? [
        {
          index: 1,
          maxTokens: 8192,
          timeoutMs: 60_000,
          compact: false,
          split: false,
          nudge: false,
          useFallbackModel: false,
        },
        {
          index: 2,
          maxTokens: MAX_REPLY_TOKENS,
          timeoutMs: 80_000,
          compact: true,
          split: false,
          nudge: true,
          useFallbackModel: false,
        },
        {
          index: 3,
          maxTokens: 12288,
          timeoutMs: 110_000,
          compact: true,
          split: true,
          nudge: true,
          useFallbackModel: false,
        },
      ]
    : [
        {
          index: 1,
          maxTokens: 3500,
          timeoutMs: 60_000,
          compact: false,
          split: false,
          nudge: false,
          useFallbackModel: false,
        },
        {
          index: 2,
          maxTokens: 8192,
          timeoutMs: 80_000,
          compact: false,
          split: false,
          nudge: true,
          useFallbackModel: false,
        },
        {
          index: 3,
          maxTokens: 6144,
          timeoutMs: 90_000,
          compact: true,
          split: false,
          nudge: true,
          useFallbackModel: false,
        },
      ];
  if (opts.hasFallbackModel) {
    plans.push(
      long
        ? {
            index: 4,
            maxTokens: MAX_REPLY_TOKENS,
            timeoutMs: 120_000,
            compact: true,
            split: true,
            nudge: true,
            useFallbackModel: true,
          }
        : {
            index: 4,
            maxTokens: 8192,
            timeoutMs: 90_000,
            compact: true,
            split: false,
            nudge: true,
            useFallbackModel: true,
          }
    );
  }
  const skip = Math.max(0, Math.min(opts.minIndex ?? 0, plans.length - 1));
  return plans.slice(skip);
}

/** System reminder that stops the model from spending the reply on thinking. */
export const FINAL_ONLY_NUDGE =
  "Respond with the FINAL markdown document only. Do not include reasoning, analysis, planning, or commentary — start with a level-1 heading and write the document to the end.";

/**
 * Second-attempt strategy change: when the first attempt hit the output
 * limit, the retry must change strategy (shorter + complete sections), never
 * repeat the same oversized request (2026-12-24: two identical 7k-word
 * BUILD_GUIDE attempts both truncated).
 */
export const SHORTER_RETRY_NUDGE =
  "SHORTER RETRY: the previous attempt hit the model's output limit before it finished. Write the SHORTEST complete version: every required section present and complete, 1–3 concise sentences or a short bullet list per point, no repetition, no exhaustive examples, and never stop mid-section. Complete sections are more important than depth.";

/** A split section may be one small section — lower bar than a whole doc. */
export const MIN_PART_WORDS = 40;

/** Three-section split instructions for overlong doc kinds (stitched after). */
const SPLIT_PARTS: Record<string, string[]> = {
  DATABASE_SCHEMA: [
    "the entity-relationship overview plus the table definitions for auth/accounts and the first domain tables (name, purpose, fields with types and constraints, relationships)",
    "the remaining domain tables only (name, purpose, every field with type and constraint, relationships, indexes)",
    "indexing + query performance notes, row-level security rules, migration strategy, and example CREATE TABLE SQL statements",
  ],
  API_SPEC: [
    "API conventions, authentication, and the auth/user endpoints (method, path, purpose, request/response JSON examples, status codes)",
    "the core resource endpoints: CRUD, listing/filtering/pagination, and the action endpoints (method, path, purpose, request/response JSON examples)",
    "the remaining endpoints (reports/sync/webhooks/background jobs), the standard error response format, status-code conventions, and rate limits",
  ],
  TASKS: [
    "Phase 0 (project setup/scaffold), Phase 1 (data layer + schema), and Phase 2 (auth + onboarding)",
    "the core feature phases, one section per feature, each task with checkbox, deliverable, files, and acceptance criteria",
    "the remaining feature phases plus polish, testing, QA checklist, release, and definition of done",
  ],
  SYNC_SPEC: [
    "local database choice + local schema, the outbox/pending-sync queue protocol (enqueue, retry with backoff, ordering, deduplication), and conflict resolution rules with worked examples",
    "tombstone handling for deletes, at-rest encryption, cache scope + eviction, background sync limits, offline UX states, and the airplane-mode test plan",
  ],
  BUILD_GUIDE: [
    "sections 1–6: The Complete Workflow, Define What to Build, Research Before Coding, Choose Your AI Coding Tool, Environment Setup, and Project Scaffolding — concise and concrete to this project, ~900–1,200 words",
    "sections 7–11: Documentation Set (tailored outlines for this app), Minimum Viable Docs, Giving AI Context, Build Loop, and Vertical Slices & Small Tasks — ~900–1,200 words",
    "sections 12–16 plus any remaining launch sections: Structured Prompting Template, Testing, Review & Debug With AI, Git Discipline, Deploy Pipeline, monitoring/iteration — ~900–1,200 words",
  ],
};

/** Split sections for a long doc kind, or null when the kind is not split. */
export function splitPartsFor(kind: string): string[] | null {
  return SPLIT_PARTS[kind] ?? null;
}

/** Prompt addendum for part N of a split generation. */
export function splitInstruction(kind: string, part: number): string {
  const parts = splitPartsFor(kind);
  if (!parts) return "";
  const total = parts.length;
  const focus = parts[part] ?? "";
  return `\n\nIMPORTANT: This document is being generated in ${total} parts because of the model's output limit. Write PART ${
    part + 1
  } of ${total} ONLY — cover ${focus}. Start with a level-2 heading (## …); do not repeat the document title. Keep it tight: no preamble, no commentary.`;
}

/**
 * Join split sections into one markdown document: one H1 title, no repeated
 * identical heading back-to-back, blank line between sections.
 */
export function stitchMarkdown(
  parts: string[],
  title?: string | null
): string {
  const cleaned = parts
    .map((p) => String(p ?? "").trim())
    .filter(Boolean)
    .map((p, i) =>
      // Later sections must not repeat the H1 title the first part already has.
      i > 0 ? p.replace(/^#\s+[^\n]*\n+/, "") : p
    );
  let body = cleaned.join("\n\n");
  // A split part sometimes repeats the heading the previous part ended on.
  body = body.replace(/(^|\n)(#{1,3} [^\n]+)\n+\2(?=\n|$)/g, "$1$2");
  const hasH1 = /^#\s+\S/.test(body.trimStart());
  if (!hasH1 && title && title.trim()) {
    body = `# ${title.trim()}\n\n${body}`;
  }
  return body;
}

/**
 * True when the provider rejected the request because `max_tokens` is above
 * what the model allows. The ladder then retries the same plan clamped to
 * 8,192 instead of failing the document.
 */
export function isMaxTokensRejection(
  message: string | null | undefined
): boolean {
  const m = String(message ?? "");
  return /max_tokens|max tokens|maximum allowed tokens|max_completion_tokens|too many tokens/i.test(
    m
  );
}

export type LadderResponse = {
  content: string;
  reasoning: string | null;
  finishReason: string | null;
  model: string;
  promptTokens?: number | null;
  completionTokens?: number | null;
};

export type LadderCallRequest = {
  plan: DocAttemptPlan;
  /** Section index for a split plan, null for a whole-document request. */
  part: number | null;
  totalParts: number;
  maxTokens: number;
};

export type LadderAttempt = {
  plan: number;
  /** Strategy label (compact-whole, compact-split, …-short) for telemetry. */
  strategy: string;
  model: string;
  maxTokens: number;
  finishReason: string | null;
  promptTokens?: number | null;
  completionTokens?: number | null;
  contentLen: number;
  reasoningLen: number;
  outcome: "accepted" | "part" | "reasoning" | "empty" | "stub" | "error";
  /** Why reasoning was rejected, which section it was, or the error text. */
  note?: string;
};

export type LadderResult = {
  content: string | null;
  attempts: LadderAttempt[];
  lastFinish: string | null;
  lastWords: number;
  firstError: Error | null;
};

/**
 * Runs the recovery ladder: escalates through the plans, accepts hidden
 * reasoning only when it is a real markdown document (and records why when it
 * is not), rejects stubs, retries for the next plan, and stitches split
 * sections into one document. Pure orchestration — the caller supplies the
 * model call, so this logic is unit-testable without a DB or network.
 */
export async function runRecoveryLadder(
  kind: string,
  plans: DocAttemptPlan[],
  call: (req: LadderCallRequest) => Promise<LadderResponse>,
  opts: {
    title?: string | null;
    shouldStop?: () => boolean;
    isFatal?: (err: unknown) => boolean;
  } = {}
): Promise<LadderResult> {
  const attempts: LadderAttempt[] = [];
  let lastFinish: string | null = null;
  let lastWords = 0;
  let firstError: Error | null = null;
  let lastModel = "primary";
  const stop = () => (attempts.length > 0 ? opts.shouldStop?.() === true : false);

  const record = (
    plan: DocAttemptPlan,
    r: LadderResponse | null,
    outcome: LadderAttempt["outcome"],
    note?: string
  ) => {
    attempts.push({
      plan: plan.index,
      strategy: planStrategy(plan),
      model: r?.model ?? lastModel,
      maxTokens: plan.maxTokens,
      finishReason: r ? r.finishReason : lastFinish,
      ...(r?.promptTokens != null ? { promptTokens: r.promptTokens } : {}),
      ...(r?.completionTokens != null ? { completionTokens: r.completionTokens } : {}),
      contentLen: r?.content.length ?? 0,
      reasoningLen: r?.reasoning?.length ?? 0,
      outcome,
      ...(note ? { note } : {}),
    });
  };

  for (const plan of plans) {
    if (stop()) {
      record(plan, null, "error", "skipped — time budget exhausted");
      break;
    }
    const parts = plan.split ? splitPartsFor(kind) : null;
    let content = "";
    // The last provider response for this plan — carried onto the final
    // "accepted" attempt record so finish_reason + usage tokens are kept.
    let planResponse: LadderResponse | null = null;
    try {
      if (parts) {
        const chunks: string[] = [];
        let allPartsOk = true;
        for (let pi = 0; pi < parts.length; pi++) {
          if (pi > 0 && stop()) {
            record(plan, null, "error", "skipped — time budget exhausted");
            allPartsOk = false;
            break;
          }
          const r = await call({
            plan,
            part: pi,
            totalParts: parts.length,
            maxTokens: plan.maxTokens,
          });
          planResponse = r;
          lastFinish = r.finishReason;
          lastModel = r.model || lastModel;
          const reason = analyzeReasoning(r.reasoning);
          const fromReasoning = !r.content.trim() && !!reason.doc;
          const text = r.content.trim() ? r.content : reason.doc ?? "";
          if (!text.trim() || wordCount(text) < MIN_PART_WORDS) {
            allPartsOk = false;
            record(
              plan,
              r,
              fromReasoning ? "reasoning" : "empty",
              fromReasoning
                ? `part ${pi + 1} reasoning accepted but under ${MIN_PART_WORDS} words`
                : `part ${pi + 1} reasoning rejected: ${reason.reason}`
            );
            break;
          }
          chunks.push(text.trim());
          record(
            plan,
            r,
            "part",
            fromReasoning
              ? `part ${pi + 1}/${parts.length} from reasoning (${reason.reason})`
              : `part ${pi + 1}/${parts.length}`
          );
        }
        if (allPartsOk && chunks.length === parts.length) {
          content = stitchMarkdown(chunks, opts.title ?? null);
        }
      } else {
        const r = await call({
          plan,
          part: null,
          totalParts: 1,
          maxTokens: plan.maxTokens,
        });
        planResponse = r;
        lastFinish = r.finishReason;
        lastModel = r.model || lastModel;
        const reason = analyzeReasoning(r.reasoning);
        if (r.content.trim()) {
          content = r.content;
        } else if (reason.doc) {
          content = reason.doc;
          record(plan, r, "reasoning", `reasoning accepted (${reason.reason})`);
        } else {
          record(
            plan,
            r,
            "empty",
            r.reasoning ? `reasoning rejected: ${reason.reason}` : undefined
          );
        }
      }
    } catch (err) {
      if (opts.isFatal?.(err)) throw err;
      const msg = err instanceof Error ? err.message : "AI call failed.";
      if (!firstError) firstError = err instanceof Error ? err : new Error(msg);
      record(plan, null, "error", msg.slice(0, 200));
      continue;
    }
    if (content.trim()) {
      if (isStubDoc(content)) {
        lastWords = wordCount(content);
        const finish = planResponse?.finishReason ?? lastFinish;
        if (finish === "length") {
          const salvaged = salvageTruncatedDocument(content);
          if (salvaged.content) {
            record(
              plan,
              planResponse,
              "accepted",
              `salvaged truncated doc: ${salvaged.note}`
            );
            return {
              content: salvaged.content,
              attempts,
              lastFinish,
              lastWords: wordCount(salvaged.content),
              firstError,
            };
          }
        }
        record(plan, planResponse, "stub", `${lastWords} words`);
        continue;
      }
      const finish = planResponse?.finishReason ?? lastFinish;
      if (
        finish === "length" &&
        wordCount(content) >= LARGE_DOC_WORDS &&
        !content.includes("reached its output limit")
      ) {
        const noted = `${content.replace(/\s+$/, "")}${TRUNCATION_NOTE}`;
        record(plan, planResponse, "accepted", "large doc at output limit — truncation note added");
        return {
          content: noted,
          attempts,
          lastFinish,
          lastWords: wordCount(content),
          firstError,
        };
      }
      record(plan, planResponse, "accepted");
      return { content, attempts, lastFinish, lastWords, firstError };
    }
  }
  return { content: null, attempts, lastFinish, lastWords, firstError };
}

