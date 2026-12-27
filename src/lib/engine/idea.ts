import { truncateText, stripHtml } from "./normalize.ts";
import type { EngineItemInput, EngineSourceKey } from "./sources.ts";

/**
 * App / web-app-only idea conversion. Raw signals are filtered to items with
 * an app or web-app angle and turned into a deterministic idea brief at
 * ingest (AI analysis later enriches the top N).
 */

export type EngineIdeaPlatform = "mobile" | "web" | "both";

export type EngineIdeaBrief = {
  idea: string;
  platform: EngineIdeaPlatform;
  category: string;
  problem: string;
  targetUser: string;
  wedge: string;
  tags: string[];
};

const STORE_SOURCES = new Set<string>(["appstore", "googleplay"]);
// Google Trends items already passed the app-angle filter in the adapter
// (clear junk dropped, borderline AI-classified) — a trending search is a
// demand signal, not a software description, so the keyword gates below would
// drop real demand ("how to budget", "invoice generator").
const TRENDS_SOURCES = new Set<string>(["google-trends"]);
const NEWS_SOURCES = new Set<string>([
  "techcrunch",
  "theverge",
  "wired",
  "gartner",
  "forrester",
]);

const MOBILE_RE = /\b(ios|iphone|ipad|android|mobile app|mobile apps|app store|play store|react native|expo)\b/i;
const WEB_RE = /\b(web app|webapp|web apps|saas|website|browser extension|chrome extension|dashboard|web platform|no-?code|low-?code|online tool)\b/i;
const SOFTWARE_RE =
  /\b(app|apps|application|saas|web app|webapp|website|browser extension|extension|plugin|tool|platform|software|api|dashboard|marketplace|productivity|automation|chatbot|copilot|assistant|tracker|manager|generator|editor|planner|no-?code|low-?code|developer tool|fintech|edtech|social network|fitness app|health app|finance app|startup|ai (?:app|tool|assistant|agent|platform))\b/i;
const POLITICS_ESSAY_RE =
  /\b(election|congress|senate|trump|biden|court|lawsuit|criminal|police|fbi|war|military|tariff|stock price|earnings|layoffs?)\b/i;
const PRODUCT_INTENT_RE =
  /\b(launch|launched|launches|releases?|introduces?|new|built|i built|we built|show hn|product|startup|founded|tool|platform|app)\b/i;

const CATEGORY_RULES: Array<[string, RegExp]> = [
  ["AI", /\b(ai|llm|gpt|chatbot|copilot|agent|machine learning|automation)\b/i],
  ["Developer tools", /\b(developer|devtool|code|github|api|sdk|snippet|programming|deploy)\b/i],
  ["Finance", /\b(finance|fintech|bank|budget|invoice|payment|invest|crypto|expense|payroll)\b/i],
  ["Health", /\b(health|fitness|workout|sleep|meditat|therapy|mental|doctor|diet|nutrition)\b/i],
  ["Education", /\b(learn|education|course|study|student|school|tutor|language|flashcard)\b/i],
  ["Productivity", /\b(productivity|task|todo|note|calendar|planner|focus|habit|workflow|workspace)\b/i],
  ["Commerce", /\b(shop|ecommerce|e-commerce|store|marketplace|seller|retail|delivery|product)\b/i],
  ["Social", /\b(social|community|network|dating|messaging|chat|friends|creator)\b/i],
  ["Media", /\b(audio|music|video|podcast|photo|camera|stream|reader|bookmark|news)\b/i],
  ["Gaming", /\b(game|gaming|console|puzzle|arcade|multiplayer)\b/i],
];

const TARGET_USERS: Record<string, string> = {
  AI: "Professionals and small teams",
  "Developer tools": "Developers and technical teams",
  Finance: "Individuals and small businesses managing money",
  Health: "People improving health and routines",
  Education: "Students, teachers and lifelong learners",
  Productivity: "Busy individuals and small teams",
  Commerce: "Online sellers, shoppers and small merchants",
  Social: "Communities and creators",
  Media: "Creators and consumers of media",
  Gaming: "Casual and enthusiast players",
  General: "Consumers and small teams",
};

