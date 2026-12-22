/**
 * Free web search for the composer toggle: DuckDuckGo HTML endpoint, no key.
 * Fails soft — callers treat an error as "no results".
 */
const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

export type WebResult = { title: string; url: string; snippet: string };

/** Decode the common HTML entities search results carry. */
export function decodeEntities(s: string): string {
  return String(s || "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;|&apos;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/&#x2F;/g, "/")
    .replace(/&#(\d+);/g, (_m, n: string) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_m, h: string) => String.fromCharCode(parseInt(h, 16)));
}

function stripTags(html: string): string {
  return String(html || "").replace(/<[^>]+>/g, " ");
}

function tidy(s: string): string {
  return decodeEntities(stripTags(s)).replace(/\s+/g, " ").trim();
}

/** Resolve a DuckDuckGo redirect link (//duckduckgo.com/l/?uddg=…) to its target. */
function resolveHref(raw: string): string | null {
  let href = decodeEntities(raw);
  try {
    const u = new URL(href, "https://duckduckgo.com");
    const target = u.searchParams.get("uddg");
    if (target) href = decodeURIComponent(target);
  } catch {
    return null;
  }
  return /^https?:\/\//i.test(href) ? href : null;
}

/**
 * Parse result pages that use the `result__a` / `result__snippet` markup —
 * DuckDuckGo HTML (`class="result__a"`, snippet in <a> or <td>) and SearXNG
 * (`class="result__a result-link"`, snippet in <p>). Each result block runs
 * from one title anchor to the next, so the snippet is looked up inside its
 * own block instead of a fixed-size window.
 */
function parseHtmlResults(html: string, limit: number): WebResult[] {
  const anchors: number[] = [];
  let pos = 0;
  for (;;) {
    const i = html.indexOf('class="result__a', pos);
    if (i < 0) break;
    anchors.push(i);
    pos = i + 12;
  }
  const out: WebResult[] = [];
  for (let k = 0; k < anchors.length && out.length < limit; k += 1) {
    const start = anchors[k];
    const blockEnd =
      k + 1 < anchors.length ? anchors[k + 1] : Math.min(html.length, start + 8000);
    const block = html.slice(start, blockEnd);
    const hrefMatch = block.match(/href="([^"]+)"/);
    const url = hrefMatch ? resolveHref(hrefMatch[1]) : null;
    if (!url || !hrefMatch) continue;
    const rest = block.slice((hrefMatch.index ?? 0) + hrefMatch[0].length);
    const gt = rest.indexOf(">");
    const close = rest.indexOf("</a>", gt + 1);
    const title = gt >= 0 && close > gt ? tidy(rest.slice(gt + 1, close)) : url;
    let snippet = "";
    const snip = block.indexOf("result__snippet");
    if (snip >= 0) {
      const sgt = block.indexOf(">", snip);
      const ends = [
        block.indexOf("</a>", sgt + 1),
        block.indexOf("</td>", sgt + 1),
        block.indexOf("</p>", sgt + 1),
      ].filter((x) => x > sgt + 1);
      if (ends.length) snippet = tidy(block.slice(sgt + 1, Math.min(...ends)));
    }
    out.push({ title: title || url, url, snippet });
  }
  return out;
}

/** DuckDuckGo lite fallback: `result-link` anchors + `result-snippet` cells. */
function parseLiteResults(html: string, limit: number): WebResult[] {
  const anchors: number[] = [];
  let pos = 0;
  for (;;) {
    const i = html.indexOf("result-link", pos);
    if (i < 0) break;
    anchors.push(i);
    pos = i + 11;
  }
  const out: WebResult[] = [];
  for (let k = 0; k < anchors.length && out.length < limit; k += 1) {
    const start = anchors[k];
    const blockEnd =
      k + 1 < anchors.length ? anchors[k + 1] : Math.min(html.length, start + 6000);
    const block = html.slice(start, blockEnd);
    const hrefMatch = block.match(/href="([^"]+)"/);
    const url = hrefMatch ? resolveHref(hrefMatch[1]) : null;
    if (!url || !hrefMatch) continue;
    const rest = block.slice((hrefMatch.index ?? 0) + hrefMatch[0].length);
    const gt = rest.indexOf(">");
    const close = rest.indexOf("</a>", gt + 1);
    const title = gt >= 0 && close > gt ? tidy(rest.slice(gt + 1, close)) : url;
    let snippet = "";
    const snip = block.indexOf("result-snippet");
    if (snip >= 0) {
      const sgt = block.indexOf(">", snip);
      const end = block.indexOf("</td>", sgt + 1);
      if (end > sgt + 1) snippet = tidy(block.slice(sgt + 1, end));
    }
    out.push({ title: title || url, url, snippet });
  }
  return out;
}

