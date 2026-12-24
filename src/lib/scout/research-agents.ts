/**
 * Research agents â€” an orchestrator-worker research system for the composer's
 * "Search the web" toggle, modelled on the strongest open-source deep-research
 * agents:
 *
 *  - dzhng/deep-research: breadth/depth recursion, per-query research goals,
 *    learnings + follow-up questions carried into the next round
 *  - langchain-ai/open_deep_research: supervisor â†’ parallel researcher
 *    subagents whose findings are compressed before the writer sees them
 *  - Anthropic's multi-agent research system: lead agent + 3-5 parallel
 *    subagents with their own context, structured findings back to the lead
 *
 * Shape: planResearch() â†’ facets (Competitors / Complaints / Pricing / Gaps) â†’
 * runResearcher() per facet in parallel (web search + Play Store + HN tools,
 * read top pages, extract JSON findings with source ids) â†’ follow-up round for
 * deep questions â†’ buildAgentContext() (numbered sources + condensed findings)
 * â†’ the route's writer streams the cited answer.
 *
 * Fails soft everywhere: no exception escapes a tool or an agent.
 */
import { chat, parseJsonLoose, type ChatMessage } from "@/lib/ai";
import { searchWeb, type WebResult } from "./websearch";
import { isEconomyStatTitle, isOffTopicSource } from "./source-filter";
import {
  SKIP_HOST,
  SKIP_PATH,
  STOP,
  coreKey,
  domainOf,
  extractMainText,
  fallbackQueries,
  normKey,
  rankCandidates,
  readPage,
  type ResearchSource,
} from "./research";
import { appDetails, fetchReviews, searchApps } from "@/lib/hunter/scraper";
import { completeAiUsage, estimateTokens, logAiUsage } from "@/lib/usage";
import type { ResearchAgent } from "./types";

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

export type AgentTool = "web" | "play_store" | "hn" | "github" | "wiki";

export type ResearchFacet = {
  id: string;
  label: string;
  goal: string;
  queries: string[];
  tools: AgentTool[];
};

export type ResearchPlan = {
  complexity: "quick" | "standard" | "deep";
  facets: ResearchFacet[];
};

export type ResearchOutcome = {
  queries: string[];
  sources: ResearchSource[];
  context: string;
  pagesRead: number;
  agents: ResearchAgent[];
  findingsCount: number;
  complexity: string;
  facets: string[];
  gaps: string[];
};

/** One hit from any tool, before it lands in the shared source registry. */
export type Hit = {
  title: string;
  url: string;
  snippet: string;
  excerpt?: string;
  engine: "web" | "play_store" | "hn" | "github" | "wiki";
};

type AgentFinding = { claim: string; sources: number[]; quote?: string };

type FacetFindings = {
  facetId: string;
  label: string;
  findings: AgentFinding[];
  features: string[];
  followUps: string[];
  sourceIds: number[];
  round: number;
};

/** Shared numbered-source registry â€” one list across every agent. */
export class SourceRegistry {
  private byKey = new Map<string, ResearchSource>();
  private items: ResearchSource[] = [];

