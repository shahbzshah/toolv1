/**
 * Pure screen-merge + id helpers for keeping Stitch edits and getting them
 * back in. Deterministic and side-effect free so they can be unit tested
 * without Stitch or the DB (canvas retarget planning lives in
 * `stitch-canvas.ts`):
 *
 *  - decideScreenMerge: when an import/sync brings a screen whose filename
 *    already exists locally, decide whether the incoming Stitch HTML should
 *    REPLACE the local row. A sync must never downgrade an improved local
 *    screen back to an older Stitch version ("Check if applied" used to
 *    overwrite good local screens with the untouched originals).
 *  - screenRefId / screenTitleKey: normalize "projects/<p>/screens/<id>"
 *    refs and match screen titles/labels across revisions.
 */

import { lintDesignFiles } from "./design-lint.ts";
import type { DesignLintReport } from "./design-lint.ts";

/** Bare screen id from "projects/<p>/screens/<id>" or a plain id. */
export function screenRefId(value: unknown): string {
  if (typeof value !== "string") return "";
  const raw = value.trim();
  if (!raw) return "";
  const idx = raw.lastIndexOf("/screens/");
  return idx >= 0 ? raw.slice(idx + "/screens/".length) : raw;
}

/** Lowercase alphanumeric key used to match titles/labels across revisions. */
export function screenTitleKey(value: unknown): string {
  return String(value ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/**
 * Local screen HTML that cannot be trusted as a complete document: empty,
 * the legacy 60k auto-import slice (cut before </body>), a trimmed row
 * (<!--truncated-->), or an old row still carrying inlined font blobs.
 */
export function isIncompleteScreenHtml(html: string): boolean {
  const text = (html || "").trim();
  if (!text) return true;
  if (text.includes("<!--truncated-->")) return true;
  if (text.includes("data:font")) return true;
  return !/<\/body>/i.test(text) && !/<\/html>/i.test(text);
}

/**
 * Lexicographic lint rank, higher is better: fewer floor findings first, then
 * fewer total findings, then the weighted score (score saturates at 0 once
 * there are 18 floor findings, so it cannot be the main signal).
 */
export function compareLintRank(a: DesignLintReport, b: DesignLintReport): number {
  const ka = [-a.counts.floor, -a.findings.length, a.score];
  const kb = [-b.counts.floor, -b.findings.length, b.score];
  for (let i = 0; i < ka.length; i += 1) {
    if (ka[i] !== kb[i]) return ka[i] - kb[i];
  }
  return 0;
}

export type ScreenMergeChoice = "update" | "keep" | "same";

export type ScreenMergeDecision = {
  choice: ScreenMergeChoice;
  reason: string;
};

/**
 * Decide what an incoming Stitch screen does to an existing local row with the
 * same filename.
 *  - same content            → "same" (no write)
 *  - no local content        → "update"
 *  - incoming incomplete     → "keep" (never replace a full local document)
 *  - local incomplete        → compare the same-length prefix of the incoming
 *                              screen, so a truncated local copy (whose missing
 *                              tail hides findings) is not mistaken for cleaner
 *  - both complete           → update when the incoming screen lints at least
 *                              as well as the local copy (so worker/healing
 *                              refreshes still land), keep when it is worse
 */
export function decideScreenMerge(input: {
  filename: string;
  existingContent: string;
  incomingContent: string;
}): ScreenMergeDecision {
  const existing = input.existingContent ?? "";
  const incoming = input.incomingContent ?? "";
  if (!incoming.trim()) return { choice: "keep", reason: "incoming screen was empty" };
  if (existing.trim() === incoming.trim()) return { choice: "same", reason: "identical content" };
  if (!existing.trim()) return { choice: "update", reason: "no local copy yet" };

  const existingReport = lintDesignFiles([{ filename: input.filename, content: existing }]);
  const existingIncomplete = isIncompleteScreenHtml(existing);
  const incomingIncomplete = isIncompleteScreenHtml(incoming);

  if (!existingIncomplete && incomingIncomplete) {
    return {
      choice: "keep",
      reason: "incoming screen is incomplete; the local copy is a full document",
    };
  }

  if (existingIncomplete && !incomingIncomplete) {
    // A local row that holds no markup at all is not a partial document
    // carrying fixes — it is a failed download (the bare Stitch file URL).
    // A prefix comparison would call both "clean" and keep the broken row,
    // so replace it with the real incoming document.
    if (!/<[a-z!]/i.test(existing)) {
      return {
        choice: "update",
        reason: "local copy is not HTML; incoming is a full document",
      };
    }
    const prefix = incoming.slice(0, existing.length);
    const prefixReport = lintDesignFiles([{ filename: input.filename, content: prefix }]);
    if (compareLintRank(existingReport, prefixReport) >= 0) {
      return {
        choice: "keep",
        reason: "local partial copy carries the fixes; Stitch still has the older screen",
      };
    }
    return {
      choice: "update",
      reason: "incoming brings the fixes and restores the full document",
    };
  }

  const incomingReport = lintDesignFiles([{ filename: input.filename, content: incoming }]);
  if (compareLintRank(incomingReport, existingReport) >= 0) {
    return { choice: "update", reason: "incoming is at least as clean as the local copy" };
  }
  return {
    choice: "keep",
    reason: "local copy is cleaner than what Stitch returned; not overwriting it",
  };
}

/**
 * Choose the newest revision among duplicate Stitch screens with the SAME
 * title. Order of evidence:
 *  1. the best lint rank (an edited revision that adds fixes wins),
 *  2. more content (an edited screen adds copy, e.g. the $6.99 plan line),
 *  3. the candidate matching the existing local copy (tie → no churn),
 *  4. the LAST candidate (canvas order appends revisions last).
 * Pure so the canvas/import tests can pin it without Stitch.
 */
export function chooseNewestDuplicate(
  candidates: Array<{ id?: string; content: string }>,
  existingContent?: string
): number {
  if (candidates.length === 0) return -1;
  const existing = (existingContent ?? "").trim();
  const matchesLocal = (i: number) =>
    !!existing && candidates[i].content.trim() === existing;
  const reports = candidates.map((c) =>
    lintDesignFiles([{ filename: "screen.html", content: c.content }])
  );
  let best = 0;
  for (let i = 1; i < candidates.length; i += 1) {
    const rank = compareLintRank(reports[i], reports[best]);
    if (rank !== 0) {
      if (rank > 0) best = i;
      continue;
    }
    const lenI = candidates[i].content.trim().length;
    const lenBest = candidates[best].content.trim().length;
    if (lenI !== lenBest) {
      if (lenI > lenBest) best = i;
      continue;
    }
    if (matchesLocal(i) !== matchesLocal(best)) {
      if (matchesLocal(i)) best = i;
      continue;
    }
    // Exact tie: keep the later candidate (newest revision appended last).
    best = i;
  }
  return best;
}

