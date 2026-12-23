import { createHash } from "crypto";
import { Stitch, StitchToolClient } from "@google/stitch-sdk";
import { prisma } from "@/lib/db";
import { decryptValue, encryptValue } from "@/lib/settings";
import { inlineHtmlAssets, trimHtmlForStorage } from "@/lib/design-worker";
import { resolveUploadContents } from "@/lib/upload-content";
import {
  StitchLinkUnavailableError,
  isStitchLinkUnavailable,
  type StitchKeySource,
} from "@/lib/stitch-link";

/**
 * The Stitch "hand": server-side generation via Google's official Stitch
 * SDK (@google/stitch-sdk). Auth is an API key — the user's own key
 * (stored encrypted on their UserAiConfig) wins, otherwise the app-level
 * STITCH_API_KEY setting. This is deliberately NOT browser automation:
 * no Google web session is borrowed or stored.
 */

export class StitchNotConnectedError extends Error {
  readonly needsKey = true;
  constructor() {
    super("Stitch is not connected. Add a Stitch API key first.");
  }
}

export type ResolvedStitchKey = {
  key: string;
  source: StitchKeySource;
  /** A saved per-user key exists but can't be decrypted with this deployment's AUTH_SECRET. */
  ownKeyUnreadable: boolean;
  /** The DB shared STITCH_API_KEY exists but can't be decrypted with this deployment's AUTH_SECRET. */
  sharedKeyUnreadable: boolean;
};

/**
 * Resolve the effective Stitch API key AND where it came from: the user's own
 * key (UserAiConfig) wins, then the app-level STITCH_API_KEY setting (DB),
 * then the STITCH_API_KEY env var. Undecryptable stored keys (e.g. a shared
 * DB encrypted with a different AUTH_SECRET) are reported instead of being
 * silently treated as "no key".
 */
async function probeStitchKeys(userId: string): Promise<{
  resolved: { key: string; source: StitchKeySource } | null;
  ownKeyUnreadable: boolean;
  sharedKeyUnreadable: boolean;
}> {
  let ownKeyUnreadable = false;
  const row = await prisma.userAiConfig
    .findUnique({ where: { userId }, select: { stitchKeyEnc: true } })
    .catch(() => null);
  if (row?.stitchKeyEnc) {
    try {
      const key = (await decryptValue(row.stitchKeyEnc)).trim();
      if (key) return { resolved: { key, source: "yours" }, ownKeyUnreadable, sharedKeyUnreadable: false };
    } catch {
      ownKeyUnreadable = true;
    }
  }

  let sharedKeyUnreadable = false;
  const setting = await prisma.appSetting
    .findUnique({ where: { key: "STITCH_API_KEY" } })
    .catch(() => null);
  if (setting?.value) {
    try {
      const key = (await decryptValue(setting.value)).trim();
      if (key) return { resolved: { key, source: "shared" }, ownKeyUnreadable, sharedKeyUnreadable };
    } catch {
      sharedKeyUnreadable = true;
      console.warn(
        '[stitch] saved "STITCH_API_KEY" exists in the DB but cannot be decrypted with this deployment\'s AUTH_SECRET — falling back to env. Align AUTH_SECRET across deployments or re-save the key in Settings.'
      );
    }
  }

  const env = process.env.STITCH_API_KEY?.trim();
  if (env) return { resolved: { key: env, source: "env" }, ownKeyUnreadable, sharedKeyUnreadable };
  return { resolved: null, ownKeyUnreadable, sharedKeyUnreadable };
}

/** Effective Stitch key plus its source (null when no usable key exists). */
export async function resolveStitchKey(userId: string): Promise<ResolvedStitchKey | null> {
  const probe = await probeStitchKeys(userId);
  if (!probe.resolved) return null;
  return {
    ...probe.resolved,
    ownKeyUnreadable: probe.ownKeyUnreadable,
    sharedKeyUnreadable: probe.sharedKeyUnreadable,
  };
}

/** The effective Stitch API key for a user: own key, else app-level. */
export async function getStitchKey(userId: string): Promise<string | null> {
  return (await resolveStitchKey(userId))?.key ?? null;
}

