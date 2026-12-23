/**
 * Design worker: turns a raw Stitch HTML export into a self-contained
 * document the app can actually render. Stitch HTML references external
 * stylesheets and images by URL; stored as-is, the preview shows an
 * unstyled skeleton. The worker downloads those assets (SSRF-guarded,
 * size/timeout capped) and inlines them as <style> blocks and data URIs.
 * Scripts are left untouched — the preview iframe is sandboxed, and the
 * Tailwind CDN script Stitch exports rely on needs it to compile classes.
 *
 * Processed documents carry WORKER_MARKER so re-processing is a no-op.
 * Applied at import time (uploads route, Stitch API import) and lazily
 * on preview fetch for older uploads.
 */

export const WORKER_MARKER = "<!--design-worker:assets-inlined-->";

const CSS_MAX_BYTES = 500_000;
const IMG_MAX_BYTES = 2_000_000;
const FETCH_TIMEOUT_MS = 8_000;

export function isBlockedHost(hostname: string): boolean {
  const h = hostname.toLowerCase();
  return (
    h === "localhost" ||
    h.endsWith(".local") ||
    h.endsWith(".internal") ||
    h === "::1" ||
    h.startsWith("127.") ||
    h.startsWith("10.") ||
    h.startsWith("192.168.") ||
    h.startsWith("169.254.") ||
    h.startsWith("0.") ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(h) ||
    h.startsWith("fc") ||
    h.startsWith("fd")
  );
}

type Fetched = { bytes: Buffer; mime: string };

async function fetchLimited(rawUrl: string, maxBytes: number): Promise<Fetched | null> {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return null;
  }
  // HTTPS only: Stitch/CDN assets are HTTPS, and this keeps the worker
  // from ever being pointed at plain-HTTP internal services.
  if (url.protocol !== "https:" || isBlockedHost(url.hostname)) return null;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
    if (!res.ok) return null;
    const declared = Number(res.headers.get("content-length") || 0);
    if (declared > maxBytes) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.byteLength > maxBytes) return null;
    const mime = (res.headers.get("content-type") || "").split(";")[0].trim() || "application/octet-stream";
    return { bytes: buf, mime };
  } catch {
    return null;
  }
}

function guessMime(url: string, fetchedMime: string): string {
  if (fetchedMime && fetchedMime !== "application/octet-stream") return fetchedMime;
  const ext = url.toLowerCase().split("?")[0].split(".").pop() ?? "";
  switch (ext) {
    case "png": return "image/png";
    case "jpg":
    case "jpeg": return "image/jpeg";
    case "gif": return "image/gif";
    case "webp": return "image/webp";
    case "svg": return "image/svg+xml";
    case "woff": return "font/woff";
    case "woff2": return "font/woff2";
    default: return fetchedMime || "application/octet-stream";
  }
}

/** Inline url(...) references inside a CSS text as data URIs. Font files
 *  stay as URLs: the app's CSP allows fonts.gstatic.com, and base64
 *  fonts are huge (they were what got pruned, blanking the icons). */
