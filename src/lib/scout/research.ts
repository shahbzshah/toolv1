/**
 * Core web-research helpers shared by the research agents
 * (see research-agents.ts): text extraction, the SSRF-guarded page reader,
 * search-result ranking, and the keyword fallback for query planning.
 */
import { assertPublicUrl } from "@/lib/url-safety";
import { decodeEntities, type WebResult } from "./websearch";

export type ResearchSource = {
  id: number;
  title: string;
  url: string;
  domain: string;
  snippet: string;
  excerpt: string;
};

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

/** Pages that never yield readable text here (paywalls / JS-only). */
export const SKIP_HOST =
  /(^|\.)(youtube\.com|youtu\.be|tiktok\.com|instagram\.com|facebook\.com|x\.com|twitter\.com|pinterest\.com|play\.google\.com|apps\.apple\.com)$/i;
export const SKIP_PATH =
  /\.(pdf|zip|rar|7z|jpe?g|png|gif|webp|svg|mp4|mp3|avi|mov|exe|dmg|apk)(\?|$)/i;

export const STOP = new Set(
  (
    "the and for with that this from have your what which about into over just best more most some " +
    "apps app idea ideas build building want need make making like how can you are not but all its " +
    "out use using get new top please could should would will think give list find search online " +
    "latest current there their them then than when where why who also very much many any one two " +
    "our his her they were been being has had does did doing done whats main " +
    "research analyze analyse explain compare comparison summarize summary overview details tell " +
    "show suggest describe using web " +
    "cost costs pricing price prices gap gaps feature features review reviews complaint complaints " +
    "alternative alternatives competitor competitors market markets user users customer customers " +
    "tool tools software"
  ).split(" ")
);

function stripTags(html: string): string {
  return String(html || "").replace(/<[^>]+>/g, " ");
}

/** Readable text from an HTML page — drops chrome and keeps paragraph breaks. */
export function extractMainText(html: string, maxChars = 2600): string {
  let s = String(html || "");
  const main =
    s.match(/<article[\s>][\s\S]*?<\/article>/i) ||
    s.match(/<main[\s>][\s\S]*?<\/main>/i);
  if (main && main[0].length > 400) s = main[0];
  s = s
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, " ")
    .replace(/<svg[\s\S]*?<\/svg>/gi, " ")
    .replace(/<nav[\s\S]*?<\/nav>/gi, " ")
    .replace(/<header[\s\S]*?<\/header>/gi, " ")
    .replace(/<footer[\s\S]*?<\/footer>/gi, " ")
    .replace(/<aside[\s\S]*?<\/aside>/gi, " ")
    .replace(/<form[\s\S]*?<\/form>/gi, " ");
  s = s.replace(
    /<\/?(?:p|div|br|li|ul|ol|h[1-6]|section|article|tr|td|th|blockquote)[^>]*>/gi,
    "\n"
  );
  s = stripTags(s);
  s = decodeEntities(s);
  return s
    .replace(/[ \t\f\v]+/g, " ")
    .replace(/\n\s*\n+/g, "\n")
    .trim()
    .slice(0, maxChars);
}

/** The core topic of a question: significant words only ("note taking"). */
export function coreKey(question: string, maxWords = 4): string {
  const words = String(question || "")
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length > 2 && !STOP.has(w));
  const key = words.slice(0, maxWords).join(" ").trim();
  return key || String(question || "").replace(/\s+/g, " ").trim().slice(0, 60);
}

/** Keyword fallback queries when the planner model is unavailable. */
export function fallbackQueries(question: string): string[] {
  const key = coreKey(question);
  if (!key) return [question.slice(0, 100)];
  return [`best ${key} 2026`, `${key} reviews complaints`, `${key} pricing alternatives`];
}

export function normKey(url: string): string {
  try {
    const u = new URL(url);
    return `${u.hostname.toLowerCase()}${u.pathname.replace(/\/+$/, "")}`.toLowerCase();
  } catch {
    return url.toLowerCase();
  }
}

export function domainOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./i, "");
  } catch {
    return "";
  }
}

export type Candidate = WebResult & { score: number; hits: number };

/** Dedupe by URL, merge duplicate hits across queries, rank by relevance. */
export function rankCandidates(queries: string[], results: WebResult[]): Candidate[] {
  const terms = queries
    .join(" ")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length > 3 && !STOP.has(w));
  const byKey = new Map<string, Candidate>();
  for (const r of results) {
    const key = normKey(r.url);
    if (!key) continue;
    const hay = `${r.title} ${r.snippet}`.toLowerCase();
    const overlap = terms.reduce((n, t) => (hay.includes(t) ? n + 1 : n), 0);
    const existing = byKey.get(key);
    if (existing) {
      existing.hits += 1;
      existing.score = Math.max(existing.score, overlap) + 1;
      if (r.snippet.length > existing.snippet.length) existing.snippet = r.snippet;
    } else {
      byKey.set(key, { ...r, hits: 1, score: overlap });
    }
  }
  return [...byKey.values()].sort(
    (a, b) => b.hits * 2 + b.score - (a.hits * 2 + a.score)
  );
}

export async function readPage(url: string, maxChars: number): Promise<string> {
  if (SKIP_PATH.test(url)) return "";
  const host = domainOf(url);
  if (!host || SKIP_HOST.test(host)) return "";
  try {
    await assertPublicUrl(url, { allowHttp: true });
  } catch {
    return "";
  }
  try {
    const res = await fetch(url, {
      headers: {
        "User-Agent": UA,
        Accept: "text/html,application/xhtml+xml,text/plain;q=0.8",
        "Accept-Language": "en-US,en;q=0.9",
      },
      redirect: "follow",
      signal: AbortSignal.timeout(9000),
    });
    if (!res.ok) return "";
    const type = res.headers.get("content-type") || "";
    if (!/text\/html|application\/xhtml|text\/plain/i.test(type)) return "";
    const html = (await res.text()).slice(0, 1_500_000);
    return extractMainText(html, maxChars);
  } catch {
    return "";
  }
}

// (research orchestration lives in research-agents.ts)