export type StitchStatus = {
  connected: boolean;
  source: StitchKeySource | null;
  /** true = saved own key exists in the DB but can't be decrypted here (re-enter it). */
  ownKeyUnreadable: boolean;
  /** true = saved shared DB key exists but can't be decrypted here (align AUTH_SECRET). */
  sharedKeyUnreadable: boolean;
};

/**
 * Detection for the UI: is a USABLE key available, with whose key, and are
 * any saved keys undecryptable on this deployment. A saved-but-unreadable
 * key is never reported as connected on its own.
 */
export async function stitchStatus(userId: string): Promise<StitchStatus> {
  const probe = await probeStitchKeys(userId);
  return {
    connected: !!probe.resolved,
    source: probe.resolved?.source ?? null,
    ownKeyUnreadable: probe.ownKeyUnreadable,
    sharedKeyUnreadable: probe.sharedKeyUnreadable,
  };
}

export async function saveStitchKey(userId: string, plainKey: string): Promise<void> {
  const enc = await encryptValue(plainKey.trim());
  await prisma.userAiConfig.upsert({
    where: { userId },
    create: { userId, stitchKeyEnc: enc },
    update: { stitchKeyEnc: enc },
  });
}

export async function removeStitchKey(userId: string): Promise<void> {
  await prisma.userAiConfig
    .update({ where: { userId }, data: { stitchKeyEnc: null } })
    .catch(() => {});
}

/**
 * Auth probe: list_projects is an authenticated call (listTools answers
 * without a valid key, which let a fake key pass once — verified live).
 * Any error result counts as not connected.
 */
export async function testStitchKey(apiKey: string): Promise<boolean> {
  const client = new StitchToolClient({ apiKey: apiKey.trim(), timeout: 15_000 });
  try {
    const result = (await client.callTool("list_projects", {})) as {
      success?: boolean;
      isError?: boolean;
      error?: unknown;
    };
    if (result?.isError || result?.success === false || result?.error) return false;
    return true;
  } catch {
    return false;
  } finally {
    await client.close().catch(() => {});
  }
}

export type GeneratedScreen = { filename: string; html: string };

/**
 * Idempotency key for one prompt generation: the same prompt text +
 * device type always maps to the same key, so re-clicking "Send to
 * Stitch" after a success returns the already-imported screens instead
 * of generating (and paying for) a duplicate design.
 */
/**
 * Stable generation key.
 *
 * Keyed by the PROMPT RECORD, not the prompt text. The old text-based key
 * meant every edit — including a "send fixes" addendum — looked like a brand
 * new design, so each click generated another build. Now one prompt has one
 * key per revision: the base run, then each fix set, and repeating the same
 * fix set is deduped instead of generating again.
 *
 * @param promptId  StitchPrompt.id — the stable per-prompt identifier
 * @param revision  "" for the base prompt, else the fix text (hashed)
 */
export function generationKeyFor(promptId: string, deviceType: string, revision = ""): string {
  return createHash("sha256")
    .update(`${promptId}:${deviceType}:${revision}`)
    .digest("hex");
}

function screenTitle(screen: { data?: unknown }, html: string, i: number): string {
  const data = (screen.data ?? {}) as { title?: unknown; name?: unknown };
  const fromData = typeof data.title === "string" ? data.title : typeof data.name === "string" ? data.name : "";
  const fromHtml = html.match(/<title[^>]*>([^<]+)<\/title>/i)?.[1]?.trim() ?? "";
  const raw = (fromData || fromHtml || `screen-${i + 1}`).trim();
  const slug = raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  return `${slug || `screen-${i + 1}`}.html`;
}

/** Download every screen's HTML from an SDK project handle. */
async function downloadScreens(
  screens: Array<{ data?: unknown; getHtml: () => Promise<string> }>,
  indexOffset = 0,
  apiKey?: string
): Promise<GeneratedScreen[]> {
  const out: GeneratedScreen[] = [];
  let downloadBlocked = false;
  for (let i = 0; i < screens.length; i++) {
    const screen = screens[i];
    try {
      const html = await screen.getHtml();
      if (!html?.trim()) continue;
      // Known upstream behavior: API-key clients get redirected to the
      // Google sign-in page instead of the screen HTML.
      if (html.includes("accounts.google.com") || /<title[^>]*>\s*Sign in/i.test(html)) {
        downloadBlocked = true;
        continue;
      }
      out.push({
        filename: screenTitle(screen, html, indexOffset + i),
        // getHtml() returns a download URL; the worker fetches it with the
        // API key and inlines the assets into one self-contained document.
        html: await inlineHtmlAssets(html, apiKey),
      });
    } catch (err) {
      console.warn("[stitch] screen html fetch failed:", err);
    }
  }
  if (out.length === 0) {
    if (downloadBlocked) throw new Error("STITCH_DOWNLOAD_BLOCKED");
    throw new Error("Stitch generated no screens with readable HTML. Try Regenerate.");
  }
  return out;
}

