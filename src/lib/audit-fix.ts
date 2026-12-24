/**
 * Audit "Fix now" planning — pure helpers shared by the Docs and Export pages
 * (2026-12-24: Fix regenerated 9 docs for 5 errors and one failing doc aborted
 * the whole pass).
 *
 * Rules:
 *  - Only **blocking** (error) audit issues name documents to regenerate.
 *    Info/gap notes ("endpoints in API_SPEC not mentioned in MASTER_PROMPT")
 *    never trigger an AI regeneration.
 *  - Each doc kind is regenerated at most once.
 *  - A doc failing must not abort the others: every attempted doc gets its own
 *    result row so the UI can name which doc failed and why.
 */

export type AuditIssueLike = {
  severity: string;
  docs: string[];
  violation?: { key: string; locked: string; values: string[] };
};

export type ForbiddenChoice = {
  value: string;
  key: string;
  locked: string;
};

/**
 * Non-locked values the audit flagged for a document — the explicit
 * "forbidden as a choice" list injected into a repair prompt
 * (e.g. Render vs locked EAS, On-device STT/TTS vs speech None).
 */
export function forbiddenChoicesForKind(
  issues: AuditIssueLike[],
  kind: string
): ForbiddenChoice[] {
  const seen = new Set<string>();
  const out: ForbiddenChoice[] = [];
  for (const issue of issues) {
    if (issue.severity !== "blocking") continue;
    if (!issue.docs?.includes(kind)) continue;
    const violation = issue.violation;
    if (!violation) continue;
    for (const value of violation.values ?? []) {
      const id = `${violation.key}|${value}`;
      if (!value || seen.has(id)) continue;
      seen.add(id);
      out.push({ value, key: violation.key, locked: violation.locked });
    }
  }
  return out;
}

/** Unique doc kinds named by blocking (error) audit issues only. */
export function fixKindsFor(issues: AuditIssueLike[]): string[] {
  const seen = new Set<string>();
  const kinds: string[] = [];
  for (const issue of issues) {
    if (issue.severity !== "blocking") continue;
    for (const kind of issue.docs ?? []) {
      if (!kind || seen.has(kind)) continue;
      seen.add(kind);
      kinds.push(kind);
    }
  }
  return kinds;
}

export type FixDocResult = {
  kind: string;
  ok: boolean;
  error?: string;
};

export type FixSummary = {
  /** One-line success summary (also shown when some docs failed). */
  text: string;
  /** Named per-doc failures with reasons, or null when every doc succeeded. */
  error: string | null;
};

/** Per-doc result summary for the Fix button (successes + named failures). */
export function formatFixSummary(results: FixDocResult[]): FixSummary {
  const ok = results.filter((r) => r.ok).map((r) => r.kind);
  const failed = results.filter((r) => !r.ok);
  const text =
    ok.length > 0
      ? `Regenerated ${ok.length} doc${ok.length === 1 ? "" : "s"} (${ok.join(
          ", "
        )}) — audit re-checked.`
      : "No documents were regenerated — audit re-checked.";
  const error =
    failed.length > 0
      ? `Failed: ${failed
          .map((f) => `${f.kind} — ${f.error || "generation failed"}`)
          .join("; ")}`
      : null;
  return { text, error };
}
