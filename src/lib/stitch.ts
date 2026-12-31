import { createHash } from "crypto";
import { Stitch, StitchToolClient } from "@google/stitch-sdk";
import { prisma } from "@/lib/db";
import { decryptValue, encryptValue } from "@/lib/settings";
import { inlineHtmlAssets, trimHtmlForStorage } from "@/lib/design-worker";
import { addMissingImgAlt } from "@/lib/img-alt";
import { resolveUploadContents } from "@/lib/upload-content";
import {
  StitchLinkUnavailableError,
  isStitchLinkUnavailable,
  type StitchKeySource,
} from "@/lib/stitch-link";
import {
  decideScreenMerge,
  chooseNewestDuplicate,
  isIncompleteScreenHtml,
  screenRefId,
} from "@/lib/stitch-merge";
import {
  describeStitchOutputShape,
  extractStitchOutputScreens,
  stitchRawScreenId,
  type StitchRawScreen,
} from "@/lib/stitch-output";
import {
  isCanvasRetargetApplied,
  pickCanonicalScreenIds,
  pickNewestScreenIds,
  planCanvasDedupe,
  planCanvasRetarget,
  canvasScreenIds,
  type CanvasInstance,
  type StitchScreenSummary,
} from "@/lib/stitch-canvas";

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
  const rev = revision ? `${revision}:${Date.now()}` : revision;
  return createHash("sha256")
    .update(`${promptId}:${deviceType}:${rev}`)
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

/** Short reason why a screen download URL did not give HTML (for error text). */
async function probeScreenDownload(raw: string, apiKey?: string): Promise<string> {
  const trimmed = raw.trim();
  if (!/^https:\/\/\S+$/.test(trimmed)) return "get_screen returned no download link";
  try {
    const headers: Record<string, string> = apiKey ? { "X-Goog-Api-Key": apiKey } : {};
    const res = await fetch(trimmed, { headers, signal: AbortSignal.timeout(20_000) });
    const text = await res.text().catch(() => "");
    if (!res.ok) return `HTTP ${res.status}${text ? ` ${text.slice(0, 70).replace(/\s+/g, " ")}` : ""}`;
    if (text.includes("accounts.google.com") || /<title[^>]*>\s*Sign in/i.test(text)) return "Stitch sign-in page";
    if (!text.trim()) return "empty response";
    return `not HTML (${(res.headers.get("content-type") || "no content-type").split(";")[0]})`;
  } catch (err) {
    return err instanceof Error ? `fetch failed: ${err.message.slice(0, 60)}` : "fetch failed";
  }
}

/** HTML from a Stitch file response: raw document, JSON dataString, or base64. */
function htmlFromFileBody(text: string): string {
  const t = text.trim();
  if (!t) return "";
  if (t.startsWith("{")) {
    try {
      const j = JSON.parse(t) as { dataString?: unknown; fileContentBase64?: unknown };
      if (typeof j.dataString === "string" && /<[a-z!]/i.test(j.dataString)) return j.dataString;
      if (typeof j.fileContentBase64 === "string") {
        const dec = Buffer.from(j.fileContentBase64, "base64").toString("utf8");
        if (/<[a-z!]/i.test(dec)) return dec;
      }
    } catch {
      /* not JSON — treat as a document below */
    }
  }
  return /<[a-z!]/i.test(t) ? t : "";
}

/** HTML download URL or document carried by a Stitch screen resource. */
function screenHtmlFromResource(raw: unknown): string {
  if (!raw || typeof raw !== "object") return "";
  const hc = (raw as { htmlCode?: Record<string, unknown> }).htmlCode;
  if (!hc || typeof hc !== "object") return "";
  if (typeof hc.downloadUrl === "string" && hc.downloadUrl.trim()) return hc.downloadUrl.trim();
  if (typeof hc.dataString === "string" && /<[a-z!]/i.test(hc.dataString)) return hc.dataString;
  if (typeof hc.fileContentBase64 === "string" && hc.fileContentBase64.trim()) {
    const dec = Buffer.from(hc.fileContentBase64, "base64").toString("utf8");
    if (/<[a-z!]/i.test(dec)) return dec;
  }
  return "";
}

/**
 * MCP get_screen with only the resource `name`. The SDK also sends the
 * deprecated projectId/screenId fields, and Stitch rejects requests for
 * canvas node screens (`node_...`) with INVALID_ARGUMENT when they are sent.
 */
async function fetchScreenViaMcpName(
  apiKey: string,
  stitchProjectId: string,
  screenId: string
): Promise<{ value: string; detail: string }> {
  const client = new StitchToolClient({ apiKey, timeout: 60_000 });
  try {
    const caller = client as unknown as {
      callTool: (name: string, args: Record<string, unknown>) => Promise<unknown>;
    };
    const raw = await caller.callTool("get_screen", {
      name: `projects/${stitchProjectId}/screens/${screenId}`,
    });
    const value = screenHtmlFromResource(raw);
    if (value) return { value, detail: "" };
    return { value: "", detail: "MCP get_screen by name gave no html" };
  } catch (err) {
    return {
      value: "",
      detail: `MCP get_screen by name failed: ${
        err instanceof Error ? err.message.slice(0, 80).replace(/\s+/g, " ") : "failed"
      }`,
    };
  } finally {
    await client.close().catch(() => {});
  }
}

/**
 * Find a working HTML download URL for another screen in the project, so the
 * failing screen's file can be requested with the same URL pattern.
 */
