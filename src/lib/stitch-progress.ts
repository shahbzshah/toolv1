/**
 * Stitch import progress — pure helpers (no DB, no network) used by
 * /api/stitch/progress, the sync/generate routes and the Design page so the
 * waiting state is honest: "Stitch is developing screens… X of Y imported"
 * instead of "No screens listed in Stitch yet".
 */

export type StitchProgressInput = {
  linked: boolean;
  /** Number of screens the Stitch prompt asked for (prompt.screens length). */
  expected: number;
  /** Screens already imported into the app for the linked project's batch. */
  imported: number;
  /** A generation claim is in flight (prompt.generatingAt / live job). */
  generating: boolean;
};

export type StitchProgress = StitchProgressInput & {
  remaining: number;
  /** True while Stitch is still developing / importing screens for a linked project. */
  developing: boolean;
  message: string;
};

/** How long a generation claim counts as "in flight" (generation takes 2–5 min). */
export const STITCH_GENERATION_WINDOW_MS = 10 * 60 * 1000;

/** Prompted screens count from the StitchPrompt.screens JSON array. */
export function parseExpectedScreens(screensJson: string | null | undefined): number {
  if (!screensJson) return 0;
  try {
    const parsed: unknown = JSON.parse(screensJson);
    return Array.isArray(parsed) ? parsed.length : 0;
  } catch {
    return 0;
  }
}

/** True when a generation timestamp is recent enough to mean "still running". */
export function isGenerationFresh(
  at: Date | string | null | undefined,
  now = Date.now(),
  windowMs = STITCH_GENERATION_WINDOW_MS
): boolean {
  if (!at) return false;
  const t = at instanceof Date ? at.getTime() : new Date(at).getTime();
  if (!Number.isFinite(t)) return false;
  return now - t < windowMs;
}

/**
 * Missing screens when a generation is no longer in flight but fewer screens
 * exist than were prompted — a dead/partial generation (0 when healthy).
 */
export function deadGenerationMissing(input: {
  linked: boolean;
  expected: number;
  imported: number;
  generating: boolean;
}): number {
  if (!input.linked || input.generating || input.expected <= 0) return 0;
  return Math.max(0, input.expected - input.imported);
}

export function buildStitchProgress(input: StitchProgressInput): StitchProgress {
  const expected = Math.max(0, Math.round(input.expected));
  const imported = Math.max(0, Math.round(input.imported));
  const developing =
    input.linked &&
    input.generating &&
    (expected === 0 || imported < expected);
  const complete = expected > 0 && imported >= expected;
  const remaining = expected > 0 ? Math.max(0, expected - imported) : 0;

  let message: string;
  if (!input.linked) {
    message = "No Stitch project is linked yet.";
  } else if (developing) {
    message = `Stitch is developing screens… ${imported} of ${expected} imported`;
  } else if (complete) {
    message = `All ${expected} screens imported.`;
  } else if (expected > 0 && imported < expected) {
    // Dead/partial generation: Stitch is no longer generating but fewer
    // screens exist than prompted. Say exactly how many are missing and why
    // (2026-12-25: the page kept saying "No screens listed" after 1/7).
    message = `Stitch has ${imported} of ${expected} screens — ${remaining} missing and no generation is running. Click Sync from Stitch to retry; if Stitch only has ${imported}, Send to Stitch (auto) resumes the rest.`;
  } else if (imported > 0) {
    message = `${imported} of ${expected} screens imported — Stitch has not reported the rest yet.`;
  } else if (input.generating) {
    message = `Stitch is developing screens… 0 of ${expected} imported`;
  } else {
    message = "No screens imported yet — run Send to Stitch (auto) to generate the first design.";
  }

  return {
    linked: input.linked,
    expected,
    imported,
    generating: input.generating,
    remaining,
    developing,
    message,
  };
}