async function fetchDdg(url: string): Promise<{ status: number; html: string }> {
  const res = await fetch(url, {
    headers: {
      "User-Agent": UA,
      Accept: "text/html",
      "Accept-Language": "en-US,en;q=0.9",
    },
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new Error(`web search HTTP ${res.status}`);
  return { status: res.status, html: await res.text() };
}

/** DDG answers 202 with a challenge page once an IP is rate-limited. */
function isDdgChallenge(status: number, html: string): boolean {
  if (status === 202) return true;
  const head = html.slice(0, 4000).toLowerCase();
  return /anomaly|captcha|challenge|unusual traffic/.test(head);
}

/**
 * Module-level cooldown: once DuckDuckGo challenges this IP, skip it for 10
 * minutes and go straight to the fallback engine, so a burst of queries does
 * not dig the block deeper.
 */
let ddgCooldownUntil = 0;
const DDG_COOLDOWN_MS = 10 * 60 * 1000;

async function searchDuckDuckGo(
  query: string,
  limit: number
): Promise<{ results: WebResult[]; blocked: boolean }> {
  const q = encodeURIComponent(query);
  try {
    const first = await fetchDdg(`https://html.duckduckgo.com/html/?q=${q}`);
    if (!isDdgChallenge(first.status, first.html)) {
      const results = parseHtmlResults(first.html, limit);
      if (results.length > 0) return { results, blocked: false };
    }
  } catch {
    // fall through to the lite endpoint
  }
  await new Promise((r) => setTimeout(r, 400));
  try {
    const lite = await fetchDdg(`https://lite.duckduckgo.com/lite/?q=${q}`);
    const results = parseLiteResults(lite.html, limit);
    if (results.length > 0) return { results, blocked: false };
    return { results: [], blocked: isDdgChallenge(lite.status, lite.html) };
  } catch {
    return { results: [], blocked: false };
  }
}

function tagText(block: string, name: string): string {
  const m = block.match(new RegExp(`<${name}>([\\s\\S]*?)<\\/${name}>`, "i"));
  if (!m) return "";
  const raw = m[1].replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1");
  return tidy(raw);
}

/** Parse Bing's RSS search feed (`format=rss`) — a scrape-friendly fallback. */
function parseBingRss(xml: string, limit: number): WebResult[] {
  const out: WebResult[] = [];
  const itemRe = /<item>([\s\S]*?)<\/item>/gi;
  let m: RegExpExecArray | null;
  while ((m = itemRe.exec(xml)) && out.length < limit) {
    const block = m[1];
    const url = tagText(block, "link");
    if (!/^https?:\/\//i.test(url)) continue;
    const title = tagText(block, "title");
    const snippet = tagText(block, "description");
    out.push({ title: title || url, url, snippet });
  }
  return out;
}

/** Bing RSS (and HTML) answers garbage for some IPs — keep only results that
 * actually mention a meaningful word from the query. */
function looksRelevant(results: WebResult[], query: string): WebResult[] {
  const stop = new Set(["best", "more", "most", "with", "that", "this", "from", "your", "what", "which", "about", "apps", "app"]);
  const terms = query
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length > 3 && !stop.has(w));
  if (terms.length === 0) return results;
  return results.filter((r) => {
    const hay = `${r.title} ${r.snippet}`.toLowerCase();
    return terms.some((t) => hay.includes(t));
  });
}

async function searchBingRss(query: string, limit: number): Promise<WebResult[]> {
  const url = `https://www.bing.com/search?format=rss&count=${Math.min(
    10,
    Math.max(limit, 5)
  )}&q=${encodeURIComponent(query)}`;
  const res = await fetch(url, {
    headers: {
      "User-Agent": UA,
      Accept: "application/rss+xml,text/xml;q=0.9,*/*;q=0.8",
      "Accept-Language": "en-US,en;q=0.9",
    },
    signal: AbortSignal.timeout(12000),
  });
  if (!res.ok) return [];
  return parseBingRss(await res.text(), limit);
}

/**
 * Public SearXNG instances (meta-search over Google/Bing/Yandex/Wikipedia).
 * The standard SearXNG markup is parsed by parseHtmlResults. Instances that
 * fail or return zero results sit out for 10 minutes.
 */
const SEARXNG_INSTANCES = [
  "https://searxng.world",
  "https://searx.tiekoetter.com",
  "https://search.rhscz.eu",
  "https://priv.au",
];
const searxCooldown = new Map<string, number>();
const SEARX_COOLDOWN_MS = 10 * 60 * 1000;

/** Instances answer challenge/rate-limit pages with 200 — detect those. */
function looksBlockedHtml(status: number, html: string): boolean {
  if (status === 429 || status === 403) return true;
  const head = html.slice(0, 3000).toLowerCase();
  return /captcha|rate limit|too many requests|access denied|security check/.test(head);
}

async function searchSearxng(query: string, limit: number): Promise<WebResult[]> {
  const q = encodeURIComponent(query);
  for (const base of SEARXNG_INSTANCES) {
    if (Date.now() < (searxCooldown.get(base) ?? 0)) continue;
    try {
      const res = await fetch(`${base}/search?q=${q}`, {
        headers: {
          "User-Agent": UA,
          Accept: "text/html",
          "Accept-Language": "en-US,en;q=0.9",
        },
        signal: AbortSignal.timeout(12000),
      });
      if (!res.ok) {
        searxCooldown.set(base, Date.now() + SEARX_COOLDOWN_MS);
        continue;
      }
      const html = await res.text();
      const results = parseHtmlResults(html, limit);
      if (results.length > 0) return results;
      // Zero results on a healthy instance only means THIS query found
      // nothing — do not cool the instance down for the rest of the run.
      if (looksBlockedHtml(res.status, html)) {
        searxCooldown.set(base, Date.now() + SEARX_COOLDOWN_MS);
      }
    } catch {
      searxCooldown.set(base, Date.now() + SEARX_COOLDOWN_MS);
    }
  }
  return [];
}

/**
 * Free web search, no key. Provider waterfall:
 *   1. DuckDuckGo HTML (fallback: DDG lite) — skipped for 10 min after a challenge
 *   2. Public SearXNG instances (meta-search, relevant results)
 *   3. Bing RSS feed — last resort, filtered for query relevance
 * Returns [] only when every provider fails — callers degrade to "no results".
 */
export async function searchWeb(query: string, limit = 5): Promise<WebResult[]> {
  if (Date.now() >= ddgCooldownUntil) {
    const ddg = await searchDuckDuckGo(query, limit);
    if (ddg.results.length > 0) return ddg.results;
    if (ddg.blocked) ddgCooldownUntil = Date.now() + DDG_COOLDOWN_MS;
  }
  try {
    const sx = await searchSearxng(query, limit);
    if (sx.length > 0) return sx;
  } catch {
    // fall through to Bing RSS
  }
  try {
    return looksRelevant(await searchBingRss(query, limit), query);
  } catch {
    return [];
  }
}