async function findTemplateDownloadUrl(
  apiKey: string,
  stitchProjectId: string,
  excludeScreenId: string
): Promise<{ url: string; screenId: string; fileRef: string } | null> {
  const headers = { "X-Goog-Api-Key": apiKey };
  const base = stitchRestBase();
  let ids: string[] = [];
  try {
    const res = await fetch(`${base}/v1/projects/${stitchProjectId}`, {
      headers,
      signal: AbortSignal.timeout(30_000),
    });
    if (res.ok) {
      const p = (await res.json().catch(() => null)) as { screenInstances?: unknown } | null;
      if (Array.isArray(p?.screenInstances)) {
        ids = canvasScreenIds(p.screenInstances as CanvasInstance[]);
      }
    }
  } catch {
    /* fall through to empty list */
  }
  const candidates = ids
    .filter((id) => id && id !== excludeScreenId)
    .sort((a, b) => Number(a.startsWith("node_")) - Number(b.startsWith("node_")));
  for (const id of candidates.slice(0, 4)) {
    let url = "";
    let fileRef = "";
    try {
      const res = await fetch(
        `${base}/v1/projects/${stitchProjectId}/screens/${encodeURIComponent(id)}`,
        { headers, signal: AbortSignal.timeout(30_000) }
      );
      if (res.ok) {
        const raw = (await res.json().catch(() => null)) as {
          htmlCode?: { downloadUrl?: unknown; name?: unknown };
        } | null;
        if (typeof raw?.htmlCode?.downloadUrl === "string" && /^https?:\/\//i.test(raw.htmlCode.downloadUrl)) {
          url = raw.htmlCode.downloadUrl;
        }
        if (typeof raw?.htmlCode?.name === "string") fileRef = raw.htmlCode.name;
      }
    } catch {
      /* try next candidate */
    }
    if (!url) {
      try {
        const mcp = await fetchScreenViaMcpName(apiKey, stitchProjectId, id);
        if (/^https?:\/\//i.test(mcp.value)) url = mcp.value;
      } catch {
        /* ignore */
      }
    }
    if (url) return { url, screenId: id, fileRef };
  }
  return null;
}

/**
 * Direct REST fallback for a screen's HTML: GET /v1/projects/{p}/screens/{s}.
 * Used when the SDK/MCP get_screen tool rejects the request (e.g.
 * INVALID_ARGUMENT for canvas node screens in a project). The screen's
 * htmlCode may be only a File reference (projects/{p}/files/{id}), so the
 * file is fetched directly: ?alt=media, then the file resource itself.
 * Returns a download URL or the HTML document in `value`.
 */
async function fetchScreenDownloadUrlRest(
  apiKey: string | undefined,
  stitchProjectId: string | undefined,
  screenId: string
): Promise<{ value: string; detail: string }> {
  if (!apiKey || !stitchProjectId || !screenId) {
    return { value: "", detail: "no screen id for REST fallback" };
  }
  const headers = { "X-Goog-Api-Key": apiKey };
  const clip = (v: unknown, n: number) => (typeof v === "string" ? v.slice(0, n) : String(typeof v));
  try {
    const res = await fetch(
      `${stitchRestBase()}/v1/projects/${stitchProjectId}/screens/${encodeURIComponent(screenId)}`,
      { headers, signal: AbortSignal.timeout(30_000) }
    );
    if (!res.ok) return { value: "", detail: `REST get screen HTTP ${res.status}` };
    const raw = (await res.json().catch(() => null)) as {
      htmlCode?: { downloadUrl?: unknown; name?: unknown; mimeType?: unknown };
      sourceUri?: unknown;
      screenType?: unknown;
      [k: string]: unknown;
    } | null;
    const direct = typeof raw?.htmlCode?.downloadUrl === "string" ? raw.htmlCode.downloadUrl.trim() : "";
    if (direct) return { value: direct, detail: "" };
    const fileRef =
      typeof raw?.htmlCode?.name === "string" ? raw.htmlCode.name.trim().replace(/^\/+/, "") : "";
    const notes: string[] = [];
    const short = (err: unknown) =>
      err instanceof Error ? err.message.slice(0, 50).replace(/\s+/g, " ") : "failed";
    // 0) MCP get_screen with only the resource name (no deprecated fields).
    const mcp = await fetchScreenViaMcpName(apiKey, stitchProjectId, screenId);
    if (mcp.value) return { value: mcp.value, detail: "" };
    if (mcp.detail) notes.push(mcp.detail);
    if (fileRef) {
      // 1) Media download of the HTML file.
      try {
        const m = await fetch(`${stitchRestBase()}/v1/${fileRef}?alt=media`, {
          headers,
          signal: AbortSignal.timeout(30_000),
        });
        if (m.ok) {
          const text = await m.text().catch(() => "");
          const html = htmlFromFileBody(text);
          if (html) return { value: html, detail: "" };
          notes.push(
            `media not html (${(m.headers.get("content-type") || "?").split(";")[0]}, ${text.length} chars)`
          );
        } else {
          const body = await m.text().catch(() => "");
          notes.push(
            `media HTTP ${m.status}${body ? ` ${body.slice(0, 90).replace(/\s+/g, " ")}` : ""}`
          );
        }
      } catch (err) {
        notes.push(`media ${short(err)}`);
      }
      // 2) File resource metadata (downloadUrl / base64 content).
      try {
        const f = await fetch(`${stitchRestBase()}/v1/${fileRef}`, {
          headers,
          signal: AbortSignal.timeout(30_000),
        });
        if (f.ok) {
          const body = await f.text().catch(() => "");
          const html = htmlFromFileBody(body);
          if (html) return { value: html, detail: "" };
          const m = /"downloadUrl"\s*:\s*"([^"]+)"/.exec(body);
          if (m) return { value: m[1].replace(/\\u003d/g, "=").replace(/\\/g, ""), detail: "" };
          notes.push(`file resource no html (${body.slice(0, 80).replace(/\s+/g, " ")})`);
        } else {
          const body = await f.text().catch(() => "");
          notes.push(
            `file HTTP ${f.status}${body ? ` ${body.slice(0, 90).replace(/\s+/g, " ")}` : ""}`
          );
        }
      } catch (err) {
        notes.push(`file ${short(err)}`);
      }
    } else {
      notes.push("no htmlCode file ref");
    }
    // 3) Copy the download URL pattern from another screen in the project.
    const tpl = await findTemplateDownloadUrl(apiKey, stitchProjectId, screenId);
    if (tpl) {
      const tryUrls: string[] = [];
      const addUrl = (u: string) => {
        if (u && !tryUrls.includes(u)) tryUrls.push(u);
      };
      if (tpl.screenId && tpl.url.includes(tpl.screenId)) {
        addUrl(tpl.url.split(tpl.screenId).join(screenId));
      }
      const tplFileId = tpl.fileRef.split("/").pop() || "";
      const failFileId = fileRef.split("/").pop() || "";
      if (tpl.fileRef && fileRef && tpl.url.includes(tpl.fileRef)) {
        addUrl(tpl.url.split(tpl.fileRef).join(fileRef));
      }
      if (tplFileId && failFileId && tpl.url.includes(tplFileId)) {
        addUrl(tpl.url.split(tplFileId).join(failFileId));
      }
      for (const u of tryUrls) {
        try {
          const r = await fetch(u, { headers, signal: AbortSignal.timeout(30_000) });
          if (r.ok) {
            const text = await r.text().catch(() => "");
            const html = htmlFromFileBody(text);
            if (html) return { value: html, detail: "" };
            notes.push(`template copy not html (${r.status}, ${text.length} chars)`);
          } else {
            notes.push(`template copy HTTP ${r.status}`);
          }
        } catch (err) {
          notes.push(`template copy ${short(err)}`);
        }
      }
      try {
        const u = new URL(tpl.url);
        notes.push(`template=${u.origin}${u.pathname}?${[...u.searchParams.keys()].join("+")}`);
      } catch {
        /* ignore */
      }
      if (tryUrls.length === 0) notes.push("template had no screen/file id to replace");
    }
    const detail = [
      `file=${clip(fileRef, 200) || "none"}`,
      `sourceUri=${clip(raw?.sourceUri, 120)}`,
      `screenType=${clip(raw?.screenType, 30)}`,
      ...notes,
    ].join("; ");
    return { value: "", detail: `REST screen HTML fallback failed (${detail})` };
  } catch (err) {
    return {
      value: "",
      detail: err instanceof Error ? `REST get screen failed: ${err.message.slice(0, 60)}` : "REST get screen failed",
    };
  }
}

