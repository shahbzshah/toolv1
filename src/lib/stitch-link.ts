/**
 * Pure decisions for Stitch project links: classify upstream errors as a
 * dead/unreachable link, decide whether a run resumes, relinks or asks the
 * user to relink, and phrase the guidance. No DB / SDK imports so the route
 * handlers and scripts/stitch-link-test.mjs share the exact same rules.
 */

export type StitchKeySource = "yours" | "shared" | "env";

export type StitchLinkAction = "resume" | "relink" | "needs-link";

/** Fields reset when the Stitch project link is detached (StitchPrompt row). */
export const STITCH_LINK_RESET = {
  stitchProjectId: null,
  generationKey: null,
  generatedBatchId: null,
  generatedAt: null,
  generatingAt: null,
} as const;

export class StitchLinkUnavailableError extends Error {
  readonly linkUnavailable = true;
  readonly code: string;
  constructor(message: string, code = "NOT_FOUND") {
    super(message);
    this.name = "StitchLinkUnavailableError";
    this.code = code;
  }
  static from(err: unknown): StitchLinkUnavailableError {
    if (err instanceof StitchLinkUnavailableError) return err;
    const code = stitchErrorCode(err) || "NOT_FOUND";
    const message = stitchErrorMessage(err) || "Stitch project not found.";
    return new StitchLinkUnavailableError(message, code);
  }
}

export function stitchErrorCode(err: unknown): string {
  const code = (err as { code?: unknown } | null)?.code;
  return typeof code === "string" ? code : "";
}

export function stitchErrorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === "string") return err;
  if (err && typeof err === "object" && typeof (err as { message?: unknown }).message === "string") {
    return (err as { message: string }).message;
  }
  return "";
}

const LINK_GONE_CODES = new Set(["NOT_FOUND", "PERMISSION_DENIED"]);
const TRANSIENT =
  /rate[ _-]?limit|timed out|timeout|aborted|etimedout|econn|socket|connection closed|connection reset/;

/**
 * True when an upstream error means the linked Stitch project can't be read
 * with the current key: deleted, or owned by another Stitch account/key.
 * Deliberately false for timeouts, rate limits, auth failures, download
 * blocks and "has no screens yet" (the normal first-run case).
 */
export function isStitchLinkUnavailable(err: unknown): boolean {
  if (err instanceof StitchLinkUnavailableError) return true;
  if (err && (err as { linkUnavailable?: unknown }).linkUnavailable === true) return true;
  const code = stitchErrorCode(err);
  if (code && LINK_GONE_CODES.has(code)) return true;
  const lower = stitchErrorMessage(err).toLowerCase();
  if (!lower) return false;
  if (lower.includes("has no screens yet")) return false;
  if (lower.includes("download_blocked") || lower.includes("download blocked")) return false;
  // A screen HTML download failure is never a dead project link, even when
  // its detail text mentions an HTTP 404 from a file URL.
  if (lower.includes("stitch_html_unavailable") || lower.includes("could not be downloaded")) {
    return false;
  }
  if (lower.includes("api keys are not supported")) return false;
  if (TRANSIENT.test(lower)) return false;
  return (
    /\bnot[ _-]?found\b/.test(lower) ||
    /permission[ _-]?denied/.test(lower) ||
    /\bproject\b[^.]*\b(does not exist|doesn't exist|not accessible|no longer exists)\b/.test(lower) ||
    /\b(no such project|project not found)\b/.test(lower) ||
    /\b404\b/.test(lower)
  );
}

/**
 * What a run targeting an existing Stitch project id should do:
 *  - resume: link is fine — import what it already holds / edit it.
 *  - relink: base run on a dead link — clear the link and create one fresh
 *    project (the old id is not reachable with this key anyway).
 *  - needs-link: revision (send fixes) on a dead link — NEVER create a new
 *    project automatically; surface an actionable message instead.
 */
export function decideStitchLinkAction(opts: {
  revision: boolean;
  linkUnavailable: boolean;
}): StitchLinkAction {
  if (!opts.linkUnavailable) return "resume";
  return opts.revision ? "needs-link" : "relink";
}

/**
 * Resume outcome for a base run that already imported some screens for its
 * linked project: only a batch that holds every prompted screen counts as
 * "complete" (returns the already-imported screens). A partial batch (1 of
 * 9) must continue generating the missing screens instead.
 */
export function decideResumeOutcome(input: {
  expected: number;
  existingInBatch: number;
}): "complete" | "continue-generation" {
  if (input.expected <= 0) {
    return input.existingInBatch > 0 ? "complete" : "continue-generation";
  }
  return input.existingInBatch >= input.expected ? "complete" : "continue-generation";
}

/**
 * A linked Stitch project that holds ZERO screens while the app already has
 * imported screens for it (or its recorded batch) is a dead project: the base
 * run clears the link and creates ONE fresh project. After that first relink
 * the new project has no local batch and never matches the old recorded batch
 * id, so a fresh empty project is never relinked again (no loop).
 */
export function decideDeadProjectRelink(input: {
  linkedProjectId: string | null | undefined;
  generatedBatchId: string | null | undefined;
  localUploadsForLinkedBatch: number;
}): boolean {
  const id = (input.linkedProjectId ?? "").trim();
  if (!id) return false;
  if ((input.generatedBatchId ?? "").trim() === `stitch-${id}`) return true;
  return input.localUploadsForLinkedBatch > 0;
}

export function stitchKeySourceLabel(source: StitchKeySource | null | undefined): string {
  if (source === "yours") return "your Stitch key";
  if (source === "shared") return "the shared app Stitch key";
  if (source === "env") return "the STITCH_API_KEY env key";
  return "the connected Stitch key";
}

/** Error text when the linked Stitch project can't be reached with the current key. */
export function stitchLinkUnavailableMessage(source: StitchKeySource | null | undefined): string {
  return (
    `The linked Stitch project isn't reachable with ${stitchKeySourceLabel(source)} — ` +
    "it belongs to another Stitch account or was deleted. Click Unlink next to the Stitch " +
    "project id, then run Send to Stitch (auto) to create a fresh project, or connect the " +
    "API key from the account that owns the project (Settings → AI → Stitch)."
  );
}

/** Error text for import-by-link when the pasted project isn't visible to the key. */
export function stitchImportLinkUnavailableMessage(
  source: StitchKeySource | null | undefined,
  projectId?: string | null
): string {
  const id = (projectId ?? "").trim();
  const which = id ? `Stitch project ${id}` : "That Stitch project";
  return (
    `${which} wasn't found with ${stitchKeySourceLabel(source)}. ` +
    "Make sure the link is from the Stitch account whose API key is connected " +
    "(Settings → AI → Stitch), or connect the key from the account that owns the project."
  );
}