/** Shape of an SDK Screen handle (the parts this module touches). */
type StitchScreenLike = {
  data?: unknown;
  getHtml: () => Promise<string>;
  screenId?: string;
  id?: string;
};

type RawEditScreen = {
  id?: string;
  name?: string;
  title?: string;
  htmlCode?: { downloadUrl?: string };
  screenshot?: { downloadUrl?: string };
};

function rawScreenId(s: { id?: string; name?: string } | null | undefined): string {
  if (!s) return "";
  if (s.id) return String(s.id);
  const name = typeof s.name === "string" ? s.name : "";
  return name.split("/screens/").pop() ?? "";
}

function normTitle(t: unknown): string {
  return String(t ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/**
 * The screens returned by `edit_screens` that are NEW revisions (ids not among
 * the selected originals). Stitch's API-key edit path mints edited revision
 * screens and returns them in outputComponents, but does NOT swap them into
 * the project canvas — see retargetCanvasToRevisions.
 */
function editRevisionScreens(raw: unknown, selectedIds: string[]): RawEditScreen[] {
  const selected = new Set(selectedIds);
  const out: RawEditScreen[] = [];
  const seen = new Set<string>();
  const comps = (raw as { outputComponents?: unknown } | null)?.outputComponents;
  if (!Array.isArray(comps)) return out;
  for (const comp of comps) {
    const screens = (comp as { design?: { screens?: unknown } } | null)?.design?.screens;
    if (!Array.isArray(screens)) continue;
    for (const s of screens) {
      const sid = rawScreenId(s as { id?: string; name?: string });
      if (!sid || selected.has(sid) || seen.has(sid)) continue;
      seen.add(sid);
      out.push(s as RawEditScreen);
    }
  }
  return out;
}

/**
 * Put edited screens into the project IN PLACE.
 *
 * Verified live: `edit_screens` (API-key auth) creates edited revision screens
 * and returns them, but the project canvas (`screenInstances`) keeps pointing
 * at the originals — the Stitch app reports "N screens created" while the
 * project still shows the old screens, and leftovers pile up on the canvas.
 * The REST API allows PATCHing `screenInstances` with an API key, so we
 * retarget each edited instance at its revision screen: same instance ids,
 * same positions/labels, edited content. Instances that end up pointing at the
 * same revision (duplicates from the old generate-on-fix behaviour) collapse
 * to one. Returns how many instances were retargeted.
 */
async function retargetCanvasToRevisions(
  apiKey: string,
  stitchProjectId: string,
  selectedIds: string[],
  titlesById: Map<string, string>,
  revisions: RawEditScreen[]
): Promise<number> {
  const base = (process.env.STITCH_API_BASE_URL || "https://stitch.googleapis.com").replace(
    /\/+$/,
    ""
  );
  const projectUrl = `${base}/v1/projects/${stitchProjectId}`;
  const headers = { "X-Goog-Api-Key": apiKey, "Content-Type": "application/json" };

  const res = await fetch(projectUrl, { headers });
  if (!res.ok) {
    console.warn("[stitch] canvas read failed:", res.status);
    return 0;
  }
  const project = (await res.json()) as { screenInstances?: Array<Record<string, unknown>> };
  const instances = Array.isArray(project.screenInstances) ? project.screenInstances : [];
  if (instances.length === 0) return 0;

  const revByName = new Map<string, string>();
  for (const r of revisions) {
    const t = normTitle(r.title);
    const id = rawScreenId(r);
    if (t && id && !revByName.has(t)) {
      revByName.set(t, `projects/${stitchProjectId}/screens/${id}`);
    }
  }

  const selected = new Set(selectedIds);
  let retargeted = 0;
  const next = instances.map((inst) => {
    const src = typeof inst.sourceScreen === "string" ? inst.sourceScreen : "";
    if (!src) return inst; // design-system / asset instances stay untouched
    const sid = src.split("/screens/").pop() || "";
    if (!selected.has(sid)) return inst;
    const label = typeof inst.label === "string" ? inst.label : "";
    const oldTitle = titlesById.get(sid) || label;
    const target = revByName.get(normTitle(oldTitle)) || revByName.get(normTitle(label));
    if (!target) return inst;
    retargeted += 1;
    return { ...inst, sourceScreen: target };
  });

  if (retargeted === 0 && revisions.length > 0) {
    // No title matched (screens renamed in the edit): map the revisions onto
    // the selected instances in canvas order when the counts line up.
    const sel: Array<{ i: number; inst: Record<string, unknown> }> = [];
    instances.forEach((inst, i) => {
      const src = typeof inst.sourceScreen === "string" ? inst.sourceScreen : "";
      const sid = src.split("/screens/").pop() || "";
      if (src && selected.has(sid)) sel.push({ i, inst });
    });
    if (sel.length > 0 && sel.length === revisions.length) {
      for (let k = 0; k < sel.length; k++) {
        const id = rawScreenId(revisions[k]);
        if (!id) continue;
        next[sel[k].i] = {
          ...sel[k].inst,
          sourceScreen: `projects/${stitchProjectId}/screens/${id}`,
        };
        retargeted += 1;
      }
    }
  }
  if (retargeted === 0) return 0;

  // Collapse duplicate canvas entries that now point at the same revision.
  const seenTargets = new Set<string>();
  const deduped = next.filter((inst) => {
    const src = typeof inst.sourceScreen === "string" ? inst.sourceScreen : "";
    if (!src) return true;
    if (seenTargets.has(src)) return false;
    seenTargets.add(src);
    return true;
  });

  const patch = await fetch(`${projectUrl}?updateMask=screenInstances`, {
    method: "PATCH",
    headers,
    body: JSON.stringify({
      name: `projects/${stitchProjectId}`,
      screenInstances: deduped,
    }),
  });
  if (!patch.ok) {
    console.warn(
      "[stitch] canvas retarget failed:",
      patch.status,
      (await patch.text().catch(() => "")).slice(0, 200)
    );
    return 0;
  }
  return retargeted;
}

/**
 * Apply a revision to an EXISTING Stitch project by editing its screens in
 * place (`edit_screens`), never generating new ones. The SDK's
 * `project.generate()` maps to `generate_screen_from_text`, which creates a
 * new screen — that is why "Send fixes to Stitch" used to add fresh UI
 * instead of fixing the design. Every existing screen is selected in one
 * `edit_screens` call.
 */
async function editExistingScreens(
  client: StitchToolClient,
  apiKey: string,
  project: { screens: () => Promise<StitchScreenLike[]> },
  stitchProjectId: string,
  promptText: string,
  deviceType: "MOBILE" | "DESKTOP"
): Promise<StitchScreenLike[]> {
  let existing: StitchScreenLike[] = [];
  try {
    existing = await project.screens();
  } catch (err) {
    if (isStitchLinkUnavailable(err)) throw StitchLinkUnavailableError.from(err);
    throw new Error(
      `Could not read the Stitch project's screens before editing: ${
        err instanceof Error ? err.message : String(err)
      }`
    );
  }
  const ids = existing
    .map((s) => s.screenId || s.id || "")
    .filter((id): id is string => !!id);
  if (ids.length === 0) {
    throw new Error(
      "STITCH_NO_SCREENS_TO_EDIT: This Stitch project has no screens yet — run Send to Stitch (auto) once to generate the design, then send fixes."
    );
  }
  const titlesById = new Map<string, string>();
  for (const s of existing) {
    const id = s.screenId || s.id || "";
    const t = (s.data as { title?: unknown } | undefined)?.title;
    if (id) titlesById.set(id, typeof t === "string" ? t : "");
  }
  let editRaw: unknown = null;
  try {
    editRaw = await client.callTool("edit_screens", {
      projectId: stitchProjectId,
      selectedScreenIds: ids,
      prompt: promptText,
      deviceType,
    });
  } catch (editErr) {
    const message = editErr instanceof Error ? editErr.message : String(editErr);
    console.warn("[stitch] edit_screens call failed:", message);
    // Project gone / owned by another Stitch account: surface as the dead-link
    // error so the route can answer with the relink guidance.
    if (isStitchLinkUnavailable(editErr)) throw StitchLinkUnavailableError.from(editErr);
    // Stitch's docs say not to retry edit_screens: on a connection/timeout
    // failure the edit may still finish server-side. Only recover (list the
    // screens again) for those; auth / validation errors must surface as-is.
    if (!/timeout|timed out|aborted|ETIMEDOUT|ECONN|socket|network|closed|unknown/i.test(message)) {
      throw editErr;
    }
    const recoveryClient = new StitchToolClient({ apiKey, timeout: 60_000 });
    const recovery = new Stitch(recoveryClient);
    const listed = (await recovery
      .project(stitchProjectId)
      .screens()
      .catch(() => [])
      .finally(() => recoveryClient.close().catch(() => {}))) as StitchScreenLike[];
    if (listed.length === 0) throw editErr;
    return listed;
  }
  // The API returns the edited screens as NEW revision screens. Retarget the
  // project canvas at them so the edit shows up IN PLACE (no new screens
  // piling up in the Stitch project), then list the canvas — which now
  // returns the edited revisions.
  const revisions = editRevisionScreens(editRaw, ids);
  if (revisions.length > 0) {
    let retargeted = 0;
    try {
      retargeted = await retargetCanvasToRevisions(
        apiKey,
        stitchProjectId,
        ids,
        titlesById,
        revisions
      );
    } catch (err) {
      console.warn("[stitch] canvas retarget error:", err);
    }
    if (retargeted > 0) {
      try {
        const fresh = (await project.screens()) as StitchScreenLike[];
        if (fresh.length > 0) return fresh;
      } catch {
        /* fall through to the revision handles below */
      }
    }
    // Canvas not retargetable: return the revision screens directly so the
    // app still imports the EDITED design instead of the untouched originals.
    return revisions.map((r) => ({
      data: r,
      screenId: rawScreenId(r),
      getHtml: async () => r.htmlCode?.downloadUrl ?? "",
    })) as StitchScreenLike[];
  }
  try {
    return (await project.screens()) as StitchScreenLike[];
  } catch {
    // The edit went through; re-listing failed — fall back to the pre-edit
    // handles so the caller still downloads the (now edited) screens.
    return existing;
  }
}

/**
 * Generate a full design in Stitch from the locked prompt and return every
 * screen's HTML. The project is created in the key owner's Stitch account,
 * so the user can also open and customize it there afterwards.
 * `onProjectCreated` fires the moment the Stitch project exists, so the
 * caller can persist its ID even if this request later times out.
 *
 * Invariant: one StitchPrompt owns at most one Stitch project. A project id
 * is created only once (the very first run, when no project id is supplied);
 * a failure updating an existing project never creates a second project.
 */
export async function generateWithStitch(
  userId: string,
  args: {
    title: string;
    promptText: string;
    deviceType: "MOBILE" | "DESKTOP";
    /**
     * Reuse this Stitch project instead of creating one. That is what makes
     * "send fixes" a revision of the same design rather than another build:
     * the prompt is applied inside the project the first run created.
     */
    stitchProjectId?: string | null;
    /**
     * Revision mode (send fixes / lint fixes / coverage fixes): EDIT the
     * project's existing screens in place via `edit_screens` instead of
     * generating a new screen from scratch. Needs `stitchProjectId`.
     */
    edit?: boolean;
    onProjectCreated?: (stitchProjectId: string) => void | Promise<void>;
  }
): Promise<{ stitchProjectId: string; screens: GeneratedScreen[] }> {
  const apiKey = await getStitchKey(userId);
  if (!apiKey) throw new StitchNotConnectedError();

  // Generation routinely takes 2-4 minutes; the route allows 300s.
  const client = new StitchToolClient({ apiKey, timeout: 285_000 });

  // SDK screen: `downloadScreens` turns these into GeneratedScreen rows.
  type StitchScreen = { data?: unknown; getHtml: () => Promise<string> };

  const runOn = async (
    project: {
      generate: (text: string, device: string) => Promise<unknown>;
      screens: () => Promise<StitchScreen[]>;
    },
    stitchProjectId: string
  ): Promise<StitchScreen[]> => {
    let screens: StitchScreen[] = [];
    try {
      const first = (await project.generate(args.promptText, args.deviceType)) as StitchScreen;
      try {
        screens = await project.screens();
      } catch {
        screens = [];
      }
      if (screens.length === 0) screens = [first];
    } catch (genErr) {
      // A timeout here does NOT mean Stitch failed: generation often
      // completes server-side after our client gives up (verified live —
      // screens visible in Stitch, app got MCP -32001). Recover by
      // listing the project's screens on a fresh client and importing
      // whatever exists.
      console.warn("[stitch] generate call failed, trying recovery list:", genErr);
      const recoveryClient = new StitchToolClient({ apiKey, timeout: 60_000 });
      const recovery = new Stitch(recoveryClient);
      const listed = (await recovery
        .project(stitchProjectId)
        .screens()
        .catch(() => [])
        .finally(() => recoveryClient.close().catch(() => {}))) as StitchScreen[];
      if (listed.length === 0) throw genErr;
      screens = listed;
    }
    return screens;
  };

  try {
    const sdk = new Stitch(client);

    // Existing-project path: apply the prompt inside the project this prompt
    // already owns. A failure here NEVER falls through to creating a second
    // project — the error is surfaced so the caller can retry/resume.
    if (args.stitchProjectId) {
      try {
        const project = sdk.project(args.stitchProjectId) as never as {
          generate: (text: string, device: string) => Promise<unknown>;
          screens: () => Promise<StitchScreenLike[]>;
        };
        // Revisions EDIT the existing screens (edit_screens). A base or
        // "Send to Stitch (auto)" run generates the first design.
        const screens = args.edit
          ? await editExistingScreens(
              client,
              apiKey,
              project,
              args.stitchProjectId,
              args.promptText,
              args.deviceType
            )
          : ((await runOn(project as never, args.stitchProjectId)) as StitchScreenLike[]);
        return {
          stitchProjectId: args.stitchProjectId,
          screens: await downloadScreens(screens, 0, apiKey),
        };
      } catch (err) {
        const originalMessage = err instanceof Error ? err.message : String(err);
        // "No screens to edit" is answered with its own instruction — nothing
        // was generated, so it must not read like a duplicate-blocked failure.
        if (originalMessage.startsWith("STITCH_NO_SCREENS_TO_EDIT")) throw err;
        // Dead link (deleted project / another Stitch account): typed error the
        // route turns into the relink guidance — never a duplicate project.
        if (isStitchLinkUnavailable(err)) throw StitchLinkUnavailableError.from(err);
        console.warn(
          "[stitch] update of the prompt's existing Stitch project failed — refusing to create a duplicate:",
          err
        );
        throw new Error(`STITCH_EXISTING_PROJECT_FAILED: ${originalMessage}`);
      }
    }

    if (args.edit) {
      // A fix send with no linked Stitch project has no existing screens to
      // edit — never fall through to creating a brand-new design project.
      throw new Error(
        "STITCH_NO_SCREENS_TO_EDIT: No Stitch project is linked to this design yet — run Send to Stitch (auto) once so there are existing screens to fix."
      );
    }

    // Very first run only: create the one project this prompt will own.
    const project = await sdk.createProject(args.title);
    const stitchProjectId = project.projectId;
    await Promise.resolve(args.onProjectCreated?.(stitchProjectId)).catch(() => {});
    const screens = await runOn(project as never, stitchProjectId);
    return { stitchProjectId, screens: await downloadScreens(screens, 0, apiKey) };
  } finally {
    await client.close().catch(() => {});
  }
}

/**
 * Import screens from an EXISTING Stitch project (e.g. generated manually
 * in the Stitch tab) without regenerating anything.
 */
export async function listProjectScreens(
  userId: string,
  stitchProjectId: string
): Promise<GeneratedScreen[]> {
  const apiKey = await getStitchKey(userId);
  if (!apiKey) throw new StitchNotConnectedError();
  const client = new StitchToolClient({ apiKey, timeout: 120_000 });
  try {
    const sdk = new Stitch(client);
    const project = sdk.project(stitchProjectId);
    let screens: Awaited<ReturnType<typeof project.screens>>;
    try {
      screens = await project.screens();
    } catch (err) {
      if (isStitchLinkUnavailable(err)) throw StitchLinkUnavailableError.from(err);
      throw err;
    }
    if (screens.length === 0) {
      throw new Error("That Stitch project has no screens yet — generate the design there first, then import.");
    }
    return await downloadScreens(screens, 0, apiKey);
  } finally {
    await client.close().catch(() => {});
  }
}

/**
 * Import missing screens from a Stitch project into the app project —
 * the shared core of link-import and stored-ID sync. The existing
 * filenames are read FIRST and only new screens are downloaded, so a
 * no-op sync costs one list call, not N asset downloads. Re-running is
 * always safe and never duplicates.
 */
export async function importScreensFromStitch(
  userId: string,
  appProjectId: string,
  stitchProjectId: string,
  opts: { force?: boolean } = {}
): Promise<{
  batchId: string;
  created: Array<{ id: string; filename: string }>;
  updated: number;
  skipped: number;
  totalChars: number;
}> {
  const apiKey = await getStitchKey(userId);
  if (!apiKey) throw new StitchNotConnectedError();

  const client = new StitchToolClient({ apiKey, timeout: 120_000 });
  try {
    const sdk = new Stitch(client);
    let screens: Awaited<ReturnType<ReturnType<Stitch["project"]>["screens"]>>;
    try {
      screens = await sdk.project(stitchProjectId).screens();
    } catch (err) {
      if (isStitchLinkUnavailable(err)) throw StitchLinkUnavailableError.from(err);
      throw err;
    }
    if (screens.length === 0) {
      throw new Error("That Stitch project has no screens yet — generate the design there first, then import.");
    }

    // Filenames are derived from the screen's title, which Stitch returns
    // in the list response — no HTML download needed to know the name.
    // Keep original indices so a generated "screen-3.html" name does not
    // shift when earlier screens are skipped.
    const foundRows = await prisma.upload.findMany({
      where: { projectId: appProjectId, type: "html" },
      select: { id: true, filename: true, content: true, contentRef: true },
    });
    // Shared-blob refs (duplicated projects): hydrate so the broken-row
    // check below sees the real content.
    const existingRows = await resolveUploadContents(foundRows);
    const have = new Set(existingRows.map((u) => u.filename));
    // Rows stored by the old 60k/2MB slice have no body — heal them.
    // `force` (manual Sync) re-downloads every screen so worker fixes
    // (fonts, assets) reach rows imported earlier.
    const broken = new Set(
      existingRows
        .filter(
          (u) =>
            opts.force ||
            (u.content ?? "").includes("<!--truncated-->") ||
            (u.content ?? "").includes('data:font')
        )
        .map((u) => u.filename)
    );
    const brokenIds = new Map(
      existingRows.filter((u) => broken.has(u.filename)).map((u) => [u.filename, u.id])
    );

    const pending = screens
      .map((s, i) => ({ s, i }))
      .filter(({ s, i }) => {
        const guess = screenTitle(s, "", i);
        const hasTitle = !!guess && guess !== `screen-${i + 1}.html`;
        if (!hasTitle) return true;
        return !have.has(guess) || broken.has(guess);
      });

    const batchId = `stitch-${stitchProjectId}`;
    const created: Array<{ id: string; filename: string }> = [];
    let updated = 0;
    let totalChars = 0;
    if (pending.length > 0) {
      const downloaded: GeneratedScreen[] = [];
      for (const { s, i } of pending) {
        const out = await downloadScreens([s as never], i, apiKey);
        downloaded.push(...out);
      }
      totalChars = downloaded.reduce((n, s) => n + s.html.length, 0);
      for (const s of downloaded) {
        const existingId = brokenIds.get(s.filename);
        const content = trimHtmlForStorage(s.html, 2_000_000);
        if (existingId) {
          // This row owns its healed content now — drop any shared ref.
          await prisma.upload.update({ where: { id: existingId }, data: { content, contentRef: null } });
          updated += 1;
          continue;
        }
        if (have.has(s.filename)) continue;
        const row = await prisma.upload.create({
          data: {
            projectId: appProjectId,
            type: "html",
            filename: s.filename,
            path: `uploads/${appProjectId}/${s.filename}`,
            content,
            batchId,
          },
          select: { id: true, filename: true },
        });
        created.push(row);
      }
    }
    return {
      batchId,
      created,
      updated,
      skipped: screens.length - created.length,
      totalChars,
    };
  } finally {
    await client.close().catch(() => {});
  }
}
