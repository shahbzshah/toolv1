/**
 * Read-only bridge to the crawler's files on this PC.
 *
 * The daily crawl (idea-pack-crawler\src\run.mjs, Task Scheduler 07:00) is
 * untouched — it keeps writing digests\digest-*.md and data\seen.json. This
 * module only reads what it produced. Set CRAWLER_DIR to point elsewhere;
 * everything fails soft when the folder is missing.
 */
import fs from "node:fs";
import path from "node:path";
import type {
  CrawlerCard,
  CrawlerDef,
  DigestEntry,
  DigestFile,
  DigestFileInfo,
  DigestMeta,
  PoolItem,
  ParsedDigest,
} from "./types";

export function crawlerRoot(): string {
  return process.env.CRAWLER_DIR || "D:\\apps\\idea-pack-crawler";
}

const digestsDir = () => path.join(crawlerRoot(), "digests");
const seenFile = () => path.join(crawlerRoot(), "data", "seen.json");

export function parseDigest(md: string): ParsedDigest {
  const meta: DigestMeta = {
    day: "",
    run: "",
    candidates: 0,
    unseen: 0,
    shown: 0,
    sourcesHit: "",
    subreddits: "",
    threshold: "",
    skipped: "",
  };
  const dayLine = md.match(/^# Idea Digest — (.+)$/m);
  if (dayLine) meta.day = dayLine[1].trim();
  const runLine = md.match(/^Run (.+?) · candidates \*\*(\d+)\*\* · unseen \*\*(\d+)\*\* · shown \*\*(\d+)\*\*/m);
  if (runLine) {
    meta.run = runLine[1];
    meta.candidates = +runLine[2];
    meta.unseen = +runLine[3];
    meta.shown = +runLine[4];
  }
  const src = md.match(/^\*\*Sources hit:\*\* (.+)$/m);
  if (src) meta.sourcesHit = src[1].trim();
  const subs = md.match(/^Reddit per sub: (.+)$/m);
  if (subs) meta.subreddits = subs[1].trim();
  const thr = md.match(/^\*\*(?:Below threshold \(not eligible\)|Skipped \/ partial):\*\* (.+)$/m);
  if (thr) meta.threshold = thr[1].trim();
  const skipped = md.match(/^\*\*Skipped \/ partial:\*\* (.+)$/m);
  if (skipped) meta.skipped = skipped[1].trim();

  const entries: DigestEntry[] = [];
  for (const chunk of md.split(/^## /m).slice(1)) {
    const head = chunk.match(/^(\d+)\. (.+)$/m);
    if (!head) continue;
    const entry: DigestEntry = {
      rank: +head[1],
      title: head[2].trim(),
      total: 0,
      scores: { pain: 0, money: 0, build: 0, kenya: 0 },
      buildSize: "",
      sourceLabel: "",
      url: "",
      stats: "",
      summary: [],
      reasons: [],
      why: "",
      family: "github",
    };
    const scoreLine = chunk.match(/^\*\*(\d+)\/20\*\* · Pain (\d) · Money (\d) · Build (\d) \((\w)\) · Kenya (\d)$/m);
    if (scoreLine) {
      entry.total = +scoreLine[1];
      entry.scores = { pain: +scoreLine[2], money: +scoreLine[3], build: +scoreLine[4], kenya: +scoreLine[6] };
      entry.buildSize = scoreLine[5];
    }
    const srcLine = chunk.match(/^\*\*Source:\*\* \[([^\]]+)\]\(([^)]+)\) · (.+)$/m);
    if (srcLine) {
      entry.sourceLabel = srcLine[1];
      entry.url = srcLine[2];
      entry.stats = srcLine[3].trim();
    }
    const summaryBlock = chunk.match(/\*\*Summary\*\*\n((?:- .+\n?)+)/);
    if (summaryBlock) {
      entry.summary = summaryBlock[1]
        .split("\n")
        .filter((l) => l.startsWith("- "))
        .map((l) => l.slice(2).trim());
    }
    for (const m of chunk.matchAll(/^- (Pain|Money|Build|Kenya) \*\*(\d)\*\*(?: \(\w\))? — (.+)$/gm)) {
      entry.reasons.push({ key: m[1].toLowerCase(), value: +m[2], reason: m[3].trim() });
    }
    const why = chunk.match(/^\*\*Why it can make money:\*\* (.+)$/m);
    if (why) entry.why = why[1].trim();
    entry.family = entry.sourceLabel.startsWith("r/")
      ? "reddit"
      : entry.sourceLabel.startsWith("HN")
        ? "hackernews"
        : entry.sourceLabel === "Product Hunt"
          ? "producthunt"
          : "github";
    entries.push(entry);
  }
  return { meta, entries };
}

export function listDigestFiles(): string[] {
  const dir = digestsDir();
  try {
    if (!fs.existsSync(dir)) return [];
    return fs
      .readdirSync(dir)
      .filter((f) => f.startsWith("digest-") && f.endsWith(".md"))
      .map((f) => ({ f, t: fs.statSync(path.join(dir, f)).mtimeMs }))
      .sort((a, b) => b.t - a.t)
      .map((x) => x.f);
  } catch {
    return [];
  }
}

export function readDigest(file: string): DigestFile {
  // Only ever read a plain digest filename from the digests folder.
  const safe = path.basename(String(file || ""));
  if (!/^digest-[\w.-]+\.md$/.test(safe)) throw new Error("Bad digest file name");
  const md = fs.readFileSync(path.join(digestsDir(), safe), "utf8");
  return { file: safe, ...parseDigest(md) };
}