async function inlineCssUrls(css: string, cache: Map<string, Fetched | null>): Promise<string> {
  const urls = new Set<string>();
  for (const m of css.matchAll(/url\((['"]?)(https:\/\/[^'")]+)\1\)/gi)) urls.add(m[2]);
  for (const u of urls) {
    if (/\.(woff2?|ttf|otf|eot)(\?|#|$)/i.test(u)) continue;
    if (!cache.has(u)) cache.set(u, await fetchLimited(u, IMG_MAX_BYTES));
    const hit = cache.get(u);
    if (!hit) continue;
    const dataUri = `data:${guessMime(u, hit.mime)};base64,${hit.bytes.toString("base64")}`;
    css = css.split(u).join(dataUri);
  }
  return css;
}

/**
 * Stitch's screen API returns a DOWNLOAD URL for the HTML, not the HTML
 * itself. Stored as-is that URL is what the app ends up "previewing".
 * If the content is a bare URL, fetch it and return the real document.
 * Any failure returns the original text so nothing is lost.
 */
export async function resolveHtmlContent(raw: string, apiKey?: string): Promise<string> {
  const trimmed = raw.trim();
  if (!/^https:\/\/\S+$/.test(trimmed)) return raw;
  try {
    const headers: Record<string, string> = apiKey ? { "X-Goog-Api-Key": apiKey } : {};
    const res = await fetch(trimmed, { headers, signal: AbortSignal.timeout(20_000) });
    if (!res.ok) return raw;
    const text = await res.text();
    // Stitch file endpoints answer JSON: { dataString: "<!DOCTYPE html>…" }
    try {
      const json = JSON.parse(text) as { dataString?: unknown };
      if (typeof json.dataString === "string" && /<[a-z!]/i.test(json.dataString)) {
        return json.dataString;
      }
    } catch {
      /* not JSON — maybe plain HTML below */
    }
    if (!/<[a-z!]/i.test(text)) return raw;
    return text;
  } catch {
    return raw;
  }
}

/**
 * Drop oversized inline data URIs (Stitch embeds whole font files as
 * base64 — 18MB of a 20MB document). Without this, storage trimming cuts
 * the document before the <body> and the preview is blank. Removing a
 * font or image only loses that asset; layout stays and the browser
 * falls back to system fonts.
 */
export function pruneOversizedDataUris(html: string, maxUriLength = 150_000): string {
  if (!html.includes("data:")) return html;
  return html.replace(/data:[a-z0-9.+/-]+;base64,[A-Za-z0-9+/=]+/gi, (m) =>
    m.length > maxUriLength ? "" : m
  );
}

/**
 * Trim an oversized document without leaving broken markup: cut back to
 * the last complete tag, then close body/html. Used before storing a
 * screen we could not fit whole (keeps the preview valid).
 */
export function trimHtmlForStorage(html: string, max: number): string {
  if (html.length <= max) return html;
  let cut = html.slice(0, max);
  const lastTagEnd = cut.lastIndexOf(">");
  if (lastTagEnd > max * 0.5) cut = cut.slice(0, lastTagEnd + 1);
  return `${cut}\n<!--truncated-->${cut.includes("</body>") ? "" : "</body></html>"}`;
}
/**
 * Inline external stylesheets and images in an HTML document so it
 * renders standalone. Never throws — on any failure the asset reference
 * is left as-is and the original document is returned.
 */
export async function inlineHtmlAssets(html: string, apiKey?: string): Promise<string> {
  if (!html) return html;
  if (html.includes(WORKER_MARKER)) return html.replace(/<img\b(?![^>]*\balt\s*=)[^>]*>/gi, m => m.replace(/\/?>$/, a => ` alt=""${a}`));
  const resolved = await resolveHtmlContent(html, apiKey);
  // Still a bare URL (fetch failed / blocked): return unchanged and do NOT
  // mark it, so the backfill can retry once Stitch serves the file.
  if (!/<[a-z!]/i.test(resolved)) return html;
  try {
    let out = resolved;
    const cache = new Map<string, Fetched | null>();

    // 1) Stylesheets: <link rel="stylesheet" href="https://…"> → <style>…</style>
    const linkRe = /<link\b[^>]*>/gi;
    const links = [...out.matchAll(linkRe)].map((m) => m[0]);
    for (const tag of links) {
      if (!/rel\s*=\s*["']?stylesheet/i.test(tag)) continue;
      const href = tag.match(/href\s*=\s*["']([^"']+)["']/i)?.[1];
      if (!href || !href.startsWith("https://")) continue;
      if (!cache.has(href)) cache.set(href, await fetchLimited(href, CSS_MAX_BYTES));
      const hit = cache.get(href);
      if (!hit) continue;
      let css = hit.bytes.toString("utf8");
      css = await inlineCssUrls(css, cache);
      css = css.replace(/<\/style/gi, "<\\/style");
      out = out.split(tag).join(`<style>${css}</style>`);
    }

    // 2) Images: <img src="https://…"> → data URI
    const imgSrcs = new Set<string>();
    for (const m of out.matchAll(/<img\b[^>]*\ssrc\s*=\s*["']([^"']+)["']/gi)) imgSrcs.add(m[1]);
    for (const src of imgSrcs) {
      if (!src.startsWith("https://")) continue;
      if (!cache.has(src)) cache.set(src, await fetchLimited(src, IMG_MAX_BYTES));
      const hit = cache.get(src);
      if (!hit) continue;
      const dataUri = `data:${guessMime(src, hit.mime)};base64,${hit.bytes.toString("base64")}`;
      out = out.split(src).join(dataUri);
    }

    out = out.replace(/<img\b(?![^>]*\balt\s*=)[^>]*>/gi, m => m.replace(/\/?>$/, a => ` alt=""${a}`));
    out = out.includes("</body>")
      ? out.replace(/<\/body>/i, `${WORKER_MARKER}</body>`)
      : `${out}${WORKER_MARKER}`;
    return pruneOversizedDataUris(out);
  } catch {
    return pruneOversizedDataUris(resolved);
  }
}
