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

/** Kinds that regularly overrun one reply — attempt 3 splits them in two parts. */
export const LONG_SPLIT_KINDS = new Set([
  "DATABASE_SCHEMA",
  "API_SPEC",
  "TASKS",
  "SYNC_SPEC",
]);

/** Minimum words for a saved document to count as real. */
export const MIN_DOC_WORDS = 100;

export function wordCount(text: string): number {
  const t = String(text ?? "").trim();
  if (!t) return 0;
  return t.split(/\s+/).filter(Boolean).length;
}

/**
 * True when the text cannot be saved as a finished document: under 100 words,
 * unbalanced code fences (cut mid-block), or a final line that stops mid-word
 * with no terminator after a long run of text.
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
  // A long final line with no sentence terminator stops mid-sentence/mid-word.
  if (last.length > 160 && /[A-Za-z0-9]$/.test(last)) return true;
  return false;
}

/**
 * Accept the provider's hidden reasoning text as the document ONLY when it
 * really contains a markdown document (heading start, real length, no
 * "let me think" preamble). Never saves thinking text as a doc.
 */
export function acceptReasoningAsDoc(
  reasoning: string | null | undefined,
  minWords = MIN_DOC_WORDS
): string | null {
  const raw = String(reasoning ?? "").replace(/\r\n/g, "\n");
  if (raw.trim().length < 300) return null;
  // Find the first markdown heading — everything before it is planning noise.
  const heading = raw.match(/^#{1,3}\s+\S.*$/m);
  if (!heading || heading.index == null) return null;
  const candidate = raw.slice(heading.index).trim();
  if (wordCount(candidate) < minWords) return null;
  if (isStubDoc(candidate)) return null;
  return candidate;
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
  useFallbackModel: boolean;
};

/**
 * Recovery ladder for one document. Always at least 3 attempts:
 *   1. normal request (3500 tokens)
 *   2. bigger budget + "final markdown only" nudge (8192 tokens)
 *   3. compact prompt; long doc kinds are split into 2 parts
 *   4. + optional fallback model (when one is configured)
 */
export function attemptPlan(
  kind: string,
  opts: { hasFallbackModel: boolean }
): DocAttemptPlan[] {
  const splitKind = LONG_SPLIT_KINDS.has(kind);
  const plans: DocAttemptPlan[] = [
    {
      index: 1,
      maxTokens: 3500,
      timeoutMs: 90_000,
      compact: false,
      split: false,
      nudge: false,
      useFallbackModel: false,
    },
    {
      index: 2,
      maxTokens: 8192,
      timeoutMs: 120_000,
      compact: false,
      split: false,
      nudge: true,
      useFallbackModel: false,
    },
    {
      index: 3,
      maxTokens: splitKind ? 4096 : 6144,
      timeoutMs: 150_000,
      compact: true,
      split: splitKind,
      nudge: true,
      useFallbackModel: false,
    },
  ];
  if (opts.hasFallbackModel) {
    plans.push({
      index: 4,
      maxTokens: 8192,
      timeoutMs: 120_000,
      compact: true,
      split: false,
      nudge: true,
      useFallbackModel: true,
    });
  }
  return plans;
}

/** System reminder that stops the model from spending the reply on thinking. */
export const FINAL_ONLY_NUDGE =
  "Respond with the FINAL markdown document only. Do not include reasoning, analysis, planning, or commentary — start with a level-1 heading and write the document to the end.";

/** Two-part split instructions for overlong doc kinds. */
const SPLIT_PARTS: Record<string, [string, string]> = {
  DATABASE_SCHEMA: [
    "the entity-relationship overview and the table definitions for the first half of the tables (name, purpose, fields with types and constraints, relationships)",
    "the remaining tables, indexing recommendations, and example CREATE TABLE SQL statements",
  ],
  API_SPEC: [
    "the endpoint list for auth, users, and the first half of the resources (method, path, purpose, request/response JSON examples)",
    "the remaining endpoints, auth requirements, error responses, and the standard error format + status code conventions",
  ],
  TASKS: [
    "Phase 1 (setup/scaffold) and Phase 2 (auth) through the first half of the feature phases",
    "the remaining feature phases through polish/release, each with checkbox, deliverable, files, acceptance criteria and definition of done",
  ],
  SYNC_SPEC: [
    "local database choice + local schema, the outbox/pending-sync queue protocol (enqueue, retry with backoff, ordering, deduplication)",
    "conflict resolution rules, tombstones, at-rest encryption, cache scope/eviction, background sync limits, offline UX and the airplane-mode test plan",
  ],
};

/** Split instructions for a long doc kind, or null when the kind is not split. */
export function splitPartsFor(kind: string): [string, string] | null {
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
  } of ${total} ONLY — cover ${focus}. Start with a level-2 heading (## …); do not repeat the document title.`;
}

