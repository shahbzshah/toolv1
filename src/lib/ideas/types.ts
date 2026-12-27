/**
 * Shared shapes for the unified Ideas inbox — every source the app watches
 * (daily crawl digests, Play Store keyword scans, the Idea Engine feeds and
 * "added by you") lands here as one normalised FeedItem. Client-safe.
 */

export type FeedSource =
  | "playstore"
  | "reddit"
  | "hackernews"
  | "producthunt"
  | "github"
  | "news"
  | "trends"
  | "added";

export type FeedKind = "playstore" | "crawl" | "engine";

export type FeedItem = {
  /** Globally unique key, prefixed by kind: "ps:<id>", "crawl:<url>", "eng:<id>". */
  id: string;
  kind: FeedKind;
  source: FeedSource;
  /** Human source name for the card tag: "Play Store", "r/SaaS", "TechCrunch", "Added by you". */
  sourceLabel: string;
  title: string;
  /** One-line "why" / summary. */
  why: string;
  /** Native score for sorting within a source (0–100 scale, or crawl 0–20). */
  score: number;
  /** The score printed on the card, in its own honest scale. */
  scoreLabel: string;
  /** ISO timestamp when the item appeared (null when unknown, e.g. crawl digests). */
  date: string | null;
  /** Extra date text for items without an ISO date ("digest 2026-12-21"). */
  dateLabel: string;
  /** External link to the source material ("" when none). */
  url: string;
  /** Play Store bookmark state. */
  saved: boolean;
  /** Row id to act on: opportunity id, digest entry url, or engine item id. */
  refId: string;
  /** Play Store scan keyword (shown as "kw: …"). */
  keyword?: string;
  /** Platform hint from the engine ("mobile" | "web" | …). */
  platform?: string | null;
  /** Google Trends growth label (Breakout / Rising / New / Steady / Falling). */
  badge?: string | null;
};

export type FeedCounts = {
  all: number;
  playstore: number;
  reddit: number;
  hackernews: number;
  producthunt: number;
  github: number;
  news: number;
  trends: number;
  added: number;
  saved: number;
  newToday: number;
  projects: number;
};

export type FeedResponse = { counts: FeedCounts; items: FeedItem[] };

export type FeedChipId = "all" | FeedSource | "saved";

export const FEED_CHIPS: Array<{ id: FeedChipId; label: string }> = [
  { id: "all", label: "All" },
  { id: "playstore", label: "Play Store" },
  { id: "reddit", label: "Reddit" },
  { id: "hackernews", label: "Hacker News" },
  { id: "producthunt", label: "Product Hunt" },
  { id: "github", label: "GitHub" },
  { id: "news", label: "News" },
  { id: "trends", label: "Google Trends" },
  { id: "added", label: "Added by you" },
  { id: "saved", label: "Saved" },
];

/** Sort key that puts crawl (0–20) and Play Store/engine (0–100) on one scale. */
export function rankOf(item: FeedItem): number {
  return item.kind === "crawl" ? item.score * 5 : item.score;
}