/** Download every screen's HTML from an SDK project handle. */
async function downloadScreens(
  screens: Array<{ data?: unknown; getHtml: () => Promise<string> }>,
  indexOffset = 0,
  apiKey?: string,
  stitchProjectId?: string
): Promise<GeneratedScreen[]> {
  const out: GeneratedScreen[] = [];
  let downloadBlocked = false;
  let unresolved = 0;
  const failures: string[] = [];
  for (let i = 0; i < screens.length; i++) {
    const screen = screens[i];
    try {
      let html = "";
      let getScreenError = "";
      try {
        html = await screen.getHtml();
      } catch (err) {
        getScreenError = err instanceof Error ? err.message.slice(0, 100).replace(/\s+/g, " ") : "get_screen failed";
      }
      if (!html?.trim()) {
        // SDK get_screen failed or gave no link: try the REST screen resource.
        const rest = await fetchScreenDownloadUrlRest(apiKey, stitchProjectId, screenIdentity(screen));
        if (rest.value) {
          html = rest.value;
        } else {
          console.warn("[stitch] screen getHtml returned empty");
          unresolved += 1;
          failures.push(
            `${screenTitle(screen, "", indexOffset + i)}: ${getScreenError || "get_screen returned no download link"}${rest.detail ? ` (${rest.detail})` : ""}`
          );
          continue;
        }
      }
      // Known upstream behavior: API-key clients get redirected to the
      // Google sign-in page instead of the screen HTML.
      if (html.includes("accounts.google.com") || /<title[^>]*>\s*Sign in/i.test(html)) {
        downloadBlocked = true;
        failures.push(`${screenTitle(screen, "", indexOffset + i)}: Stitch sign-in page`);
        continue;
      }
      // getHtml() returns a download URL; the worker fetches it with the
      // API key and inlines the assets into one self-contained document.
      // That fetch is flaky (timeouts / 429). Retry, and NEVER store the
      // bare URL as screen HTML — one transient failure used to replace a
      // valid screen with the URL text on the next edit/import.
      let resolved = "";
      for (let attempt = 0; attempt < 3; attempt++) {
        resolved = await inlineHtmlAssets(html, apiKey);
        if (/<[a-z!]/i.test(resolved)) break;
        if (attempt < 2) await new Promise((r) => setTimeout(r, 1200 * (attempt + 1)));
      }
      if (!/<[a-z!]/i.test(resolved)) {
        console.warn("[stitch] screen html still a URL after retries:", html.slice(0, 120));
        unresolved += 1;
        failures.push(
          `${screenTitle(screen, "", indexOffset + i)}: ${await probeScreenDownload(html, apiKey)}`
        );
        continue;
      }
      out.push({
        filename: screenTitle(screen, resolved, indexOffset + i),
        html: addMissingImgAlt(resolved),
      });
    } catch (err) {
      console.warn("[stitch] screen html fetch failed:", err);
      unresolved += 1;
      failures.push(
        `${screenTitle(screen, "", indexOffset + i)}: ${
          err instanceof Error ? err.message.slice(0, 80).replace(/\s+/g, " ") : "fetch failed"
        }`
      );
    }
  }
  if (unresolved > 0) {
    // Abort instead of importing a partial batch: the caller keeps the
    // existing screens and the next retry/sync downloads the missing file.
    throw new Error(
      `STITCH_HTML_UNAVAILABLE: ${unresolved} screen file(s) could not be downloaded from Stitch. ${failures
        .slice(0, 3)
        .join("; ")}`
    );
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
  return screenRefId(s.id || s.name || "");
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

export type CanvasRetargetOutcome = {
  retargeted: number;
  collapsed: number;
  /** Instance count the canvas should have after the PATCH. */
  canvasInstances: number;
  verified: boolean;
};

/** Fields the Stitch Project PATCH accepts on a ScreenInstance. */
const SCREEN_INSTANCE_KEYS = [
  "id",
  "type",
  "sourceScreen",
  "sourceAsset",
  "label",
  "x",
  "y",
  "width",
  "height",
  "hidden",
  "isFavourite",
  "groupId",
  "groupName",
  "variantScreenInstance",
];

function compactScreenInstance(inst: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of SCREEN_INSTANCE_KEYS) {
    if (key in inst) out[key] = inst[key];
  }
  return out;
}

function stitchRestBase(): string {
  return (process.env.STITCH_API_BASE_URL || "https://stitch.googleapis.com").replace(/\/+$/, "");
}

/**
 * Read the project canvas (`screenInstances`) over REST. Needs the raw API
 * key: the SDK/MCP only exposes screens, not the canvas. Returns null when the
 * canvas can't be read (callers fall back to list_screens); never throws.
 */
async function readCanvasInstances(
  apiKey: string,
  stitchProjectId: string
): Promise<CanvasInstance[] | null> {
  const projectUrl = `${stitchRestBase()}/v1/projects/${stitchProjectId}`;
  try {
    const res = await fetch(projectUrl, { headers: { "X-Goog-Api-Key": apiKey } });
    if (!res.ok) {
      console.warn("[stitch] canvas read failed:", res.status);
      return null;
    }
    const project = (await res.json()) as { screenInstances?: unknown };
    return Array.isArray(project.screenInstances)
      ? (project.screenInstances as CanvasInstance[])
      : [];
  } catch (err) {
    console.warn("[stitch] canvas read error:", err);
    return null;
  }
}

function screenIdentity(s: StitchScreenLike | null | undefined): string {
  if (!s) return "";
  const raw = s as {
    screenId?: unknown;
    id?: unknown;
    data?: { id?: unknown; name?: unknown };
  };
  const candidates = [
    raw.screenId,
    raw.id,
    raw.data?.id,
    raw.data?.name,
  ];
  for (const c of candidates) {
    if (typeof c === "string" && c.trim()) {
      const id = screenRefId(c.trim());
      if (id) return id;
    }
  }
  return "";
}

type StitchProjectListing = {
  screens: () => Promise<StitchScreenLike[]>;
  getScreen?: (screenId: string) => Promise<StitchScreenLike>;
  screen?: (screenId: string) => StitchScreenLike;
};

/**
 * List EVERY screen that exists in the Stitch project, in canvas order.
 *
 * `list_screens` can lag/omit screens while the Stitch canvas
 * (`screenInstances`) already holds the full design (2026-12-25 LinguaTeach:
 * 7 screens on the canvas, list_screens returned none/only sign-in, so auto
 * import + Sync imported 1 and the rest were unreachable). The canvas is the
 * source of truth for which screens the design has; for any canvas screen the
 * list didn't include, fetch its handle with `get_screen` so its HTML can be
 * downloaded. Falls back to the listed screens when the canvas can't be read.
 */
async function collectAllProjectScreens(
  project: StitchProjectListing,
  apiKey: string,
  stitchProjectId: string
): Promise<{
  screens: StitchScreenLike[];
  canvasIds: string[];
  listedCount: number;
  addedFromCanvas: number;
}> {
  let listed: StitchScreenLike[] = [];
  try {
    listed = (await project.screens()) as StitchScreenLike[];
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    // "no screens yet" is an empty list, not a fatal read error; access /
    // link failures must still surface.
    if (isStitchLinkUnavailable(err) || !/no screens|not found|empty/i.test(message)) {
      throw err;
    }
  }
  const byId = new Map<string, StitchScreenLike>();
  for (const s of listed) {
    const id = screenIdentity(s);
    if (id && !byId.has(id)) byId.set(id, s);
  }

  const instances = await readCanvasInstances(apiKey, stitchProjectId);
  const canvasIds = instances ? canvasScreenIds(instances) : [];
  if (canvasIds.length === 0) {
    return { screens: listed, canvasIds: [], listedCount: listed.length, addedFromCanvas: 0 };
  }

  let addedFromCanvas = 0;
  for (const id of canvasIds) {
    if (byId.has(id)) continue;
    let handle: StitchScreenLike | null = null;
    try {
      if (typeof project.getScreen === "function") {
        handle = await project.getScreen(id);
      } else if (typeof project.screen === "function") {
        handle = project.screen(id);
      }
    } catch (err) {
      console.warn(
        `[stitch] get_screen failed for canvas screen ${id}:`,
        err instanceof Error ? err.message.slice(0, 160) : err
      );
    }
    if (handle) {
      byId.set(id, handle);
      addedFromCanvas += 1;
    }
  }

  const ordered: StitchScreenLike[] = [];
  for (const id of canvasIds) {
    const s = byId.get(id);
    if (s) ordered.push(s);
  }
  // Keep listed screens the canvas didn't reference (e.g. a very fresh
  // revision not placed on the canvas yet) after the canvas set, once each.
  for (const s of listed) {
    const id = screenIdentity(s);
    if (id && canvasIds.includes(id)) continue;
    if (!id || !ordered.some((o) => screenIdentity(o) === id)) ordered.push(s);
  }
  return {
    screens: ordered.length > 0 ? ordered : listed,
    canvasIds,
    listedCount: listed.length,
    addedFromCanvas,
  };
}

export type CanvasDedupeOutcome = {
  collapsed: number;
  canvas: number;
  ok: boolean;
  /** Screen titles that had duplicate canvas cards (reported to the user). */
  duplicates: string[];
};

/** PATCH the project canvas (full bodies first, compact known fields retry). */
async function patchCanvasInstances(
  apiKey: string,
  stitchProjectId: string,
  instances: CanvasInstance[]
): Promise<boolean> {
  const bodies = [instances, instances.map(compactScreenInstance)];
  for (let attempt = 0; attempt < bodies.length; attempt += 1) {
    if (attempt > 0 && JSON.stringify(bodies[attempt]) === JSON.stringify(bodies[0])) {
      break;
    }
    const res = await fetch(
      `${stitchRestBase()}/v1/projects/${stitchProjectId}?updateMask=screenInstances`,
      {
        method: "PATCH",
        headers: { "X-Goog-Api-Key": apiKey, "Content-Type": "application/json" },
        body: JSON.stringify({
          name: `projects/${stitchProjectId}`,
          screenInstances: bodies[attempt],
        }),
      }
    ).catch(() => null);
    if (res?.ok) return true;
    console.warn(
      `[stitch] canvas PATCH failed: status=${res?.status ?? "network"} body=${
        res ? (await res.text().catch(() => "")).slice(0, 200) : ""
      }`
    );
  }
  return false;
}

/**
 * Collapse duplicate-title canvas cards to ONE card per screen title, keeping
 * the preferred/newest revision, PATCH, then RE-READ and verify the duplicate
 * is really gone (a PATCH that reports 200 but leaves the old card is not a
 * collapse). Returns the duplicate titles even when the PATCH fails so the UI
 * can report what Stitch's canvas still holds.
 */
async function dedupeCanvasByTitles(
  apiKey: string,
  stitchProjectId: string,
  titlesById: Map<string, string>,
  preferIds?: Iterable<string>
): Promise<CanvasDedupeOutcome> {
  const before = await readCanvasInstances(apiKey, stitchProjectId);
  if (!before?.length) {
    return { collapsed: 0, canvas: before?.length ?? -1, ok: false, duplicates: [] };
  }
  const plan = planCanvasDedupe({ instances: before, titlesById, preferIds });
  const duplicates = plan.duplicates.map((d) => d.title);
  if (!plan.collapsed) {
    return { collapsed: 0, canvas: before.length, ok: true, duplicates: [] };
  }
  let canvasAfter = before.length;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const patched = await patchCanvasInstances(apiKey, stitchProjectId, plan.instances);
    if (!patched) {
      await new Promise((r) => setTimeout(r, 300));
      continue;
    }
    await new Promise((r) => setTimeout(r, 300 * (attempt + 1)));
    const after = await readCanvasInstances(apiKey, stitchProjectId);
    if (!after) continue;
    canvasAfter = after.length;
    if (after.length === plan.instances.length) {
      const residual = planCanvasDedupe({ instances: after, titlesById, preferIds });
      if (residual.collapsed === 0) {
        console.info(
          `[stitch] canvas dedupe verified: collapsed=${plan.collapsed} canvas=${after.length} duplicates=${duplicates.join(", ")}`
        );
        return {
          collapsed: plan.collapsed,
          canvas: after.length,
          ok: true,
          duplicates,
        };
      }
    }
  }
  console.warn(
    `[stitch] canvas dedupe NOT verified: wanted ${plan.instances.length} cards (collapsed ${plan.collapsed}), canvas still ${canvasAfter}; duplicates=${duplicates.join(", ")}`
  );
  return { collapsed: 0, canvas: canvasAfter, ok: false, duplicates };
}