function signalText(item: Pick<EngineItemInput, "title" | "summary" | "tags">): string {
  return `${item.title ?? ""} ${item.summary ?? ""} ${(item.tags ?? []).join(" ")}`;
}

export function inferAppWebPlatform(
  item: Pick<EngineItemInput, "sourceKey" | "title" | "summary" | "tags">
): EngineIdeaPlatform | null {
  const text = signalText(item);
  const store = STORE_SOURCES.has(item.sourceKey);
  const mobile = store || MOBILE_RE.test(text);
  const web = WEB_RE.test(text);
  if (mobile && web) return "both";
  if (mobile) return "mobile";
  if (web) return "web";
  return null;
}

/**
 * Strict app/web-app idea filter: drops generic news/politics/essays and
 * anything without a mobile-app or web-app product angle.
 */
export function isAppWebIdeaSignal(
  item: Pick<EngineItemInput, "sourceKey" | "title" | "summary" | "tags" | "type">
): boolean {
  const text = signalText(item);
  if (STORE_SOURCES.has(item.sourceKey)) return true;
  // Trends items are demand signals already filtered for an app angle.
  if (TRENDS_SOURCES.has(item.sourceKey)) return true;
  const platform = inferAppWebPlatform(item);
  if (NEWS_SOURCES.has(item.sourceKey)) {
    if (POLITICS_ESSAY_RE.test(text)) return false;
    if (platform) return true;
    return SOFTWARE_RE.test(text) && PRODUCT_INTENT_RE.test(text);
  }
  if (platform) return true;
  if (SOFTWARE_RE.test(text) && PRODUCT_INTENT_RE.test(text)) return true;
  // Product Hunt / GitHub repos / Indie Hackers / AngelList startups often
  // describe a software product with one of these terms.
  return SOFTWARE_RE.test(text);
}

export function inferCategory(text: string): string {
  for (const [category, re] of CATEGORY_RULES) {
    if (re.test(text)) return category;
  }
  return "General";
}

export function buildIdeaBrief(
  item: Pick<EngineItemInput, "sourceKey" | "title" | "summary" | "tags" | "type">
): EngineIdeaBrief {
  const platform =
    inferAppWebPlatform(item) ??
    (STORE_SOURCES.has(item.sourceKey)
      ? "mobile"
      : TRENDS_SOURCES.has(item.sourceKey)
        ? "both"
        : "web");
  const text = signalText(item);
  const category = inferCategory(text);
  const cleanTitle = stripHtml(item.title)
    .replace(/^(show hn:\s*|launch:\s*|new:\s*)/i, "")
    .replace(/^(i|we)\s+(built|made|launched|created)\s+/i, "")
    .trim();
  const label =
    platform === "mobile" ? "Mobile app" : platform === "both" ? "Mobile + web app" : "Web app";
  const idea = truncateText(`${label} · ${category}: ${cleanTitle}`, 220);
  const problem = item.summary
    ? truncateText(stripHtml(item.summary), 400)
    : `${label} opportunity inspired by: ${cleanTitle}`;
  const targetUser = TARGET_USERS[category] ?? TARGET_USERS.General;
  const wedge = truncateText(
    `Build a focused ${label.toLowerCase()} for ${category.toLowerCase()} inspired by "${cleanTitle}".`,
    400
  );
  const tags = [
    ...new Set([
      ...(item.tags ?? []),
      platform,
      category.toLowerCase(),
    ]),
  ].slice(0, 10);
  return { idea, platform, category, problem, targetUser, wedge, tags };
}

export const ENGINE_IDEA_PLATFORMS: EngineIdeaPlatform[] = ["mobile", "web", "both"];