  add(input: {
    title: string;
    url: string;
    snippet?: string;
    excerpt?: string;
  }): ResearchSource | null {
    const url = String(input.url || "").trim();
    if (!/^https?:\/\//i.test(url)) return null;
    const key = normKey(url);
    const snippet = (input.snippet || "").replace(/\s+/g, " ").trim();
    const excerpt = input.excerpt || "";
    const existing = this.byKey.get(key);
    if (existing) {
      if (snippet.length > existing.snippet.length) existing.snippet = snippet.slice(0, 320);
      if (excerpt.length > existing.excerpt.length) existing.excerpt = excerpt;
      return existing;
    }
    const rawTitle = (input.title || url).replace(/\s+/g, " ").trim();
    const src: ResearchSource = {
      id: this.items.length + 1,
      // Some engines hand back the URL as the title â€” show the domain instead.
      title: (/^https?:\/\//i.test(rawTitle) ? domainOf(url) || rawTitle : rawTitle).slice(0, 140),
      url,
      domain: domainOf(url),
      snippet: snippet.slice(0, 320),
      excerpt,
    };
    this.byKey.set(key, src);
    this.items.push(src);
    return src;
  }

  get(id: number): ResearchSource | undefined {
    return this.items[id - 1];
  }

  all(): ResearchSource[] {
    return [...this.items];
  }
}

/** Run tasks with bounded concurrency; failures resolve to undefined. */
export async function mapLimit<T, R>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<R>
): Promise<(R | undefined)[]> {
  const results: (R | undefined)[] = new Array(items.length);
  let next = 0;
  const workers = Array.from(
    { length: Math.max(1, Math.min(limit, items.length)) },
    async () => {
      for (;;) {
        const i = next;
        next += 1;
        if (i >= items.length) return;
        try {
          results[i] = await fn(items[i]);
        } catch {
          results[i] = undefined;
        }
      }
    }
  );
  await Promise.all(workers);
  return results;
}

/** Play Store tool â€” real apps in the category with rating, installs,
 * description AND the most helpful user reviews (verbatim complaints/praise). */
export async function playStoreHits(query: string, limit: number): Promise<Hit[]> {
  try {
    const apps = await searchApps(query, Math.max(limit, 5));
    const ids = (Array.isArray(apps) ? apps : [])
      .map((a: { appId?: unknown }) => String(a?.appId || ""))
      .filter(Boolean)
      .slice(0, 4);
    if (ids.length === 0) return [];
    // Details for up to 4 apps + helpful reviews for the top 2, in parallel.
    const [details, reviewsByApp] = await Promise.all([
      Promise.allSettled(ids.map((id) => appDetails(id))),
      Promise.all(ids.slice(0, 3).map((id) => fetchReviews(id, 8, "helpful").catch(() => []))),
    ]);
    const out: Hit[] = [];
    for (let i = 0; i < details.length; i += 1) {
      const d = details[i];
      if (d.status !== "fulfilled" || !d.value) continue;
      const a = d.value;
      const meta = [
        a.score != null ? `${Number(a.score).toFixed(1)} stars` : "",
        a.installs ? `${a.installs} installs` : "",
        a.genre || "",
      ]
        .filter(Boolean)
        .join(" Â· ");
      const desc = extractMainText(a.description || "", 1000);
      const reviews = (i < reviewsByApp.length ? reviewsByApp[i] : [])
        .filter((r) => r.text.trim().length > 12)
        .slice(0, 6)
        .map(
          (r) =>
            `- ${Math.round(Number(r.score) || 0)}â˜… ${r.text.replace(/\s+/g, " ").trim().slice(0, 180)}`
        )
        .join("\n");
      const excerpt = [desc, reviews ? `\nUser reviews (Play Store, most helpful):\n${reviews}` : ""]
        .join("")
        .trim();
      out.push({
        title: `${a.title} â€” Google Play`,
        url: `https://play.google.com/store/apps/details?id=${encodeURIComponent(a.appId)}`,
        snippet: meta,
        excerpt,
        engine: "play_store",
      });
    }
    return out;
  } catch (err) {
    console.warn("[research] play_store tool failed:", err instanceof Error ? err.message : err);
    return [];
  }
}

/** Hacker News tool â€” stories (launches, Ask HN) AND comments (what users
 * actually say / complain about) via the free Algolia API. */
export async function hnHits(query: string, limit: number): Promise<Hit[]> {
  const out: Hit[] = [];
  // Search on the core topic â€” Algolia matches loose words like "complaints".
  const topic = coreKey(query, 4);
  try {
    const url =
      `https://hn.algolia.com/api/v1/search?tags=story&hitsPerPage=${Math.min(limit, 6)}` +
      `&query=${encodeURIComponent(topic)}`;
    const res = await fetch(url, {
      headers: { Accept: "application/json", "User-Agent": UA },
      signal: AbortSignal.timeout(9000),
    });
    if (res.ok) {
      const json = (await res.json()) as {
        hits?: Array<{
          title?: string;
          url?: string | null;
          objectID?: string;
          points?: number;
          num_comments?: number;
          story_text?: string | null;
          created_at?: string;
        }>;
      };
      for (const h of json.hits || []) {
        if (!h || typeof h.title !== "string" || !h.title.trim()) continue;
        const hnUrl = `https://news.ycombinator.com/item?id=${h.objectID || ""}`;
        const snippet = `${h.points ?? 0} points Â· ${h.num_comments ?? 0} comments${
          h.created_at ? ` Â· ${String(h.created_at).slice(0, 10)}` : ""
        }`;
        out.push({
          title: `${h.title.trim()} â€” Hacker News`,
          url: h.url && /^https?:\/\//i.test(h.url) ? h.url : hnUrl,
          snippet,
          excerpt: h.story_text ? extractMainText(h.story_text, 1200) : "",
          engine: "hn",
        });
      }
    }
  } catch {
    /* stories failed â€” still try comments */
  }
  try {
    const url =
      `https://hn.algolia.com/api/v1/search?tags=comment&hitsPerPage=${Math.min(Math.max(limit, 3), 5)}` +
      `&query=${encodeURIComponent(topic)}`;
    const res = await fetch(url, {
      headers: { Accept: "application/json", "User-Agent": UA },
      signal: AbortSignal.timeout(9000),
    });
    if (res.ok) {
      const json = (await res.json()) as {
        hits?: Array<{
          comment_text?: string | null;
          story_title?: string | null;
          objectID?: string;
          author?: string;
          created_at?: string;
        }>;
      };
      for (const h of json.hits || []) {
        const text = extractMainText(String(h.comment_text || ""), 700);
        if (text.length < 20) continue;
        out.push({
          title: `${(h.story_title || "Discussion").trim()} â€” HN comment`,
          url: `https://news.ycombinator.com/item?id=${h.objectID || ""}`,
          snippet: `comment by ${h.author || "user"}${
            h.created_at ? ` Â· ${String(h.created_at).slice(0, 10)}` : ""
          }`,
          excerpt: text,
          engine: "hn",
        });
      }
    }
  } catch {
    /* keep whatever the story search returned */
  }
  return out;
}

/** GitHub tool â€” open-source projects / active alternatives with stars. */
async function githubHits(query: string, limit: number): Promise<Hit[]> {
  try {
    // Search with the core topic words â€” intent words like "pricing
    // alternatives" poison a repository search.
    const topic = coreKey(query, 4);
    const url =
      `https://api.github.com/search/repositories?q=${encodeURIComponent(topic)}` +
      `&sort=stars&order=desc&per_page=${Math.min(Math.max(limit, 3), 6)}`;
    const res = await fetch(url, {
      headers: { "User-Agent": UA, Accept: "application/vnd.github+json" },
      signal: AbortSignal.timeout(9000),
    });
    if (!res.ok) return [];
    const json = (await res.json()) as {
      items?: Array<{
        full_name?: string;
        html_url?: string;
        description?: string | null;
        stargazers_count?: number;
        language?: string | null;
        topics?: string[];
        pushed_at?: string;
      }>;
    };
    const out: Hit[] = [];
    for (const r of json.items || []) {
      if (!r || !r.html_url || !r.full_name) continue;
      const snippet = [
        typeof r.stargazers_count === "number" ? `â˜…${r.stargazers_count}` : "",
        r.language || "",
        r.pushed_at ? `updated ${String(r.pushed_at).slice(0, 10)}` : "",
      ]
        .filter(Boolean)
        .join(" Â· ");
      const excerpt = [
        r.description || "",
        (r.topics || []).length ? `Topics: ${(r.topics || []).join(", ")}` : "",
      ]
        .filter(Boolean)
        .join("\n")
        .slice(0, 1200);
      out.push({
        title: `${r.full_name} â€” GitHub`,
        url: r.html_url,
        snippet,
        excerpt,
        engine: "github",
      });
    }
    return out;
  } catch {
    return [];
  }
}

/** Wikipedia tool â€” background on established products/topics (search + intro). */
async function wikiHits(query: string, limit: number): Promise<Hit[]> {
  try {
    // Wikipedia wants a descriptive User-Agent (browser UA gets 429s), and a
    // short topic phrase â€” long queries match random articles.
    const ua = "IdeasAppResearch/1.0 (local research agent; admin@example.local)";
    const topic = coreKey(query, 3);
    const sres = await fetch(
      `https://en.wikipedia.org/w/api.php?action=query&list=search&format=json&srlimit=${Math.min(
        Math.max(limit, 2),
        4
      )}&srsearch=${encodeURIComponent(topic)}`,
      { headers: { "User-Agent": ua, Accept: "application/json" }, signal: AbortSignal.timeout(8000) }
    );
    if (!sres.ok) return [];
    const sj = (await sres.json()) as {
      query?: { search?: Array<{ title?: string }> };
    };
    const titles = (sj.query?.search || [])
      .map((x) => x.title)
      .filter((t): t is string => typeof t === "string" && t.trim().length > 1)
      .slice(0, 3);
    const out: Hit[] = [];
    for (const title of titles) {
      const pageUrl = `https://en.wikipedia.org/wiki/${encodeURIComponent(title.replace(/ /g, "_"))}`;
      let excerpt = "";
      let url = pageUrl;
      try {
        const sumRes = await fetch(
          `https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(title.replace(/ /g, "_"))}`,
          { headers: { "User-Agent": ua, Accept: "application/json" }, signal: AbortSignal.timeout(8000) }
        );
        if (sumRes.ok) {
          const sum = (await sumRes.json()) as {
            extract?: string;
            content_urls?: { desktop?: { page?: string } };
          };
          excerpt = String(sum.extract || "").slice(0, 1200);
          if (sum.content_urls?.desktop?.page) url = sum.content_urls.desktop.page;
        }
      } catch {
        /* fall back to the plain wiki URL */
      }
      out.push({
        title: `${title} â€” Wikipedia`,
        url,
        snippet: excerpt ? excerpt.replace(/\s+/g, " ").slice(0, 180) : "",
        excerpt,
        engine: "wiki",
      });
    }
    return out;
  } catch {
    return [];
  }
}

// ---------------------------------------------------------------------------
// Lead planner â€” decomposes the question into research facets for the agents
// ---------------------------------------------------------------------------

const PLAN_SYSTEM = [
  "You are the lead research planner for a product-ideas assistant.",
  "Break the user's message into focused research facets and write SHORT web search queries for each (max 10 words per query).",
  "Scale the effort to the question:",
  '- "quick": simple look-up or factual question â†’ 1 facet, 1-2 queries.',
  '- "standard": product, market or idea exploration â†’ 2-3 facets, 1-2 queries each.',
  '- "deep": explicit deep-dive, or a many-part question â†’ 3-4 facets, up to 3 queries each.',
  "Useful facets: Competitors (what exists), User complaints (reviews, forums, communities), Pricing (plans, monetisation), Gaps & trends (what is missing or changing).",
  'Each facet has "tools": include "web" always; add "play_store" for app listings + user reviews; add "hn" for builder/user discussions and complaints; add "github" for open-source projects and active alternatives; add "wiki" for background on established products or topics.',
  "Write each query the way a person types it into a search engine. Mention the year for market/trend questions.",
  "Respond with ONE JSON object and NOTHING else â€” no explanation, no markdown fences:",
  '{"complexity":"standard","facets":[{"label":"Competitors","goal":"Which real products exist and what do they offer?","queries":["best ai note taking apps 2026"],"tools":["web","play_store"]}]}',
].join("\n");

const ALLOWED_TOOLS: AgentTool[] = ["web", "play_store", "hn", "github", "wiki"];

function sanitizeTools(raw: unknown): AgentTool[] {
  const tools = (Array.isArray(raw) ? raw : [])
    .map((t) => String(t).toLowerCase().replace(/[-\s]/g, "_"))
    .filter((t): t is AgentTool => (ALLOWED_TOOLS as string[]).includes(t));
  if (!tools.includes("web")) tools.unshift("web");
  return [...new Set(tools)];
}

function sanitizePlan(raw: unknown, question: string): ResearchPlan {
  const complexityRaw = String((raw as { complexity?: unknown })?.complexity || "").toLowerCase();
  const complexity: ResearchPlan["complexity"] =
    complexityRaw === "quick" || complexityRaw === "deep" ? complexityRaw : "standard";
  const maxFacets = complexity === "quick" ? 1 : complexity === "deep" ? 4 : 3;
  const maxQueries = complexity === "quick" ? 1 : complexity === "standard" ? 2 : 3;

  const facets: ResearchFacet[] = [];
  const rawFacets = (raw as { facets?: unknown })?.facets;
  for (const f of Array.isArray(rawFacets) ? rawFacets : []) {
    if (!f || typeof f !== "object") continue;
    const label = String((f as { label?: unknown }).label || "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 40);
    const goal = String((f as { goal?: unknown }).goal || "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 220);
    const queriesRaw = Array.isArray((f as { queries?: unknown }).queries)
      ? ((f as { queries?: unknown[] }).queries as unknown[])
      : [];
    const queries = queriesRaw
      .filter((q): q is string => typeof q === "string" && q.trim().length > 1)
      .map((q) => q.replace(/\s+/g, " ").trim().slice(0, 90))
      .slice(0, maxQueries);
    if (queries.length === 0) continue;
    facets.push({
      id: `facet-${facets.length + 1}`,
      label: label || `Facet ${facets.length + 1}`,
      goal: goal || label || "What the sources say",
      queries,
      tools: sanitizeTools((f as { tools?: unknown }).tools),
    });
    if (facets.length >= maxFacets) break;
  }
  if (facets.length > 0) return { complexity, facets };
  return fallbackPlan(question);
}

function fallbackPlan(question: string): ResearchPlan {
  const key = coreKey(question);
  const qs = fallbackQueries(question).map((q) => q.slice(0, 90));
  const clip = (s: string) => s.replace(/\s+/g, " ").trim().slice(0, 90);
  const facets: ResearchFacet[] = [
    {
      id: "facet-1",
      label: "Competitors",
      goal: "Which real products exist in this space and what do they offer",
      queries: [clip(qs[0] || `best ${key} 2026`)],
      tools: ["web", "play_store"],
    },
    {
      id: "facet-2",
      label: "User complaints",
      goal: "What users complain about and praise in reviews and discussions",
      queries: [clip(qs[1] || `${key} reviews complaints`)],
      tools: ["web", "hn"],
    },
    {
      id: "facet-3",
      label: "Features & pricing",
      goal: "Expected features, pricing signals and gaps",
      queries: [clip(qs[2] || `${key} pricing alternatives`)],
      tools: ["web", "github"],
    },
  ];
  return { complexity: "standard", facets };
}

async function planResearch(
  question: string,
  history: { role: string; content: string }[],
  userId: string
): Promise<ResearchPlan> {
  try {
    const prior = history
      .slice(-6)
      .map((t) => `${t.role === "assistant" ? "Assistant" : "User"}: ${t.content.slice(0, 400)}`)
      .join("\n");
    const messages: ChatMessage[] = [
      { role: "system", content: PLAN_SYSTEM },
      {
        role: "user",
        content: `${prior ? `Conversation so far:\n${prior}\n\n` : ""}Current date: ${new Date()
          .toISOString()
          .slice(0, 10)}\nLatest message:\n${question.slice(0, 1500)}`,
      },
    ];
    const attempt = await logAiUsage({
      userId,
      kind: "research-planner",
      tokensIn: estimateTokens(PLAN_SYSTEM.length + question.length + prior.length),
    }).catch(() => null);
    const raw = await chat(messages, {
      temperature: 0.2,
      maxTokens: 900,
      userId,
      timeoutMs: 30000,
    });
    await completeAiUsage(attempt, estimateTokens(raw.length));
    if (!/[\[{]/.test(raw)) {
      console.warn("[research] planner returned no JSON â€” using fallback plan");
      return fallbackPlan(question);
    }
    const json = parseJsonLoose<{ complexity?: unknown; facets?: unknown }>(raw);
    return sanitizePlan(json, question);
  } catch (err) {
    console.warn(
      "[research] planner failed â€” using fallback plan:",
      err instanceof Error ? err.message : err
    );
    return fallbackPlan(question);
  }
}

// ---------------------------------------------------------------------------
// Evidence helpers: relevance-ranked excerpts + per-facet analyst lenses
// ---------------------------------------------------------------------------

/** Pick the sentences of a page most relevant to the facet's terms (instead
 * of blindly taking the first N chars) â€” denser evidence for the analyst. */
function pickRelevant(text: string, terms: string[], maxChars: number): string {
  const t = String(text || "").replace(/\s+/g, " ").trim();
  if (!t) return "";
  if (t.length <= maxChars) return t;
  const sentences = t.split(/(?<=[.!?])\s+/).filter((s) => s.length > 2);
  if (sentences.length <= 3) return t.slice(0, maxChars);
  const scored = sentences.map((s, i) => {
    const low = s.toLowerCase();
    let score = terms.reduce((n, term) => (low.includes(term) ? n + 1 : n), 0);
    if (/\d/.test(s)) score += 0.5; // prices, dates, counts are usually signal
    score -= i * 0.01; // mild preference for earlier context
    return { s, i, score };
  });
  const keep = new Set<number>();
  let used = 0;
  for (const x of [...scored].sort((a, b) => b.score - a.score)) {
    if (used + x.s.length > maxChars) continue;
    keep.add(x.i);
    used += x.s.length;
    if (used >= maxChars * 0.9) break;
  }
  if (keep.size === 0) return t.slice(0, maxChars);
  return [...keep]
    .sort((a, b) => a - b)
    .map((i) => sentences[i])
    .join(" ")
    .slice(0, maxChars);
}

/** Significant search terms for a facet (used by pickRelevant). */
function facetTerms(facet: ResearchFacet): string[] {
  const seen = new Set<string>();
  const words = `${facet.label} ${facet.goal} ${facet.queries.join(" ")}`
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/);
  for (const w of words) {
    if (w.length > 3 && !STOP.has(w)) seen.add(w);
    if (seen.size >= 12) break;
  }
  return [...seen];
}

/** What an analyst should hunt for in this kind of facet (playbook line). */
function facetLens(facet: ResearchFacet): string {
  const l = `${facet.label} ${facet.goal}`.toLowerCase();
  if (/competitor|player|exist|landscape|market overview/.test(l)) {
    return "Name every concrete product found (company + product + price/tier if the sources give it) and what each is known for.";
  }
  if (/complain|review|problem|pain|feedback|voice|user/.test(l)) {
    return "Focus on recurring user complaints and praise in their own words â€” use short verbatim quotes from reviews/comments.";
  }
  if (/pric|monet|revenue|cost|plan|tier/.test(l)) {
    return "Give exact price points, free-tier limits and the monetisation model (subscription / usage / ads) with numbers.";
  }
  if (/gap|trend|future|missing|opportun/.test(l)) {
    return "Focus on what is missing, underserved segments, growth signals and market-size figures with dates.";
  }
  if (/feature|capab|expect|mvp/.test(l)) {
    return "Focus on concrete features end users name as must-have vs nice-to-have.";
  }
  return "";
}

// ---------------------------------------------------------------------------
// Researcher agent â€” one facet: search â†’ read â†’ extract structured findings
// ---------------------------------------------------------------------------

const EXTRACT_SYSTEM = [
  "You are a research analyst agent. Read the numbered sources and extract dense, factual findings.",
  "Rules:",
  "- Each finding is ONE short claim (max 30 words) grounded in the sources, with the source ids it comes from.",
  "- quote: the verbatim phrase (max 25 words) from the source that best proves the claim, copied exactly from the source text â€” never paraphrase; skip when there is no good quote.",
  "- Never invent facts, numbers, prices or names that are not in the sources. If the sources are thin, return fewer findings.",
  "- followUps: up to 2 short search queries that close the biggest remaining gap (max 10 words each).",
  "- features: concrete product features named in the sources (max 6) â€” only when the sources are about an app or product.",
  'Respond with ONE JSON object and NOTHING else: {"findings":[{"claim":"...","sources":[1,2],"quote":"..."}],"followUps":["..."],"features":["..."]}',
].join("\n");

type ExtractResult = {
  findings: AgentFinding[];
  followUps: string[];
  features: string[];
};

function sanitizeExtract(raw: unknown, validIds: Set<number>): ExtractResult {
  const j = (raw || {}) as { findings?: unknown; followUps?: unknown; features?: unknown };
  const findings = (Array.isArray(j.findings) ? j.findings : [])
    .filter(
      (f): f is { claim?: unknown; sources?: unknown; quote?: unknown } =>
        !!f && typeof f === "object"
    )
    .map((f) => ({
      claim: String(f.claim || "").replace(/\s+/g, " ").trim().slice(0, 260),
      sources: (Array.isArray(f.sources) ? f.sources : [])
        .map((n) => Number(n))
        .filter((n) => validIds.has(n)),
      quote: String(f.quote || "").replace(/\s+/g, " ").trim().slice(0, 160) || undefined,
    }))
    .filter((f) => f.claim.length > 8 && f.sources.length > 0)
    .slice(0, 6);
  const followUps = (Array.isArray(j.followUps) ? j.followUps : [])
    .filter((q): q is string => typeof q === "string" && q.trim().length > 3)
    .map((q) => q.replace(/\s+/g, " ").trim().slice(0, 90))
    .filter((q, i, arr) => arr.indexOf(q) === i)
    .slice(0, 2);
  const features = (Array.isArray(j.features) ? j.features : [])
    .filter((f): f is string => typeof f === "string" && f.trim().length > 2)
    .map((f) => f.replace(/\s+/g, " ").trim().slice(0, 90))
    .filter((f, i, arr) => arr.indexOf(f) === i)
    .slice(0, 6);
  return { findings, followUps, features };
}

async function extractFindings(
  facet: ResearchFacet,
  question: string,
  corpus: string,
  validIds: Set<number>,
  userId: string
): Promise<ExtractResult | null> {
  const lens = facetLens(facet);
  const userContent =
    `Research facet: ${facet.label}\nGoal: ${facet.goal}\n` +
    (lens ? `Facet focus: ${lens}\n` : "") +
    `Context: ${question.slice(0, 500)}\n\nSources:\n${corpus}`;
  const attempt = await logAiUsage({
    userId,
    kind: "research-analyst",
    tokensIn: estimateTokens(EXTRACT_SYSTEM.length + userContent.length),
  }).catch(() => null);
  try {
    const ask = (maxTokens: number, timeoutMs: number) =>
      chat(
        [
          { role: "system", content: EXTRACT_SYSTEM },
          { role: "user", content: userContent },
        ],
        // Reasoning models spend tokens on hidden reasoning before the JSON â€”
        // 500 was all reasoning (empty content); 1200 leaves room for both.
        { temperature: 0.2, maxTokens, userId, timeoutMs }
      );
    let raw: string;
    try {
      raw = await ask(1200, 40000);
    } catch (err) {
      // A reasoning model can still burn the whole budget on hidden reasoning
      // (empty content). One quick retry with a bigger budget covers that.
      const m = err instanceof Error ? err.message : "";
      if (!/empty response/i.test(m)) throw err;
      raw = await ask(2000, 25000);
    }
    await completeAiUsage(attempt, estimateTokens(raw.length));
    if (!/[\[{]/.test(raw)) return null;
    return sanitizeExtract(parseJsonLoose(raw), validIds);
  } catch (err) {
    console.warn(
      `[research] analyst ${facet.id} failed:`,
      err instanceof Error ? err.message.slice(0, 160) : err
    );
    return null;
  }
}

// ---------------------------------------------------------------------------
// Lead critic â€” reviews round-one findings and names what is still missing
// ---------------------------------------------------------------------------

const CRITIC_SYSTEM = [
  "You are the research lead reviewing round-one findings from your researcher agents.",
  "Decide whether they answer the user's question, and name the 1-2 highest-value gaps a quick extra search could close.",
  "Only ask for a follow-up query when it is specific and would add NEW facts (e.g. a price point, a named competitor, a recent number).",
  'Respond with ONE JSON object and NOTHING else: {"gaps":["open question still unanswered"],"queries":["short search query"]}',
].join("\n");

type Critique = { gaps: string[]; queries: string[] };

function sanitizeCritique(raw: unknown): Critique {
  const j = (raw || {}) as { gaps?: unknown; queries?: unknown };
  const clean = (arr: unknown, max: number, len: number): string[] =>
    (Array.isArray(arr) ? arr : [])
      .filter((x): x is string => typeof x === "string" && x.trim().length > 3)
      .map((x) => x.replace(/\s+/g, " ").trim().slice(0, len))
      .filter((x, i, a) => a.indexOf(x) === i)
      .slice(0, max);
  return { gaps: clean(j.gaps, 3, 140), queries: clean(j.queries, 2, 90) };
}

async function critique(
  question: string,
  facets: FacetFindings[],
  userId: string
): Promise<Critique | null> {
  try {
    const summary = facets
      .filter((f) => f.findings.length > 0)
      .map((f) => `### ${f.label}\n${f.findings.slice(0, 6).map((x) => `- ${x.claim}`).join("\n")}`)
      .join("\n\n")
      .slice(0, 5000);
    if (!summary) return null;
    const userContent = `Question:\n${question.slice(0, 800)}\n\nRound-one findings:\n${summary}\n\nWhat is still missing?`;
    const attempt = await logAiUsage({
      userId,
      kind: "research-lead",
      tokensIn: estimateTokens(CRITIC_SYSTEM.length + userContent.length),
    }).catch(() => null);
    const raw = await chat(
      [
        { role: "system", content: CRITIC_SYSTEM },
        { role: "user", content: userContent },
      ],
      { temperature: 0.2, maxTokens: 800, userId, timeoutMs: 30000 }
    );
    await completeAiUsage(attempt, estimateTokens(raw.length));
    if (!/[\[{]/.test(raw)) return null;
    return sanitizeCritique(parseJsonLoose(raw));
  } catch {
    return null;
  }
}

type AgentCtx = {
  question: string;
  registry: SourceRegistry;
  userId: string;
  deadline: number;
  budget: { searches: number; maxSearches: number; pages: number; maxPages: number };
  emit: (agent: ResearchAgent) => void;
};

async function runResearcher(
  facet: ResearchFacet,
  round: number,
  ctx: AgentCtx
): Promise<FacetFindings> {
  const id = round > 1 ? `${facet.id}-r${round}` : facet.id;
  const label = round > 1 ? `${facet.label} (follow-up)` : facet.label;
  const state = (st: ResearchAgent["state"], note?: string, findings?: number) =>
    ctx.emit({ id, label, state: st, note, findings, round });
  const empty: FacetFindings = {
    facetId: facet.id,
    label,
    findings: [],
    features: [],
    followUps: [],
    sourceIds: [],
    round,
  };

  try {
    const extraTools: string[] = [];
    if (facet.tools.includes("play_store")) extraTools.push("Play Store");
    if (facet.tools.includes("hn")) extraTools.push("HN");
    if (facet.tools.includes("github")) extraTools.push("GitHub");
    if (facet.tools.includes("wiki")) extraTools.push("Wikipedia");
    state(
      "searching",
      `Searching ${facet.queries.length} quer${facet.queries.length === 1 ? "y" : "ies"}${
        extraTools.length ? ` + ${extraTools.join(" + ")}` : ""
      }â€¦`
    );
    const hits: Hit[] = [];

    if (facet.tools.includes("web")) {
      for (const q of facet.queries) {
        if (Date.now() > ctx.deadline || ctx.budget.searches >= ctx.budget.maxSearches) break;
        ctx.budget.searches += 1;
        const res = await searchWeb(q, 5).catch(() => []);
        for (const r of res) {
          // Skip dead-end hosts (tube/social/paywalled storefronts) for web
          // search hits â€” Play Store arrives through its own tool.
          if (SKIP_HOST.test(domainOf(r.url))) continue;
          // Drop marketplace/encyclopedia/country-economy noise for competitor
          // research (Wikipedia stays only for facets using the wiki tool).
          if (
            isOffTopicSource(r.url, { allowEncyclopedia: facet.tools.includes("wiki") }) ||
            isEconomyStatTitle(r.title)
          ) {
            continue;
          }
          hits.push({ title: r.title, url: r.url, snippet: r.snippet, engine: "web" });
        }
      }
    }
    if (facet.tools.includes("play_store") && Date.now() < ctx.deadline) {
      ctx.budget.searches += 1;
      hits.push(...(await playStoreHits(facet.queries[0], 4)));
    }
    if (facet.tools.includes("hn") && Date.now() < ctx.deadline) {
      ctx.budget.searches += 1;
      hits.push(...(await hnHits(facet.queries[0], 5)));
    }
    if (facet.tools.includes("github") && Date.now() < ctx.deadline) {
      ctx.budget.searches += 1;
      hits.push(...(await githubHits(facet.queries[0], 4)));
    }
    if (facet.tools.includes("wiki") && Date.now() < ctx.deadline) {
      ctx.budget.searches += 1;
      hits.push(...(await wikiHits(facet.queries[0], 3)));
    }
    if (hits.length === 0) {
      state("done", "No results", 0);
      return empty;
    }

    // Rank hits for this facet, keeping pre-filled excerpts (Play Store
    // descriptions / HN story text) alongside the web results.
    const excerptByKey = new Map<string, string>();
    for (const h of hits) if (h.excerpt) excerptByKey.set(normKey(h.url), h.excerpt);
    const rankedAll = rankCandidates(
      facet.queries,
      hits.map<WebResult>((h) => ({ title: h.title, url: h.url, snippet: h.snippet }))
    );
    // Core-topic relevance filter: meta-search engines answer loose queries
    // with noise ("UK singles chart" for "note taking reviews complaints").
    // Keep only hits whose TITLE or SNIPPET contains a core-topic word as a
    // real word token â€” page excerpts match too loosely ("note that ...").
    const topicWords = coreKey(facet.queries.join(" "), 6)
      .split(/\s+/)
      .filter((w) => w.length > 2);
    const wordMatch = (text: string, term: string): boolean =>
      text
        .toLowerCase()
        .replace(/[^a-z0-9\s]/g, " ")
        .split(/\s+/)
        .some((w) => w.length > 0 && w.includes(term));
    const ranked =
      topicWords.length === 0
        ? rankedAll
        : rankedAll.filter((r) => topicWords.some((t) => wordMatch(`${r.title} ${r.snippet}`, t)));
    // Never let the filter starve an agent that did get hits.
    const finalRanked = ranked.length > 0 ? ranked : rankedAll;

    const readLimit = round > 1 ? 2 : 3;
    const toRead = finalRanked
      .filter(
        (r) =>
          !excerptByKey.has(normKey(r.url)) &&
          !SKIP_HOST.test(domainOf(r.url)) &&
          !SKIP_PATH.test(r.url)
      )
      .slice(0, readLimit);
    if (toRead.length > 0) {
      state("reading", `Reading ${toRead.length} page${toRead.length === 1 ? "" : "s"}â€¦`);
      const texts = await Promise.allSettled(
        toRead.map(async (r) => {
          if (Date.now() > ctx.deadline || ctx.budget.pages >= ctx.budget.maxPages) return "";
          ctx.budget.pages += 1;
          return readPage(r.url, 2200);
        })
      );
      toRead.forEach((r, i) => {
        const got = texts[i];
        if (got && got.status === "fulfilled" && got.value) {
          excerptByKey.set(normKey(r.url), got.value);
        }
      });
    }

    // Register the strongest hits in the shared registry ([1]..[n]).
    const sourceIds: number[] = [];
    for (const r of finalRanked.slice(0, 6)) {
      const src = ctx.registry.add({
        title: r.title,
        url: r.url,
        snippet: r.snippet,
        excerpt: excerptByKey.get(normKey(r.url)) || "",
      });
      if (src && !sourceIds.includes(src.id)) sourceIds.push(src.id);
    }
    if (sourceIds.length === 0) {
      state("done", "No usable sources", 0);
      return empty;
    }

    state(
      "analysing",
      `Synthesising ${sourceIds.length} source${sourceIds.length === 1 ? "" : "s"}â€¦`
    );
    // Give the analyst the facet-relevant sentences of each source (not the
    // first N chars): prices, complaints and numbers survive the clip.
    const terms = facetTerms(facet);
    let corpus = "";
    for (const sid of sourceIds) {
      const s = ctx.registry.get(sid);
      if (!s) continue;
      const text = pickRelevant(s.excerpt || s.snippet || "", terms, 1100);
      const block = `[${s.id}] ${s.title} â€” ${s.domain}\n${s.url}\n${text}\n\n`;
      if (corpus.length + block.length > 8000) break;
      corpus += block;
    }

    const validIds = new Set(sourceIds);
    const extracted = await extractFindings(facet, ctx.question, corpus, validIds, ctx.userId);
    let findings = extracted?.findings ?? [];
    if (findings.length === 0) {
      // Fallback: top source snippets keep the writer grounded even when the
      // analyst model is unavailable. The snippet is verbatim source text, so
      // it doubles as the quote.
      findings = sourceIds.slice(0, 3).map((sid) => {
        const s = ctx.registry.get(sid);
        const text = (s?.snippet || s?.excerpt || "").replace(/\s+/g, " ").trim().slice(0, 180);
        const label = s && !/^https?:\/\//i.test(s.title) ? s.title : s?.domain || "Source";
        return { claim: `${label}: ${text}`, sources: [sid], quote: text.slice(0, 140) || undefined };
      });
    }

    state("done", undefined, findings.length);
    return {
      facetId: facet.id,
      label,
      findings,
      features: extracted?.features ?? [],
      followUps: extracted?.followUps ?? [],
      sourceIds,
      round,
    };
  } catch (err) {
    console.warn("[research] agent failed:", err instanceof Error ? err.message : err);
    state("failed", "Agent failed");
    return empty;
  }
}

// ---------------------------------------------------------------------------
// Lead: compress what the agents learned into the writer's context
// ---------------------------------------------------------------------------

function buildAgentContext(
  registry: SourceRegistry,
  facets: FacetFindings[],
  gaps: string[] = [],
  budget = 14000
): { context: string; sources: ResearchSource[]; findingsCount: number } {
  const all = registry.all();
  const header =
    "WEB RESEARCH â€” your research team's condensed findings plus the numbered sources. Cite sources inline as [1], [2], â€¦ (only these numbers exist).";

  // 1) Numbered sources first, so included ids are fixed before claims cite them.
  const sourceBlocks: string[] = [];
  const included: ResearchSource[] = [];
  let used = header.length;
  for (const s of all) {
    const block =
      `[${s.id}] ${s.title} â€” ${s.domain}\nURL: ${s.url}\n` +
      (s.snippet ? `Snippet: ${s.snippet}\n` : "");
    if (used + block.length > budget * 0.6) break;
    sourceBlocks.push(block);
    included.push(s);
    used += block.length;
  }
  if (included.length === 0) return { context: "", sources: [], findingsCount: 0 };
  const includedIds = new Set(included.map((s) => s.id));

  // 2) Team findings (claims with [n] refs filtered to included sources).
  const teamLines: string[] = [];
  let findingsCount = 0;
  let findingsUsed = 0;
  const findingsBudget = Math.floor(budget * 0.35);
  for (const f of facets) {
    const lines: string[] = [];
    for (const claim of f.findings) {
      const ids = claim.sources.filter((n) => includedIds.has(n));
      if (ids.length === 0) continue;
      const quote = claim.quote
        ? ` â€” â€œ${claim.quote.replace(/\s+/g, " ").trim().slice(0, 140)}â€`
        : "";
      const line = `- ${claim.claim.replace(/\s+/g, " ").trim()} ${ids
        .map((n) => `[${n}]`)
        .join("")}${quote}`;
      if (findingsUsed + line.length > findingsBudget) break;
      lines.push(line);
      findingsUsed += line.length;
      findingsCount += 1;
    }
    if (lines.length) teamLines.push(`### ${f.label}\n${lines.join("\n")}`);
  }
  const features: string[] = [];
  for (const f of facets) {
    for (const x of f.features) if (!features.includes(x)) features.push(x);
  }

  const parts = [header];
  if (teamLines.length) parts.push(`Team findings:\n${teamLines.join("\n\n")}`);
  if (gaps.length) {
    parts.push(
      `Gaps the round-one evidence did not answer (say so briefly if relevant):\n${gaps
        .slice(0, 3)
        .map((g) => `- ${g}`)
        .join("\n")}`
    );
  }
  if (features.length) {
    parts.push(`Product features named in the sources: ${features.slice(0, 12).join("; ")}`);
  }
  parts.push(`Sources:\n${sourceBlocks.join("\n")}`);
  return { context: parts.join("\n\n"), sources: included, findingsCount };
}

export type ResearchOpts = {
  history?: { role: string; content: string }[];
  userId: string;
  onProgress?: (message: string) => void;
  onAgent?: (agent: ResearchAgent) => void;
  /** Whole research phase (plan + agents + follow-ups) must finish inside this. */
  deadlineMs?: number;
};

/**
 * Run the research team: lead plans â†’ researcher agents work in parallel â†’
 * optional follow-up round (deep questions only) â†’ numbered sources +
 * condensed team findings for the writer. Null when nothing usable came back.
 */
export async function runWebResearch(
  question: string,
  opts: ResearchOpts
): Promise<ResearchOutcome | null> {
  // Leave room for the writer stream inside the route's budget. 78s lets a
  // reasoning-model planner + analysts + critic + follow-up round all fit.
  const deadline = Date.now() + (opts.deadlineMs ?? 78000);
  const { userId } = opts;
  const progress = (m: string) => opts.onProgress?.(m);

  const registry = new SourceRegistry();
  const agents: ResearchAgent[] = [];
  const emit = (agent: ResearchAgent) => {
    const i = agents.findIndex((a) => a.id === agent.id);
    if (i >= 0) agents[i] = agent;
    else agents.push(agent);
    opts.onAgent?.(agent);
  };
  const ctx: AgentCtx = {
    question,
    registry,
    userId,
    deadline,
    budget: { searches: 0, maxSearches: 18, pages: 0, maxPages: 14 },
    emit,
  };

  const plan = await planResearch(question, opts.history ?? [], userId);
  progress(`Research plan (${plan.complexity}): ${plan.facets.map((f) => f.label).join(" Â· ")}`);

  // Round 1 â€” every facet runs as its own researcher agent (bounded concurrency).
  const round1 = (await mapLimit(plan.facets, 3, (f) => runResearcher(f, 1, ctx))).filter(
    (x): x is FacetFindings => !!x
  );

  // Round 2 â€” gap chasing. A lead "critic" pass reviews the round-one findings
  // and names what is still missing; its queries (plus the analysts' own
  // follow-ups) become a short second round while time and budget allow.
  const findings: FacetFindings[] = [...round1];
  const gaps: string[] = [];
  if (plan.complexity !== "quick" && Date.now() < deadline - 25000) {
    const crit = await critique(question, round1, userId).catch(() => null);
    if (crit) gaps.push(...crit.gaps);
    const followUps: string[] = [];
    for (const q of crit?.queries ?? []) if (!followUps.includes(q)) followUps.push(q);
    for (const r of round1) {
      for (const q of r.followUps) if (!followUps.includes(q)) followUps.push(q);
    }
    const take = followUps.slice(0, 2);
    if (
      take.length &&
      ctx.budget.searches < ctx.budget.maxSearches &&
      ctx.budget.pages < ctx.budget.maxPages
    ) {
      progress(`Follow-up round: chasing ${take.length} gap${take.length === 1 ? "" : "s"}â€¦`);
      const followFacets: ResearchFacet[] = take.map((q, i) => ({
        id: `follow-${i + 1}`,
        label: `Follow-up ${i + 1}`,
        goal: "Close a gap found in round one",
        queries: [q],
        tools: ["web"],
      }));
      const round2 = (await mapLimit(followFacets, 2, (f) => runResearcher(f, 2, ctx))).filter(
        (x): x is FacetFindings => !!x
      );
      findings.push(...round2);
    }
  }

  const built = buildAgentContext(registry, findings, gaps);
  if (built.sources.length === 0) {
    progress("Search engines returned no results â€” answering without web sources.");
    return null;
  }
  const pagesRead = built.sources.filter((s) => s.excerpt).length;
  progress(
    `Research ready â€” ${built.sources.length} source${built.sources.length === 1 ? "" : "s"}${
      built.findingsCount
        ? `, ${built.findingsCount} finding${built.findingsCount === 1 ? "" : "s"}`
        : ""
    }${pagesRead ? `, ${pagesRead} page${pagesRead === 1 ? "" : "s"} read` : ""}.`
  );

  return {
    queries: plan.facets.flatMap((f) => f.queries),
    sources: built.sources,
    context: built.context,
    pagesRead,
    agents,
    findingsCount: built.findingsCount,
    complexity: plan.complexity,
    facets: plan.facets.map((f) => f.label),
    gaps,
  };
}