/** Newest digest first, with just enough meta for a picker. */
export function digestFileInfos(limit = 30): DigestFileInfo[] {
  const out: DigestFileInfo[] = [];
  for (const file of listDigestFiles().slice(0, limit)) {
    try {
      const d = readDigest(file);
      out.push({ file, day: d.meta.day, run: d.meta.run, shown: d.meta.shown, candidates: d.meta.candidates });
    } catch {
      /* skip unreadable file */
    }
  }
  return out;
}

type SeenRun = { at?: string; subreddits?: Record<string, number>; sources?: Record<string, number> };
type SeenShape = { published?: Record<string, unknown>; runs?: SeenRun[] };

export function readSeen(): SeenShape {
  try {
    const j = JSON.parse(fs.readFileSync(seenFile(), "utf8")) as SeenShape;
    return j && typeof j === "object" ? j : { published: {}, runs: [] };
  } catch {
    return { published: {}, runs: [] };
  }
}

export const SUBREDDITS = [
  "nairobitechies",
  "SideProject",
  "indiehackers",
  "SaaS",
  "smallbusiness",
  "EntrepreneurRideAlong",
];

export const CRAWLERS: CrawlerDef[] = [
  ...SUBREDDITS.map((s) => ({
    key: `reddit:${s.toLowerCase()}`,
    label: `r/${s}`,
    url: `https://www.reddit.com/r/${s}/`,
    runKey: "reddit",
    sub: s,
    family: "reddit",
  })),
  { key: "hackernews", label: "Hacker News", url: "https://news.ycombinator.com/", runKey: "hackernews", family: "hackernews" },
  { key: "producthunt", label: "Product Hunt", url: "https://www.producthunt.com/", runKey: "producthunt", family: "producthunt" },
  { key: "github", label: "GitHub Trending", url: "https://github.com/trending?since=daily", runKey: "github", family: "github" },
  { key: "all", label: "All crawlers", url: "", runKey: null, family: "all" },
];

export function crawlerByKey(key: string): CrawlerDef | null {
  return CRAWLERS.find((c) => c.key === String(key || "").toLowerCase()) || null;
}

export function scopeLabel(scope: string): string {
  if (!scope || scope === "mind") return "My idea";
  const c = crawlerByKey(scope);
  return c ? c.label : scope;
}

function matches(entry: DigestEntry, crawler: CrawlerDef): boolean {
  if (crawler.family === "all") return true;
  if (crawler.family === "reddit") {
    return String(entry.sourceLabel).toLowerCase() === `r/${crawler.sub}`.toLowerCase();
  }
  return entry.family === crawler.family;
}

/** Pool = scored ideas from past digests that came from this crawler, newest first, deduped by url. */
export function poolFor(scope: string, limit = 40): PoolItem[] {
  const crawler = crawlerByKey(scope);
  if (!crawler) return [];
  const seen = new Set<string>();
  const pool: PoolItem[] = [];
  for (const file of listDigestFiles()) {
    let d: DigestFile;
    try {
      d = readDigest(file);
    } catch {
      continue;
    }
    for (const e of d.entries) {
      if (!e.url || seen.has(e.url) || !matches(e, crawler)) continue;
      seen.add(e.url);
      pool.push({ ...e, id: e.url, digest: file, run: d.meta.run, day: d.meta.day });
    }
  }
  pool.sort(
    (a, b) => b.total - a.total || String(b.run).localeCompare(String(a.run)) || a.rank - b.rank
  );
  return pool.slice(0, limit);
}

function rawCounts(): { subreddits: Record<string, number>; sources: Record<string, number>; at: string | null } {
  const seen = readSeen();
  const runs = seen.runs || [];
  const last = runs[runs.length - 1] || null;
  const subreddits: Record<string, number> = { ...((last && last.subreddits) || {}) };
  const sources: Record<string, number> = (last && last.sources) || {};
  // Older run records predate the per-subreddit map: read it from the newest digest header instead.
  if (!Object.keys(subreddits).length) {
    const files = listDigestFiles();
    if (files.length) {
      try {
        for (const bit of String(readDigest(files[0]).meta.subreddits || "").split("·")) {
          const m = bit.trim().match(/^r\/(.+?)\s+(\d+)$/);
          if (m) subreddits[m[1]] = Number(m[2]);
        }
      } catch {
        /* ignore */
      }
    }
  }
  return { subreddits, sources, at: last ? last.at ?? null : null };
}

export function crawlerList(): CrawlerCard[] {
  const { subreddits, sources } = rawCounts();
  return CRAWLERS.map((c) => {
    const pool = poolFor(c.key);
    let raw = 0;
    if (c.key === "all") raw = Object.values(sources).reduce((s, n) => s + n, 0);
    else if (c.family === "reddit" && c.sub) raw = subreddits[c.sub] ?? 0;
    else raw = c.runKey ? sources[c.runKey] ?? 0 : 0;
    return {
      key: c.key,
      label: c.label,
      url: c.url,
      family: c.family,
      rawCount: raw,
      ideaCount: pool.length,
      top: pool.slice(0, 3).map((e) => ({ title: e.title, total: e.total, url: e.url, buildSize: e.buildSize })),
    };
  });
}

/** Find a scored idea by its url across the stored digests (newest digest first). */
export function findEntryByUrl(url: string): DigestEntry | null {
  const wanted = String(url || "").trim();
  if (!wanted) return null;
  for (const file of listDigestFiles()) {
    let d: DigestFile;
    try {
      d = readDigest(file);
    } catch {
      continue;
    }
    const hit = d.entries.find((e) => e.url === wanted);
    if (hit) return hit;
  }
  return null;
}