/** Collapse duplicate-title canvas screens (keep newest) on every sync. */
async function collapseCanvasDuplicates(
  apiKey: string,
  stitchProjectId: string,
  screens: StitchScreenSummary[],
  preferIds?: Iterable<string>
): Promise<CanvasDedupeOutcome> {
  const instances = await readCanvasInstances(apiKey, stitchProjectId);
  if (!instances?.length) {
    return { collapsed: 0, canvas: instances?.length ?? -1, ok: false, duplicates: [] };
  }
  const { titlesById } = pickCanonicalScreenIds({ instances, screens });
  return dedupeCanvasByTitles(apiKey, stitchProjectId, titlesById, preferIds);
}

/**
 * Put edited screens into the project IN PLACE and collapse duplicates.
 *
 * Verified live: `edit_screens` (API-key auth) creates edited revision screens
 * and returns them, but the project canvas (`screenInstances`) keeps pointing
 * at the originals — the Stitch app reports "N screens created" while the
 * project still shows the old screens. Re-sending fixes then edits the copies
 * again and the canvas piles up duplicates (12 instances for 7 design
 * screens). The REST API allows PATCHing `screenInstances` with an API key, so
 * the canvas is retargeted at the revision screens with duplicate instances of
 * an edited screen collapsed onto one (planCanvasRetarget). The PATCH is
 * retried once with only the known ScreenInstance fields when the API rejects
 * extra response fields, and the canvas is RE-READ afterwards: only a canvas
 * with the planned instance count and the planned number of revision-pointed
 * instances counts as verified.
 */
