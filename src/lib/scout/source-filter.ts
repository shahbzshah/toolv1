/**
 * Research source filter — pure helpers used by the Scout research agents.
 * Competitor research was polluted by marketplace listings (Kilimall, Jumia…)
 * and encyclopedia / country-stat pages ("Economy of Somalia", Wikipedia).
 * These are dropped for competitor facets; encyclopedia pages stay only for a
 * facet that explicitly asks for background (the wiki tool).
 */

export type SourceFilterOptions = {
  /** True when the facet deliberately researches background (wiki tool on). */
  allowEncyclopedia?: boolean;
};

const MARKETPLACE_ECONOMY_HOSTS =
  /(^|\.)(kilimall\.co\.[a-z.]+|jumia\.[a-z.]+|amazon\.[a-z.]+|ebay\.[a-z.]+|alibaba\.com|aliexpress\.com|shopify\.com|etsy\.com|walmart\.com|countryeconomy\.com|tradingeconomics\.com|worldbank\.org|statista\.com|macrotrends\.net|ceicdata\.com)$/i;

const ENCYCLOPEDIA_HOSTS =
  /(^|\.)(wikipedia\.org|britannica\.com|encyclopedia\.com|investopedia\.com|wikiwand\.com)$/i;

/** "Economy of Somalia" style stat/list pages are never competitor evidence. */
const ECONOMY_STAT_TITLE =
  /\beconomy of\b|\bgdp (?:by|of|growth|per)\b|\bgdp growth\b|\bstatistics\b.*\b(country|economy)\b|\bpopulation of\b/i;

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return "";
  }
}

/** True when the source must not be used as competitor-research evidence. */
export function isOffTopicSource(
  url: string,
  opts: SourceFilterOptions = {}
): boolean {
  const host = hostOf(url);
  if (!host) return false;
  if (MARKETPLACE_ECONOMY_HOSTS.test(host)) return true;
  if (!opts.allowEncyclopedia && ENCYCLOPEDIA_HOSTS.test(host)) return true;
  return false;
}

/** True when a title reads like a country-economy/statistics page. */
export function isEconomyStatTitle(title: string | null | undefined): boolean {
  return ECONOMY_STAT_TITLE.test(String(title ?? ""));
}

export type ResearchHitLike = {
  title: string;
  url: string;
  snippet?: string;
};

const STOP = new Set([
  "the", "and", "for", "with", "from", "that", "this", "into", "your", "you",
  "are", "can", "will", "have", "has", "app", "apps", "tool", "tools", "best",
  "top", "review", "reviews", "alternative", "alternatives", "vs", "guide",
]);

/** Topic tokens (4+ chars, stopwords removed) used for relevance ranking. */
export function topicTokens(topic: string): string[] {
  return String(topic ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 4 && !STOP.has(w));
}

/**
 * Filter + rank research hits for a facet: drop off-topic sources (shopping /
 * encyclopedia unless allowed) and country-economy titles, then sort by the
 * number of topic words present in the title/snippet (stable for ties). Hits
 * with zero topic overlap are dropped only when the topic has usable tokens.
 */
export function filterResearchHits<T extends ResearchHitLike>(
  hits: T[],
  topic: string,
  opts: SourceFilterOptions = {}
): T[] {
  const tokens = topicTokens(topic);
  const scored: { hit: T; score: number; index: number }[] = [];
  hits.forEach((hit, index) => {
    if (isOffTopicSource(hit.url, opts)) return;
    if (isEconomyStatTitle(hit.title)) return;
    const text = `${hit.title ?? ""} ${hit.snippet ?? ""}`.toLowerCase();
    const score = tokens.reduce((n, t) => (text.includes(t) ? n + 1 : n), 0);
    if (tokens.length > 0 && score === 0) return;
    scored.push({ hit, score, index });
  });
  scored.sort((a, b) => b.score - a.score || a.index - b.index);
  return scored.map((s) => s.hit);
}