async function retargetCanvasToRevisions(
  apiKey: string,
  stitchProjectId: string,
  selectedIds: string[],
  titlesById: Map<string, string>,
  revisions: RawEditScreen[]
): Promise<CanvasRetargetOutcome> {
  const nothing: CanvasRetargetOutcome = {
    retargeted: 0,
    collapsed: 0,
    canvasInstances: 0,
    verified: false,
  };

  const instances = await readCanvasInstances(apiKey, stitchProjectId);
  if (!instances || instances.length === 0) return nothing;

  // Edited revisions may have been minted onto the canvas as NEW cards with
  // their own ids; teach the title map their titles so duplicate collapsing
  // can see original + revision as the SAME screen name.
  const revIds = revisions.map((r) => rawScreenId(r)).filter(Boolean);
  for (const r of revisions) {
    const id = rawScreenId(r);
    if (id && r.title && !titlesById.get(id)) titlesById.set(id, r.title);
  }

  const plan = planCanvasRetarget({
    projectId: stitchProjectId,
    instances,
    selectedIds,
    titlesById,
    revisions: revisions as StitchScreenSummary[],
  });
  if (plan.retargeted === 0) return nothing;

  const patched = await patchCanvasInstances(apiKey, stitchProjectId, plan.instances);
  const outcome: CanvasRetargetOutcome = {
    retargeted: plan.retargeted,
    collapsed: plan.collapsed,
    canvasInstances: plan.instances.length,
    verified: false,
  };
  if (!patched) return { ...outcome, retargeted: 0 };

  const verifyNow = async (): Promise<number | null> => {
    for (let i = 0; i < 4; i += 1) {
      if (i) await new Promise((r) => setTimeout(r, 900 * i));
      const after = await readCanvasInstances(apiKey, stitchProjectId);
      if (!after) continue;
      if (
        isCanvasRetargetApplied({
          projectId: stitchProjectId,
          after,
          expectedInstances: plan.instances.length,
          targetRevisionIds: plan.revisionIds,
          retargeted: plan.retargeted,
        })
      ) {
        return after.length;
      }
    }
    return null;
  };

  // Verify on a FRESH canvas read: the PATCH must have left exactly the
  // planned instances (duplicates collapsed) with exactly the planned number
  // pointing at revision screens.
  let verifiedCount = await verifyNow();
  // A minted revision card can arrive as an EXTRA canvas card instead of the
  // retarget taking: collapse duplicate titles onto the edited revision ids
  // and verify again (no new card left behind).
  const dedupe = await dedupeCanvasByTitles(
    apiKey,
    stitchProjectId,
    titlesById,
    revIds
  );
  if (verifiedCount === null && dedupe.collapsed > 0) {
    verifiedCount = await verifyNow();
  }
  if (verifiedCount === null && dedupe.ok) {
    const after = await readCanvasInstances(apiKey, stitchProjectId);
    if (
      after &&
      after.length === plan.instances.length &&
      isCanvasRetargetApplied({
        projectId: stitchProjectId,
        after,
        expectedInstances: plan.instances.length,
        targetRevisionIds: plan.revisionIds,
        retargeted: plan.retargeted,
      })
    ) {
      verifiedCount = after.length;
    }
  }
  const dedupeFailed = dedupe.duplicates.length > 0 && dedupe.collapsed === 0;
  const verified = verifiedCount !== null && !dedupeFailed;
  const totalCollapsed = plan.collapsed + dedupe.collapsed;
  if (verified) {
    console.info(
      `[stitch] canvas retarget verified: ${plan.retargeted} screen(s) on revision screens, ${totalCollapsed} duplicate instance(s) collapsed, canvas now ${verifiedCount}`
    );
  } else {
    console.warn(
      `[stitch] canvas retarget not verified: wanted ${plan.retargeted} of ${plan.instances.length} instance(s) on revisions (was ${instances.length} before), duplicate cards=${dedupe.duplicates.join(", ") || "none"}, canvas re-read did not match`
    );
  }
  return {
    ...outcome,
    collapsed: totalCollapsed,
    canvasInstances: verifiedCount ?? outcome.canvasInstances,
    verified,
  };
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
  project: {
    screens: () => Promise<StitchScreenLike[]>;
    getScreen?: (screenId: string) => Promise<StitchScreenLike>;
    screen?: (screenId: string) => StitchScreenLike;
  },
  stitchProjectId: string,
  promptText: string,
  deviceType: "MOBILE" | "DESKTOP"
): Promise<{ screens: StitchScreenLike[]; canvasRetained: boolean }> {
  let existing: StitchScreenLike[] = [];
  try {
    existing = await collectAllProjectScreens(project, apiKey, stitchProjectId).then(
      (r) => r.screens
    );
  } catch (err) {
    if (isStitchLinkUnavailable(err)) throw StitchLinkUnavailableError.from(err);
    throw new Error(
      `Could not read the Stitch project's screens before editing: ${
        err instanceof Error ? err.message : String(err)
      }`
    );
  }
  // Pick ONE screen per distinct title in canvas order: leftover duplicate
  // copies (same title, different screen ids) must not be re-edited or turned
  // into more revisions — the canvas retarget collapses them instead. Without
  // a readable canvas, the listed screens are deduped by title.
  const canvas = await readCanvasInstances(apiKey, stitchProjectId);
  const screens: StitchScreenSummary[] = existing.map((s) => {
    const data = s.data as { id?: unknown; name?: unknown; title?: unknown } | undefined;
    return {
      id:
        s.screenId ||
        s.id ||
        (typeof data?.id === "string" ? data.id : "") ||
        (typeof data?.name === "string" ? data.name : ""),
      name: typeof data?.name === "string" ? data.name : undefined,
      title: typeof data?.title === "string" ? data.title : undefined,
    };
  });
  console.info(
    `[stitch] edit check project=${stitchProjectId} listed=${existing.length} canvas=${
      canvas === null ? "unreadable" : canvas.length
    } screenIds=${screens.filter((s) => screenRefId(s.id || s.name)).length}`
  );
  const { selectedIds: ids, titlesById } = pickCanonicalScreenIds({
    instances: canvas ?? [],
    screens,
  });
  if (ids.length === 0) {
    throw new Error(
      "STITCH_NO_SCREENS_TO_EDIT: This Stitch project has no screens yet — run Send to Stitch (auto) once to generate the design, then send fixes."
    );
  }
  if (existing.length > ids.length || (canvas && canvas.length > ids.length)) {
    console.info(
      `[stitch] editing ${ids.length} screen(s) of ${existing.length} listed` +
        (canvas ? ` / ${canvas.length} canvas instance(s)` : "") +
        " — duplicate copies collapse on retarget"
    );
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
    return { screens: listed, canvasRetained: true };
  }
  // The API returns the edited screens as NEW revision screens. Retarget the
  // project canvas at them so the edit shows up IN PLACE (no new screens
  // piling up in the Stitch project) AND VERIFY the canvas took the change —
  // when it didn't, Stitch still serves the OLD screens on the next sync, so
  // the edited revisions must be returned directly for import.
  const revisions = editRevisionScreens(editRaw, ids);
  if (revisions.length > 0) {
    let outcome: CanvasRetargetOutcome = {
      retargeted: 0,
      collapsed: 0,
      canvasInstances: 0,
      verified: false,
    };
    try {
      outcome = await retargetCanvasToRevisions(
        apiKey,
        stitchProjectId,
        ids,
        titlesById,
        revisions
      );
    } catch (err) {
      console.warn("[stitch] canvas retarget error:", err);
    }
    if (outcome.retargeted === 0) {
      console.warn(
        "[stitch] edit_screens returned revision screens but the project canvas was not retargeted — Stitch still shows the old screens; importing the edited revisions anyway"
      );
    } else if (!outcome.verified) {
      console.warn(
        `[stitch] canvas retarget did not verify (${outcome.retargeted} revision screen(s), ${outcome.collapsed} duplicate(s) collapsed) — importing the edited revisions anyway`
      );
    }
    if (outcome.verified) {
      try {
        const fresh = (await collectAllProjectScreens(project, apiKey, stitchProjectId).then(
          (r) => r.screens
        )) as StitchScreenLike[];
        const revIds = revisions.map((r) => rawScreenId(r)).filter(Boolean);
        const revSet = new Set(revIds);
        const hasRevision = fresh.some((s) =>
          revSet.has(screenRefId(s.screenId || s.id || ""))
        );
        if (hasRevision && fresh.length <= outcome.canvasInstances) {
          // Exactly one screen per title, preferring the minted revisions:
          // the edited Paywall (not the original duplicate) is what gets
          // imported/merged locally.
          const keepIds = new Set(
            pickNewestScreenIds({
              screens: fresh.map((s) => {
                const data = s.data as
                  | { id?: unknown; name?: unknown; title?: unknown }
                  | undefined;
                return {
                  id:
                    s.screenId ||
                    s.id ||
                    (typeof data?.id === "string" ? data.id : "") ||
                    (typeof data?.name === "string" ? data.name : ""),
                  name: typeof data?.name === "string" ? data.name : undefined,
                  title: typeof data?.title === "string" ? data.title : undefined,
                };
              }),
              preferIds: revIds,
            })
          );
          const canonical = fresh.filter((s) => keepIds.has(screenIdentity(s)));
          if (canonical.length > 0 && canonical.length <= outcome.canvasInstances) {
            return { screens: canonical, canvasRetained: true };
          }
          return { screens: fresh, canvasRetained: true };
        }
      } catch {
        /* fall through to the revision handles below */
      }
    }
    // Canvas not retargeted / not serving the revisions: return the revision
    // screens directly so the app still imports the EDITED design instead of
    // the untouched originals.
    return {
      screens: revisions.map((r) => ({
        data: r,
        screenId: rawScreenId(r),
        getHtml: async () => r.htmlCode?.downloadUrl ?? "",
      })) as StitchScreenLike[],
      canvasRetained: outcome.verified,
    };
  }
  try {
    const fresh = (await collectAllProjectScreens(project, apiKey, stitchProjectId).then(
      (r) => r.screens
    )) as StitchScreenLike[];
    return { screens: fresh.length > 0 ? fresh : existing, canvasRetained: true };
  } catch {
    // The edit went through; re-listing failed — fall back to the pre-edit
    // handles so the caller still downloads the (now edited) screens.
    return { screens: existing, canvasRetained: true };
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
): Promise<{
  stitchProjectId: string;
  screens: GeneratedScreen[];
  /** Edit runs only: false when the Stitch canvas still shows the OLD screens. */
  canvasRetained?: boolean;
}> {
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
      getScreen?: (screenId: string) => Promise<StitchScreen>;
      screen?: (screenId: string) => StitchScreen;
    },
    stitchProjectId: string
  ): Promise<StitchScreen[]> => {
    const listing = project as unknown as StitchProjectListing;
    const collect = async (): Promise<StitchScreen[]> => {
      try {
        return (await collectAllProjectScreens(listing, apiKey, stitchProjectId))
          .screens as StitchScreen[];
      } catch (err) {
        console.warn(
          "[stitch] project screen listing failed:",
          err instanceof Error ? err.message.slice(0, 180) : err
        );
        return [];
      }
    };
    // One handle per raw screen found in the generation response. getHtml()
    // returns a signed download URL: the one in the response when present,
    // else a fresh get_screen lookup. It NEVER returns an empty string.
    const handleFor = (raw: StitchRawScreen): StitchScreen => {
      const sid = stitchRawScreenId(raw) || rawScreenId(raw);
      let cached =
        typeof raw.htmlCode?.downloadUrl === "string" ? raw.htmlCode.downloadUrl.trim() : "";
      return {
        data: { ...raw, projectId: stitchProjectId },
        ...(sid ? { screenId: sid } : {}),
        getHtml: async () => {
          if (cached && /^https?:\/\//i.test(cached)) return cached;
          if (sid) {
            try {
              const fresh = (await client.callTool("get_screen", {
                projectId: stitchProjectId,
                screenId: sid,
                name: `projects/${stitchProjectId}/screens/${sid}`,
              })) as RawEditScreen;
              const url =
                typeof fresh?.htmlCode?.downloadUrl === "string"
                  ? fresh.htmlCode.downloadUrl.trim()
                  : "";
              if (url) {
                cached = url;
                return url;
              }
            } catch (err) {
              console.warn(
                `[stitch] get_screen failed for ${sid}:`,
                err instanceof Error ? err.message.slice(0, 160) : err
              );
            }
          }
          throw new Error(
            `STITCH_SCREEN_HTML_MISSING: no HTML download URL for screen ${sid || "(no id)"}`
          );
        },
      } as StitchScreen;
    };
    try {
      // Direct callTool: the SDK projection drops screens after the first.
      const raw = (await client.callTool("generate_screen_from_text", {
        projectId: stitchProjectId,
        prompt: args.promptText,
        deviceType: args.deviceType,
      })) as unknown;
      const found = extractStitchOutputScreens(raw);
      const generated = found.map(handleFor);
      const listed = await collect();
      const seen = new Set<string>();
      const merged: StitchScreen[] = [];
      for (const handle of [...generated, ...listed]) {
        const id = screenIdentity(handle as StitchScreenLike);
        if (id) {
          if (seen.has(id)) continue;
          seen.add(id);
        }
        merged.push(handle);
      }
      if (merged.length === 0) {
        throw new Error(
          `Incomplete API response from generate_screen_from_text: no screen in outputComponents (${describeStitchOutputShape(raw)})`
        );
      }
      return merged;
    } catch (genErr) {
      // A timeout here does NOT mean Stitch failed: generation often
      // completes server-side after our client gives up (verified live —
      // screens visible in Stitch, app got MCP -32001). Recover by
      // listing the project's screens on a fresh client and importing
      // whatever exists.
      console.warn("[stitch] generate call failed, trying recovery list:", genErr);
      const listed = await collect();
      let recovered: StitchScreen[] = [];
      if (listed.length === 0) {
        const recoveryClient = new StitchToolClient({ apiKey, timeout: 60_000 });
        const recovery = new Stitch(recoveryClient);
        try {
          const projectArg = recovery.project(
            stitchProjectId
          ) as unknown as StitchProjectListing;
          recovered = (
            await collectAllProjectScreens(projectArg, apiKey, stitchProjectId)
          ).screens as StitchScreen[];
        } catch {
          recovered = [];
        } finally {
          await recoveryClient.close().catch(() => {});
        }
      }
      const all = listed.length > 0 ? listed : recovered;
      if (all.length === 0) throw genErr;
      return all;
    }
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
          getScreen?: (screenId: string) => Promise<StitchScreenLike>;
          screen?: (screenId: string) => StitchScreenLike;
        };
        // Revisions EDIT the existing screens (edit_screens). A base or
        // "Send to Stitch (auto)" run generates the first design.
        if (args.edit) {
          const edited = await editExistingScreens(
            client,
            apiKey,
            project,
            args.stitchProjectId,
            args.promptText,
            args.deviceType
          );
          return {
            stitchProjectId: args.stitchProjectId,
            screens: await downloadScreens(edited.screens, 0, apiKey, args.stitchProjectId),
            canvasRetained: edited.canvasRetained,
          };
        }
        const screens = (await runOn(project as never, args.stitchProjectId)) as StitchScreenLike[];
        return {
          stitchProjectId: args.stitchProjectId,
          screens: await downloadScreens(screens, 0, apiKey, args.stitchProjectId),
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
    return { stitchProjectId, screens: await downloadScreens(screens, 0, apiKey, stitchProjectId) };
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
    const project = sdk.project(stitchProjectId) as unknown as StitchProjectListing;
    const collected = await collectAllProjectScreens(project, apiKey, stitchProjectId);
    const screens = collected.screens;
    if (screens.length === 0) {
      throw new Error("That Stitch project has no screens yet — generate the design there first, then import.");
    }
    return await downloadScreens(screens, 0, apiKey, stitchProjectId);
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
 *
 * Existing rows are MERGED per filename (decideScreenMerge): the incoming
 * Stitch screen replaces the local row only when it lints at least as well
 * (or the local row is an incomplete/legacy slice that needs healing). A
 * better local screen — e.g. the edited revisions imported after "Send lint
 * fixes to Stitch" — is kept, so a sync ("Check if applied") can never write
 * the older Stitch screens back over the improved ones.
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
  /** Screens where the local copy scored better than Stitch's and was kept. */
  kept: number;
  skipped: number;
  totalChars: number;
  canvasDedupe: CanvasDedupeOutcome;
}> {
  const apiKey = await getStitchKey(userId);
  if (!apiKey) throw new StitchNotConnectedError();

  const client = new StitchToolClient({ apiKey, timeout: 120_000 });
  try {
    const sdk = new Stitch(client);
    const project = sdk.project(stitchProjectId) as unknown as StitchProjectListing;
    const collected = await collectAllProjectScreens(project, apiKey, stitchProjectId);
    const screens = collected.screens;
    console.info(
      `[stitch] import project=${stitchProjectId} listed=${collected.listedCount} canvas=${collected.canvasIds.length} addedFromCanvas=${collected.addedFromCanvas} total=${screens.length}`
    );
    if (screens.length === 0) {
      throw new Error("That Stitch project has no screens yet — generate the design there first, then import.");
    }
    const summaries: StitchScreenSummary[] = screens.map((s) => {
      const data = (s as { data?: { id?: unknown; name?: unknown; title?: unknown } }).data;
      const raw = s as { screenId?: string; id?: string };
      return {
        id: raw.screenId || raw.id || (typeof data?.id === "string" ? data.id : "") || (typeof data?.name === "string" ? data.name : ""),
        name: typeof data?.name === "string" ? data.name : undefined,
        title: typeof data?.title === "string" ? data.title : undefined,
      };
    });
    let canvasDedupe: CanvasDedupeOutcome = {
      collapsed: 0,
      canvas: -1,
      ok: false,
      duplicates: [],
    };

    // Filenames are derived from the screen's title, which Stitch returns
    // in the list response — no HTML download needed to know the name.
    // Keep original indices so a generated "screen-3.html" name does not
    // shift when earlier screens are skipped.
    const foundRows = await prisma.upload.findMany({
      where: { projectId: appProjectId, type: "html" },
      orderBy: { createdAt: "desc" },
      select: { id: true, filename: true, content: true, contentRef: true },
    });
    // Shared-blob refs (duplicated projects): hydrate so the broken-row
    // check below sees the real content.
    const existingRows = await resolveUploadContents(foundRows);
    // Newest row wins when legacy imports left the same filename twice.
    const existingByFilename = new Map<string, { id: string; content: string }>();
    for (const u of existingRows) {
      if (existingByFilename.has(u.filename)) continue;
      existingByFilename.set(u.filename, { id: u.id, content: u.content ?? "" });
    }
    const have = new Set(existingByFilename.keys());
    // Rows stored by an old 60k/2MB slice have no body (or no closing tags) —
    // heal them. `force` (manual Sync / "Check if applied") re-downloads every
    // screen so worker fixes and applied edits can reach existing rows; the
    // per-file merge below decides whether the incoming screen is better.
    const broken = new Set(
      existingRows
        .filter((u) => isIncompleteScreenHtml(u.content ?? ""))
        .map((u) => u.filename)
    );

    // Group screens by filename. Same-title cards are DUPLICATE REVISIONS
    // (e.g. Subscription Paywall original + updated): download every
    // candidate, pick the newest revision, import only that copy, and tell
    // the canvas collapse which revision id to keep.
    const groups = new Map<
      string,
      Array<{ s: StitchScreenLike; i: number; filename: string }>
    >();
    screens.forEach((s, i) => {
      const filename = screenTitle(s, "", i);
      const hasTitle = !!filename && !/^screen-\d+\.html$/.test(filename);
      const key = hasTitle ? filename : `idx-${i}`;
      const list = groups.get(key) ?? [];
      list.push({ s, i, filename });
      groups.set(key, list);
    });
    const pending: Array<{
      s: StitchScreenLike;
      i: number;
      filename: string;
      duplicateGroup: boolean;
    }> = [];
    for (const [key, group] of groups) {
      if (group.length > 1) {
        for (const g of group) pending.push({ ...g, duplicateGroup: true });
        continue;
      }
      const g = group[0];
      const hasTitle = !key.startsWith("idx-");
      if (
        opts.force ||
        !hasTitle ||
        !have.has(g.filename) ||
        broken.has(g.filename)
      ) {
        pending.push({ ...g, duplicateGroup: false });
      }
    }

    const batchId = `stitch-${stitchProjectId}`;
    const created: Array<{ id: string; filename: string }> = [];
    const preferredIds = new Set<string>();
    let updated = 0;
    let kept = 0;
    let totalChars = 0;
    if (pending.length > 0) {
      type Downloaded = {
        filename: string;
        html: string;
        screen: StitchScreenLike;
        index: number;
        duplicateGroup: boolean;
      };
      const downloaded: Downloaded[] = [];
      for (const p of pending) {
        const out = await downloadScreens([p.s as never], p.i, apiKey, stitchProjectId);
        for (const g of out) {
          downloaded.push({
            filename: g.filename,
            html: g.html,
            screen: p.s,
            index: p.i,
            duplicateGroup: p.duplicateGroup,
          });
        }
      }
      totalChars = downloaded.reduce((n, s) => n + s.html.length, 0);

      const buckets = new Map<string, Downloaded[]>();
      for (const d of downloaded) {
        const list = buckets.get(d.filename) ?? [];
        list.push(d);
        buckets.set(d.filename, list);
      }
      for (const [filename, list] of buckets) {
        let chosen = list[0];
        if (list.length > 1) {
          const best = chooseNewestDuplicate(
            list.map((d) => ({ id: screenIdentity(d.screen), content: d.html })),
            existingByFilename.get(filename)?.content
          );
          chosen = list[Math.max(0, best)];
        }
        const chosenId = screenIdentity(chosen.screen);
        if (list.length > 1 && chosenId) preferredIds.add(chosenId);
        const content = trimHtmlForStorage(chosen.html, 2_000_000);
        const existing = existingByFilename.get(filename);
        if (existing) {
          const decision = decideScreenMerge({
            filename,
            existingContent: existing.content,
            incomingContent: content,
          });
          if (decision.choice === "keep") {
            kept += 1;
            continue;
          }
          if (decision.choice === "same") continue;
          // Incoming wins (brings fixes, or restores a truncated row). This
          // row owns its content now — drop any shared ref.
          await prisma.upload.update({
            where: { id: existing.id },
            data: { content, contentRef: null },
          });
          existing.content = content;
          updated += 1;
          continue;
        }
        const row = await prisma.upload.create({
          data: {
            projectId: appProjectId,
            type: "html",
            filename,
            path: `uploads/${appProjectId}/${filename}`,
            content,
            batchId,
          },
          select: { id: true, filename: true },
        });
        created.push(row);
        existingByFilename.set(filename, { id: row.id, content });
      }
    }
    // Collapse duplicate-title cards in Stitch's canvas, keeping the chosen
    // newest revision (verified by re-read; reports duplicate titles even if
    // the canvas PATCH cannot be verified).
    canvasDedupe = await collapseCanvasDuplicates(
      apiKey,
      stitchProjectId,
      summaries,
      preferredIds
    ).catch(() => ({ collapsed: 0, canvas: -2, ok: false, duplicates: [] }));
    return {
      batchId,
      created,
      updated,
      kept,
      skipped: screens.length - created.length,
      canvasDedupe,
      totalChars,
    };
  } finally {
    await client.close().catch(() => {});
  }
}
