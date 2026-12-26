/**
 * Idea review panel — phase 1 of the "Idea Room".
 *
 * One idea candidate (a scanned Play Store opportunity, later any source)
 * goes through five specialist lenses in parallel. Each specialist gathers a
 * little fresh evidence with the research team's own tools (web search, Play
 * Store apps + helpful reviews, Hacker News), reads the deterministic evidence
 * packet facts, and returns a structured review: verdict, evidence-cited
 * claims, proposed feature adds/cuts/keeps, and questions only the founder
 * can answer. A lead synthesis then merges the five into one plan with named
 * disagreements and open questions.
 *
 * Grounding rules mirror the scorecard: never invent numbers/quotes/apps; the
 * packet's standing unknowns (retention, DAU/MAU, CAC/LTV, competitor revenue)
 * must stay unknown. Shared SourceRegistry gives every claim a [n] citation.
 *
 * Fails soft: a specialist that errors is reported failed; the panel still
 * returns the rest. Throws only when no specialist answered at all.
 */
import { chat, fallbackTarget, parseJsonLoose, type AiTarget } from "@/lib/ai";
import { completeAiUsage, estimateTokens, logAiUsage } from "@/lib/usage";
import { searchWeb } from "./websearch";
import {
  hnHits,
  mapLimit,
  playStoreHits,
  SourceRegistry,
  type Hit,
} from "./research-agents";
import type { ResearchSource } from "./research";
import type {
  IdeaReview,
  IdeaReviewAgent,
  IdeaReviewAgentResult,
  IdeaReviewAnswer,
  IdeaReviewClaim,
  IdeaReviewDisagreement,
  IdeaReviewFeature,
  IdeaReviewVerdict,
  SourceRef,
} from "./types";

export type IdeaCandidate = {
  title: string;
  keyword: string;
  category?: string | null;
  /** One-paragraph pitch (scorecard summary / listing summary). */
  pitch?: string | null;
  /** Deterministic evidence-packet lines given to every specialist. */
  facts?: string[];
  /** Standing unknowns — must not be filled in from Play data. */
  unknowns?: string[];
};

export type IdeaReviewOpts = {
  userId: string;
  onProgress?: (message: string) => void;
  onAgent?: (agent: IdeaReviewAgent) => void;
  /**
   * Founder answers given on an earlier panel run — re-runs keep them as
   * facts (never discarded) and continue the revision numbering.
   */
  priorAnswers?: IdeaReviewAnswer[];
  /** Revision number of the review being replaced (0/undefined = none). */
  priorRevision?: number;
};

type LensTool = "web" | "play_store" | "hn";

type Lens = {
  id: string;
  label: string;
  lens: string;
  charge: string;
  queries: (c: IdeaCandidate) => string[];
  tools: LensTool[];
};

const LENSES: Lens[] = [
  {
    id: "market",
    label: "Market & rivals",
    lens: "market and competition",
    charge:
      "Name the closest alternatives a user would compare this with, how crowded the space is, and where a real wedge exists for a newcomer.",
    queries: (c) => [`best ${c.keyword} apps 2026`, `${c.keyword} app alternatives comparison`],
    tools: ["web", "play_store"],
  },
  {
    id: "voice",
    label: "Real user voice",
    lens: "real user complaints and praise",
    charge:
      "What users actually complain about and praise in these apps — use the review quotes in the evidence and the Play Store reviews you fetch; quote verbatim where possible.",
    queries: (c) => [`${c.keyword} app reviews complaints`, `${c.keyword} app`],
    tools: ["play_store", "hn"],
  },
  {
    id: "money",
    label: "Monetisation",
    lens: "pricing and monetisation",
    charge:
      "How the apps in this space charge (tiers, trials, IAP, ads) using only prices the evidence shows, and the cleanest way this idea could earn money.",
    queries: (c) => [`${c.keyword} app pricing plans`, `${c.keyword} app cost per month`],
    tools: ["web", "play_store"],
  },
  {
    id: "build",
    label: "Build feasibility",
    lens: "build feasibility and scope",
    charge:
      "What an MVP needs, which parts are hard or expensive (data sources, platform rules, AI cost), and which features to cut from the first version.",
    queries: (c) => [`how to build ${c.keyword} app mvp`],
    tools: ["web", "hn"],
  },
  {
    id: "risk",
    label: "Risk & positioning",
    lens: "risk, moat and positioning",
    charge:
      "Platform dependence, privacy/legal/copyright risk, copycats, and what would make this undefendable — or a clear no-go.",
    queries: (c) => [`${c.keyword} app privacy legal risk`],
    tools: ["web", "hn"],
  },
];

const REVIEW_SYSTEM = [
  "You are one specialist on a five-person idea-review panel. You judge ONE product idea through ONE lens.",
  "Ground every claim in the IDEA EVIDENCE (deterministic facts about the opportunity) or the NUMBERED SOURCES you are given.",
  "Rules:",
  "- Never invent numbers, prices, app names, quotes or reviews. If the evidence does not say it, do not claim it.",
  "- The KNOWN UNKNOWNS (retention, DAU/MAU, CAC/LTV, competitor revenue) must stay unknown — never estimate them.",
  "- Cite the numbered sources that support each claim; use an empty sources array when the claim rests on the idea evidence itself.",
  '- Feature proposals must be small, buildable and tied to the evidence: action "add" (a new feature), "cut" (drop or defer something the idea implies), or "keep" (a core piece worth keeping).',
  "- Questions are only for things the founder must answer (target user, platform, budget, unfair advantage) — never questions the evidence already answers.",
  'Respond with ONE JSON object and NOTHING else: {"verdict":"go|caution|stop","summary":"2-3 sentences through your lens","claims":[{"text":"...","sources":[1]}],"features":[{"action":"add|cut|keep","feature":"short feature name","why":"one sentence","sources":[1]}],"questions":["..."]}',
].join("\n");

const LEAD_SYSTEM = [
  "You are the lead synthesist of an idea-review panel. Five specialists reviewed the same product idea through their own lenses.",
  "Merge their work into one decision-ready brief for the founder.",
  "Rules:",
  "- Never invent facts, numbers, apps or quotes beyond what the specialists reported. Keep their numbered source citations.",
  "- Surface REAL disagreements (e.g. Monetisation wants subscription-first while Real user voice says pricing complaints dominate) — do not invent conflict where there is none. Always include the disagreements key (an empty array is fine when the specialists agree).",
  "- The feature plan is the recommended MVP scope: at most 6 entries, ordered most-important first, each add/cut/keep. Never list the same feature twice (no duplicate add/cut rows).",
  "- If FOUNDER ANSWERS are on record they are settled facts: the plan, features and pitch must follow them and the questions must not re-ask anything they answer.",
  "- Write \"pitch\" as real 2-3 sentence product prose for the founder — what it is, who it is for, why it wins and how it makes money — never a list of labelled fragments.",
  "- Questions are only what the founder must decide or reveal (target user, platform, budget, advantage): at most 3, each about a DIFFERENT decision — never ask two questions that amount to the same thing.",
  'Respond with ONE JSON object and NOTHING else: {"headline":"one-sentence verdict for the founder","verdict":"go|caution|stop","pitch":"2-3 sentence pitch","featurePlan":[{"action":"add|cut|keep","feature":"...","why":"...","sources":[1]}],"disagreements":[{"topic":"...","sides":[{"agent":"specialist label","view":"..."},{"agent":"specialist label","view":"..."}]}],"questions":["..."]}',
].join("\n");

/**
 * Collapse whitespace and clip to `max` at a WORD boundary (never mid-word,
 * never mid-sentence when a space is nearby) — the old hard slice cut
 * headlines mid-sentence with no ellipsis.
 */
function cleanText(raw: unknown, max: number): string {
  const t = String(raw ?? "").replace(/\s+/g, " ").trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max);
  const sp = cut.lastIndexOf(" ");
  const base = sp > max * 0.6 ? cut.slice(0, sp) : cut;
  return base.replace(/[\s,;:.!?–—-]+$/u, "") + "…";
}

function normVerdict(raw: unknown): IdeaReviewVerdict {
  const v = String(raw ?? "").toLowerCase();
  return v === "go" || v === "stop" ? (v as IdeaReviewVerdict) : "caution";
}

function normAction(raw: unknown): IdeaReviewFeature["action"] {
  const a = String(raw ?? "").toLowerCase();
  return a === "cut" || a === "keep" ? (a as IdeaReviewFeature["action"]) : "add";
}

function validSourceIds(raw: unknown, valid: Set<number>): number[] {
  if (!Array.isArray(raw)) return [];
  const ids = raw
    .map((n) => Number(n))
    .filter((n) => Number.isInteger(n) && valid.has(n));
  return [...new Set(ids)].slice(0, 4);
}

function sanitizeClaims(raw: unknown, valid: Set<number>, max = 4): IdeaReviewClaim[] {
  if (!Array.isArray(raw)) return [];
  const out: IdeaReviewClaim[] = [];
  for (const entry of raw) {
    const o = (entry ?? {}) as { text?: unknown; sources?: unknown };
    const text = cleanText(o.text, 400);
    if (text.length < 8) continue;
    out.push({ text, sources: validSourceIds(o.sources, valid) });
    if (out.length >= max) break;
  }
  return out;
}

function sanitizeFeatures(raw: unknown, valid: Set<number>, max = 4): IdeaReviewFeature[] {
  if (!Array.isArray(raw)) return [];
  const out: IdeaReviewFeature[] = [];
  const seen = new Set<string>();
  for (const entry of raw) {
    const o = (entry ?? {}) as { action?: unknown; feature?: unknown; why?: unknown; sources?: unknown };
    const feature = cleanText(o.feature, 260);
    if (feature.length < 3) continue;
    // Dedupe by normalised name — the lead sometimes repeats a cut/add row
    // ("Cut: Massive character library" twice). First occurrence wins.
    const key = feature.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      action: normAction(o.action),
      feature,
      why: cleanText(o.why, 480),
      sources: validSourceIds(o.sources, valid),
    });
    if (out.length >= max) break;
  }
  return out;
}

const Q_STOP = new Set([
  "the", "a", "an", "is", "are", "was", "were", "be", "been", "do", "does", "did",
  "you", "your", "yours", "we", "our", "they", "their", "it", "its", "this", "that",
  "these", "those", "of", "to", "in", "on", "for", "and", "or", "with", "by", "at",
  "from", "as", "if", "will", "would", "should", "could", "can", "what", "which",
  "how", "when", "where", "why", "about", "into", "than", "then", "there", "have",
  "has", "had", "not", "no", "yes", "one", "first", "exactly", "really", "main",
]);

function questionTokens(q: string): Set<string> {
  const words = q
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length > 2 && !Q_STOP.has(w))
    .map((w) => (w.length > 4 && w.endsWith("s") ? w.slice(0, -1) : w));
  return new Set(words);
}

/** Coarse intent bucket so "Who is the paying user?" and "Who is the target user?" collide. */
function questionBucket(q: string): "audience" | "money" | "platform" | "advantage" | null {
  const s = q.toLowerCase();
  if (
    /\b(who|whom|target (user|audience|customer|segment|market)|primary (user|audience|customer)|audience|persona|paying (user|customer)|customer segment)\b/.test(
      s
    )
  )
    return "audience";
  if (/\b(monet\w*|pric\w*|paywall|revenue|subscri\w*|tier|charge|earn|how much|paid|free vs|iap|ads?)\b/.test(s))
    return "money";
  if (/\b(platform|android|ios|iphone|web|desktop|app store|play store)\b/.test(s)) return "platform";
  if (/\b(advantage|moat|differenti\w*|unfair|edge over|competitor)\b/.test(s)) return "advantage";
  return null;
}

/** Coarse subject of a disagreement or answer ("money" / "audience" / "platform"). */
function disagreementBucket(text: string): "audience" | "money" | "platform" | null {
  const s = text.toLowerCase();
  if (
    /\b(monet\w*|pric\w*|pay|pays|paying|payment\w*|paywall|revenue|subscri\w*|tier\w*|charge\w*|paid|ads?|business model|iap|earn\w*|credit packs?|freemium)\b/.test(
      s
    )
  )
    return "money";
  if (
    /\b(who (?:it|this|the (?:app|product|idea|tool|service)) (?:is for|serves)|target (?:user|audience|customer)|audience|persona|demographic|consumer chatters|b2b|b2c)\b/.test(
      s
    )
  )
    return "audience";
  if (/\b(platform|android|ios|mobile vs|web vs|app store|play store)\b/.test(s)) return "platform";
  return null;
}

/** Same question in different words? Token overlap OR same decision bucket. */
export function isDuplicateQuestion(a: string, b: string): boolean {
  const na = a.toLowerCase().replace(/[^a-z0-9\s]/g, " ").replace(/\s+/g, " ").trim();
  const nb = b.toLowerCase().replace(/[^a-z0-9\s]/g, " ").replace(/\s+/g, " ").trim();
  if (!na || !nb) return false;
  if (na === nb) return true;
  const ta = questionTokens(a);
  const tb = questionTokens(b);
  if (ta.size > 0 && tb.size > 0) {
    let shared = 0;
    for (const t of ta) if (tb.has(t)) shared++;
    const jaccard = shared / (ta.size + tb.size - shared);
    if (jaccard >= 0.5) return true;
    if (shared >= 2 && shared / Math.min(ta.size, tb.size) >= 0.75) return true;
  }
  const ba = questionBucket(a);
  const bb = questionBucket(b);
  if (ba && bb && ba === bb) return true;
  return false;
}

function sanitizeQuestions(raw: unknown, max = 3, avoid: string[] = []): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  const seen = [...avoid];
  for (const entry of raw) {
    const q = cleanText(entry, 240);
    if (q.length < 8) continue;
    if (seen.some((s) => isDuplicateQuestion(q, s))) continue;
    seen.push(q);
    out.push(q);
    if (out.length >= max) break;
  }
  return out;
}

function sanitizeDisagreements(raw: unknown): IdeaReviewDisagreement[] {
  if (!Array.isArray(raw)) return [];
  const out: IdeaReviewDisagreement[] = [];
  for (const entry of raw) {
    const o = (entry ?? {}) as { topic?: unknown; sides?: unknown };
    const topic = cleanText(o.topic, 160);
    if (topic.length < 4) continue;
    const sides = (Array.isArray(o.sides) ? o.sides : [])
      .map((s) => {
        const side = (s ?? {}) as { agent?: unknown; view?: unknown };
        return { agent: cleanText(side.agent, 40), view: cleanText(side.view, 260) };
      })
      .filter((s) => s.agent && s.view);
    if (sides.length < 2) continue;
    out.push({ topic, sides: sides.slice(0, 3) });
    if (out.length >= 3) break;
  }
  return out;
}

type RunCtx = {
  userId: string;
  registry: SourceRegistry;
  budget: { searches: number; maxSearches: number };
  onAgent?: (agent: IdeaReviewAgent) => void;
  /** Specialists that never answered (label + short reason) — partial panel. */
  missed: { label: string; reason: string }[];
};

async function gatherForLens(
  lens: Lens,
  cand: IdeaCandidate,
  ctx: RunCtx
): Promise<ResearchSource[]> {
  const out: ResearchSource[] = [];
  const seen = new Set<number>();
  const add = (hits: Hit[]) => {
    for (const h of hits) {
      const src = ctx.registry.add({
        title: h.title,
        url: h.url,
        snippet: h.snippet,
        excerpt: h.excerpt,
      });
      if (src && !seen.has(src.id)) {
        seen.add(src.id);
        out.push(src);
      }
    }
  };
  const query = cand.keyword || cand.title;
  if (lens.tools.includes("web")) {
    for (const q of lens.queries({ ...cand, keyword: query })) {
      if (ctx.budget.searches >= ctx.budget.maxSearches) break;
      ctx.budget.searches += 1;
      const res = await searchWeb(q, 4).catch(() => []);
      add(
        res.map((r) => ({
          title: r.title,
          url: r.url,
          snippet: r.snippet,
          engine: "web" as const,
        }))
      );
    }
  }
  if (lens.tools.includes("play_store") && ctx.budget.searches < ctx.budget.maxSearches) {
    ctx.budget.searches += 1;
    add(await playStoreHits(query, 4).catch(() => []));
  }
  if (lens.tools.includes("hn") && ctx.budget.searches < ctx.budget.maxSearches) {
    ctx.budget.searches += 1;
    add(await hnHits(query, 4).catch(() => []));
  }
  return out;
}

async function runLens(
  lens: Lens,
  cand: IdeaCandidate,
  ctx: RunCtx
): Promise<IdeaReviewAgentResult | null> {
  const emit = (state: IdeaReviewAgent["state"], note?: string, findings?: number) =>
    ctx.onAgent?.({ id: lens.id, label: lens.label, state, note, findings });

  const tools = [
    lens.tools.includes("web") ? "web search" : "",
    lens.tools.includes("play_store") ? "Play Store" : "",
    lens.tools.includes("hn") ? "HN" : "",
  ].filter(Boolean);

  emit("searching", `Checking ${tools.join(" + ")}…`);
  const sources = await gatherForLens(lens, cand, ctx);
  emit("analysing", `Weighing ${sources.length} source${sources.length === 1 ? "" : "s"}…`);

  const valid = new Set(sources.map((s) => s.id));
  const corpus = sources
    .slice(0, 6)
    .map(
      (s) =>
        `[${s.id}] ${s.title} — ${s.domain}\nURL: ${s.url}\n${(s.snippet || "").slice(0, 240)}`
    )
    .join("\n\n")
    .slice(0, 2600);
  const facts = (cand.facts ?? [])
    .map((f) => `- ${f}`)
    .join("\n")
    .slice(0, 1800);
  const unknowns = (cand.unknowns ?? []).join("; ").slice(0, 600);

  const userContent = [
    `Idea: ${cand.title}${cand.category ? ` — ${cand.category}` : ""}`,
    `Search keyword: ${cand.keyword}`,
    `Pitch: ${(cand.pitch || "(no pitch yet)").slice(0, 600)}`,
    `IDEA EVIDENCE (deterministic packet facts):\n${facts || "- (none)"}`,
    unknowns ? `KNOWN UNKNOWNS (must stay unknown): ${unknowns}` : "",
    `Your lens: ${lens.label} — ${lens.charge}`,
    `NUMBERED SOURCES:\n${corpus || "(no fresh sources — rely on the idea evidence and say so)"}`,
  ]
    .filter(Boolean)
    .join("\n\n");

  const attempt = await logAiUsage({
    userId: ctx.userId,
    kind: "idea-review",
    tokensIn: estimateTokens(REVIEW_SYSTEM.length + userContent.length),
  }).catch(() => null);

  try {
    // Per-specialist resilience: one slow/failed call no longer loses the
    // whole panel — attempt 1 on the resolved model, then one retry on the
    // fallback target (auto routing / shared key) with a slightly longer
    // timeout, then report failed.
    let raw = "";
    let lastErr: unknown = null;
    const alt = await fallbackTarget(ctx.userId).catch(() => null);
    for (let i = 0; i < 2; i++) {
      try {
        const reply = await chat(
          [
            { role: "system", content: REVIEW_SYSTEM },
            { role: "user", content: userContent },
          ],
          {
            temperature: 0.2,
            maxTokens: i === 0 ? 2000 : 2400,
            userId: ctx.userId,
            timeoutMs: i === 0 ? 38000 : 45000,
            ...(i === 1 && alt ? { target: alt, model: alt.model } : {}),
          }
        );
        if (reply && reply.trim()) {
          raw = reply;
          break;
        }
        lastErr = new Error("empty reply");
      } catch (err) {
        lastErr = err;
      }
      if (i === 0) {
        emit(
          "analysing",
          alt ? "Slow reply — retrying once on the fallback model…" : "Slow reply — retrying once…"
        );
        await new Promise((r) => setTimeout(r, 800));
      }
    }
    if (!raw) throw lastErr ?? new Error("no reply");
    await completeAiUsage(attempt, estimateTokens(raw.length));
    const j = parseJsonLoose<Record<string, unknown>>(raw);
    const result: IdeaReviewAgentResult = {
      id: lens.id,
      label: lens.label,
      lens: lens.lens,
      verdict: normVerdict(j.verdict),
      summary: cleanText(j.summary, 600),
      claims: sanitizeClaims(j.claims, valid),
      features: sanitizeFeatures(j.features, valid),
      questions: sanitizeQuestions(j.questions),
    };
    emit("done", undefined, result.claims.length);
    return result;
  } catch (err) {
    const reason = failReason(err);
    console.warn(
      `[review] specialist ${lens.id} failed (${reason}):`,
      err instanceof Error ? err.message.slice(0, 160) : err
    );
    ctx.missed.push({ label: lens.label, reason });
    emit("failed", `${reason} — retried once`);
    return null;
  }
}

/** Short human reason for a failed/missing specialist call. */
function failReason(err: unknown): string {
  const msg = (err instanceof Error ? err.message : String(err ?? "")).toLowerCase();
  if (/timeout|timed out|abort/.test(msg)) return "timed out";
  if (/empty response|empty reply/.test(msg)) return "empty reply";
  if (/429|rate.?limit/.test(msg)) return "rate-limited";
  if (/401|403/.test(msg)) return "key rejected";
  if (/404|410/.test(msg)) return "model unavailable";
  return "provider error";
}

type MergedReview = {
  headline: string;
  verdict: IdeaReviewVerdict;
  /** Lead-written 2-3 sentence pitch ("" when the lead call failed). */
  pitch: string;
  featurePlan: IdeaReviewFeature[];
  disagreements: IdeaReviewDisagreement[];
  questions: string[];
};

function fallbackMerge(
  agents: IdeaReviewAgentResult[],
  missed: { label: string; reason: string }[] = []
): MergedReview {
  const cautions = agents.filter((a) => a.verdict === "caution").length;
  const stops = agents.filter((a) => a.verdict === "stop").length;
  const gos = agents.filter((a) => a.verdict === "go").length;
  const verdict: IdeaReviewVerdict =
    stops > 0 || cautions > agents.length / 2 ? "caution" : "go";
  const featurePlan: IdeaReviewFeature[] = [];
  const seen = new Set<string>();
  for (const a of agents) {
    for (const f of a.features) {
      const key = f.feature.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      featurePlan.push(f);
      if (featurePlan.length >= 6) break;
    }
    if (featurePlan.length >= 6) break;
  }
  // Dedupe across specialists by MEANING (not exact string) and cap at 3.
  const allQuestions: string[] = [];
  for (const a of agents) for (const q of a.questions) allQuestions.push(q);
  const questions = sanitizeQuestions(allQuestions, 3);
  const split = [
    gos ? `${gos} of ${agents.length} say go` : "",
    cautions ? `${cautions} caution` : "",
    stops ? `${stops} say stop` : "",
  ].filter(Boolean);
  const missedNote =
    missed.length > 0
      ? ` · ${missed.length} specialist${missed.length === 1 ? "" : "s"} didn't answer (${missed
          .map((m) => `${m.label}: ${m.reason}`)
          .join(", ")})`
      : "";
  return {
    headline:
      agents.length === 0
        ? "The review panel returned no reviews."
        : `Panel split: ${split.join(", ")}${missedNote} — see the plan below.`,
    verdict,
    pitch: "",
    featurePlan,
    disagreements: [],
    questions,
  };
}

async function synthesise(
  cand: IdeaCandidate,
  agents: IdeaReviewAgentResult[],
  registry: SourceRegistry,
  ctx: RunCtx,
  missed: { label: string; reason: string }[] = [],
  prior: IdeaReviewAnswer[] = []
): Promise<MergedReview> {
  const valid = new Set(registry.all().map((s) => s.id));

  const brief = agents
    .map((a) => {
      const claims = a.claims
        .slice(0, 3)
        .map(
          (c) =>
            `  - ${c.text.slice(0, 180)}${c.sources.length ? ` ${c.sources.map((n) => `[${n}]`).join("")}` : ""}`
        )
        .join("\n");
      const feats = a.features
        .slice(0, 3)
        .map(
          (f) =>
            `  - ${f.action.toUpperCase()}: ${f.feature}${f.why ? ` — ${f.why.slice(0, 110)}` : ""}${f.sources.length ? ` ${f.sources.map((n) => `[${n}]`).join("")}` : ""}`
        )
        .join("\n");
      const qs = a.questions.slice(0, 2).map((q) => `  - Q: ${q}`).join("\n");
      return [`### ${a.label} (${a.verdict})`, a.summary.slice(0, 200), claims, feats, qs]
        .filter(Boolean)
        .join("\n");
    })
    .join("\n\n")
    .slice(0, 3600);

  const priorLines = prior
    .map((a) => `- Q: ${cleanText(a.question, 240)} → A: ${cleanText(a.answer, 600)}`)
    .join("\n")
    .slice(0, 2400);
  const userContent = [
    `Idea: ${cand.title}${cand.category ? ` — ${cand.category}` : ""}`,
    `Pitch: ${(cand.pitch || "(no pitch yet)").slice(0, 400)}`,
    priorLines
      ? `FOUNDER ANSWERS ALREADY ON RECORD (settled facts — keep the plan, pitch and features aligned with them; never re-ask these):\n${priorLines}`
      : "",
    `Specialist reviews:\n${brief}`,
  ]
    .filter(Boolean)
    .join("\n\n");

  const attempt = await logAiUsage({
    userId: ctx.userId,
    kind: "idea-review-lead",
    tokensIn: estimateTokens(LEAD_SYSTEM.length + userContent.length),
  }).catch(() => null);

  const askLead = (maxTokens: number, timeoutMs: number, fallback?: AiTarget | null) =>
    chat(
      [
        { role: "system", content: LEAD_SYSTEM },
        { role: "user", content: userContent },
      ],
      {
        temperature: 0.2,
        maxTokens,
        userId: ctx.userId,
        timeoutMs,
        ...(fallback ? { target: fallback, model: fallback.model } : {}),
      }
    );
  try {
    let raw: string;
    try {
      raw = await askLead(2000, 48000);
    } catch (err) {
      // Empty response / timeout on the first try (reasoning model): retry once
      // on the fallback target (auto routing / shared key) when there is one.
      console.warn(
        "[review] lead first attempt failed:",
        err instanceof Error ? err.message.slice(0, 140) : err
      );
      const alt = await fallbackTarget(ctx.userId).catch(() => null);
      raw = await askLead(2600, 48000, alt);
    }
    await completeAiUsage(attempt, estimateTokens(raw.length));
    const j = parseJsonLoose<Record<string, unknown>>(raw);
    const merged = fallbackMerge(agents, missed);
    const leadFeatures = sanitizeFeatures(j.featurePlan, valid, 6);
    // Lead's plan first; if its JSON came back truncated, top up with the
    // specialists' strongest proposals so the plan is never a single line.
    const featurePlan = [...leadFeatures];
    const seen = new Set(leadFeatures.map((f) => f.feature.toLowerCase()));
    for (const f of merged.featurePlan) {
      const key = f.feature.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      featurePlan.push(f);
      if (featurePlan.length >= 6) break;
    }
    const questions = sanitizeQuestions(j.questions, 3);
    return {
      headline: cleanText(j.headline, 500) || merged.headline,
      verdict: normVerdict(j.verdict ?? merged.verdict),
      pitch: cleanText(j.pitch, 700),
      featurePlan,
      disagreements: sanitizeDisagreements(j.disagreements),
      questions: questions.length ? questions : merged.questions,
    };
  } catch (err) {
    console.warn(
      "[review] lead synthesis failed:",
      err instanceof Error ? err.message.slice(0, 200) : err
    );
    return fallbackMerge(agents, missed);
  }
}

/**
 * Run the full panel for one idea candidate: five specialists (bounded
 * concurrency), then the lead synthesis. Returns the stored shape.
 */
export async function runIdeaReview(
  cand: IdeaCandidate,
  opts: IdeaReviewOpts
): Promise<IdeaReview> {
  const registry = new SourceRegistry();
  const ctx: RunCtx = {
    userId: opts.userId,
    registry,
    budget: { searches: 0, maxSearches: 14 },
    onAgent: opts.onAgent,
    missed: [],
  };

  // Answers from an earlier run are settled facts for this run too — a re-run
  // must never erase what the founder already decided (and the revision
  // numbering continues instead of resetting to 1).
  const prior: IdeaReviewAnswer[] = (opts.priorAnswers ?? [])
    .map((a) => ({
      question: cleanText(a?.question, 300),
      answer: cleanText(a?.answer, 800),
    }))
    .filter((a) => a.question.length >= 5 && a.answer.length >= 1);
  const priorFact = prior.length
    ? `FOUNDER ANSWERS ALREADY ON RECORD (settled facts — the plan, features and pitch must follow them, and questions must not re-ask them): ${prior
        .map((a) => `Q: ${a.question} → A: ${a.answer}`)
        .join(" | ")
        .slice(0, 1300)}`
    : "";
  const panelCand: IdeaCandidate = priorFact
    ? { ...cand, facts: [priorFact, ...(cand.facts ?? [])] }
    : cand;
  const revision =
    typeof opts.priorRevision === "number" && opts.priorRevision > 0
      ? opts.priorRevision + 1
      : 1;

  opts.onProgress?.("Spinning up the review panel — five specialists…");
  // Bounded concurrency 3: five simultaneous reasoning calls made the provider
  // gateway slower (timeouts + empty responses), 3 keeps each call healthy.
  const results = (await mapLimit(LENSES, 3, (lens) => runLens(lens, panelCand, ctx))).filter(
    (x): x is IdeaReviewAgentResult => !!x
  );

  if (results.length === 0) {
    const why = ctx.missed.length
      ? ctx.missed.map((m) => `${m.label}: ${m.reason}`).join(", ")
      : "the AI provider may be unavailable";
    throw new Error(
      `The review panel got no answers (${why}) — the AI service is slow or down right now. Retry in a moment.`
    );
  }

  opts.onProgress?.(
    ctx.missed.length
      ? `${results.length} of ${LENSES.length} specialist reviews in — ${ctx.missed.length} didn't answer; lead is merging the rest…`
      : `${results.length} of ${LENSES.length} specialist reviews in — lead is merging…`
  );
  opts.onAgent?.({
    id: "lead",
    label: "Lead synthesis",
    state: "analysing",
    note: "Merging the panel into one plan…",
  });
  const merged = await synthesise(panelCand, results, registry, ctx, ctx.missed, prior);
  opts.onAgent?.({
    id: "lead",
    label: "Lead synthesis",
    state: "done",
    findings: merged.featurePlan.length,
  });

  const sources: SourceRef[] = registry.all().slice(0, 40).map((s) => ({
    id: s.id,
    title: s.title,
    url: s.url,
    domain: s.domain,
  }));

  return {
    generatedAt: new Date().toISOString(),
    headline: merged.headline,
    verdict: merged.verdict,
    ...(merged.pitch ? { pitch: merged.pitch } : {}),
    agents: results,
    featurePlan: merged.featurePlan,
    disagreements: merged.disagreements,
    questions: merged.questions,
    sources,
    revision,
    ...(prior.length > 0 ? { answers: prior } : {}),
    ...(ctx.missed.length > 0 ? { missed: ctx.missed } : {}),
  };
}

// ---------------------------------------------------------------------------
// Phase 3 — founder answers → lead re-plan
// ---------------------------------------------------------------------------

const REVISE_SYSTEM = [
  "You are the lead synthesist of an idea-review panel. The founder has just answered the panel's open questions.",
  "Update the panel's plan so it reflects the founder's answers. Keep what still stands; change what the answers require.",
  "Rules:",
  "- The founder answers are now facts: build the plan around them (target user, platform, budget, advantage).",
  "- Never invent numbers, app names, quotes or facts beyond the existing review. Keep [n] source citations when you reuse evidence.",
  "- featurePlan: the revised recommended MVP scope, at most 6 entries (add/cut/keep), ordered most-important first; never list the same feature twice.",
  "- pitch: rewrite the 2-3 sentence product pitch so it reflects the answers (what it is, who it is for, why it wins, how it makes money) — real prose, not labelled fragments.",
  "- changes: 1-4 short bullets naming what changed because of the answers (e.g. 'Target = parents → added child-mode').",
  "- questions: only NEW questions the answers did not cover (usually 0-2). Never repeat a question that was answered.",
  "- disagreements: keep only disagreements that STILL STAND after the answers. Any debate the answers resolve (monetisation/pricing, target user, platform, wedge/positioning) must be removed — never re-list a settled argument; an empty array [] is the right answer when nothing stands.",
  'Respond with ONE JSON object and NOTHING else: {"headline":"...","verdict":"go|caution|stop","pitch":"updated 2-3 sentence pitch","featurePlan":[{"action":"add|cut|keep","feature":"...","why":"...","sources":[1]}],"disagreements":[{"topic":"...","sides":[{"agent":"...","view":"..."},{"agent":"...","view":"..."}]}],"changes":["..."],"questions":["..."]}',
].join("\n");

function sanitizeChanges(raw: unknown, max = 5): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const entry of raw) {
    const t = cleanText(entry, 260);
    if (t.length < 6 || out.includes(t)) continue;
    out.push(t);
    if (out.length >= max) break;
  }
  return out;
}

/**
 * Clean the founder's answers posted by the review panel UI
 * ({ question, answer } pairs): trim, cap, drop empties/duplicates.
 */
export function normalizeAnswers(raw: unknown): IdeaReviewAnswer[] {
  if (!Array.isArray(raw)) return [];
  const out: IdeaReviewAnswer[] = [];
  for (const entry of raw) {
    const o = (entry ?? {}) as { question?: unknown; answer?: unknown };
    const question = cleanText(o.question, 300);
    const answer = cleanText(o.answer, 800);
    if (question.length < 5 || answer.length < 1) continue;
    if (out.some((x) => x.question === question)) continue;
    out.push({ question, answer });
    if (out.length >= 6) break;
  }
  return out;
}

/**
 * Fold founder answers into the review: one lead call re-plans the feature
 * set around the answers (specialists' evidence + sources are kept), records
 * what changed, drops answered questions and bumps the revision.
 */
export async function reviseIdeaReview(
  cand: IdeaCandidate,
  prev: IdeaReview,
  answers: IdeaReviewAnswer[],
  opts: { userId: string }
): Promise<IdeaReview> {
  const valid = new Set(prev.sources.map((s) => s.id));

  const planLines = prev.featurePlan
    .map(
      (f) =>
        `- ${f.action.toUpperCase()}: ${f.feature}${f.why ? ` — ${f.why.slice(0, 140)}` : ""}${
          f.sources.length ? ` ${f.sources.map((n) => `[${n}]`).join("")}` : ""
        }`
    )
    .join("\n")
    .slice(0, 1400);
  const dispLines = prev.disagreements
    .map(
      (d) =>
        `- ${d.topic}: ${d.sides
          .map((s) => `${s.agent} — ${s.view.slice(0, 120)}`)
          .join(" | ")}`
    )
    .join("\n")
    .slice(0, 800);
  const agentLines = prev.agents
    .map((a) => `- ${a.label} (${a.verdict}): ${a.summary.slice(0, 180)}`)
    .join("\n")
    .slice(0, 1400);
  // Every answer on record (carried from earlier runs + the new ones) is a
  // fact for the re-plan — a revise must never forget an earlier answer.
  const allAnswers = [...(prev.answers ?? []), ...answers];
  const answerLines = allAnswers
    .map((a) => `Q: ${a.question.slice(0, 200)}\nA: ${a.answer.slice(0, 600)}`)
    .join("\n\n")
    .slice(0, 2800);

  const userContent = [
    `Idea: ${cand.title}${cand.category ? ` — ${cand.category}` : ""}`,
    prev.headline
      ? `Current verdict: ${prev.verdict.toUpperCase()} — ${prev.headline.slice(0, 260)}`
      : "",
    `Current feature plan:\n${planLines || "(empty)"}`,
    dispLines ? `Open disagreements:\n${dispLines}` : "",
    `Specialists (condensed):\n${agentLines}`,
    `FOUNDER ANSWERS (these are now facts for the plan):\n${answerLines}`,
  ]
    .filter(Boolean)
    .join("\n\n");

  const attempt = await logAiUsage({
    userId: opts.userId,
    kind: "idea-review-revise",
    tokensIn: estimateTokens(REVISE_SYSTEM.length + userContent.length),
  }).catch(() => null);

  const ask = (maxTokens: number, timeoutMs: number, fallback?: AiTarget | null) =>
    chat(
      [
        { role: "system", content: REVISE_SYSTEM },
        { role: "user", content: userContent },
      ],
      {
        temperature: 0.2,
        maxTokens,
        userId: opts.userId,
        timeoutMs,
        ...(fallback ? { target: fallback, model: fallback.model } : {}),
      }
    );

  let raw: string;
  try {
    raw = await ask(1800, 48000);
  } catch (err) {
    console.warn(
      "[review] revise first attempt failed:",
      err instanceof Error ? err.message.slice(0, 140) : err
    );
    // One retry on the fallback target (auto routing / shared key).
    const alt = await fallbackTarget(opts.userId).catch(() => null);
    raw = await ask(2200, 48000, alt);
  }
  await completeAiUsage(attempt, estimateTokens(raw.length));
  const j = parseJsonLoose<Record<string, unknown>>(raw);

  const leadFeatures = sanitizeFeatures(j.featurePlan, valid, 6);
  const revision =
    (typeof prev.revision === "number" && prev.revision > 0 ? prev.revision : 1) + 1;

  // Questions: only genuinely NEW ones — drop anything the founder already
  // answered (same wording or same meaning), keep unanswered earlier
  // questions that are still open, cap at 3.
  const normQ = (q: string) => q.toLowerCase().replace(/\s+/g, " ").trim();
  const answeredNow = new Set(
    [...(prev.answers ?? []), ...answers].map((a) => normQ(a.question))
  );
  const allAsked = [
    ...(prev.answers ?? []).map((a) => a.question),
    ...(prev.questions ?? []),
    ...answers.map((a) => a.question),
  ];
  const leadQuestions = sanitizeQuestions(j.questions, 3, allAsked);
  const stillOpen = (prev.questions ?? [])
    .filter((q) => !answeredNow.has(normQ(q)))
    .filter((q) => !leadQuestions.some((lq) => isDuplicateQuestion(lq, q)));
  const nextQuestions = [...leadQuestions, ...stillOpen].slice(0, 3);

  // Disagreements: let the lead's list through, minus any debate the answers
  // just settled by subject (the lead sometimes re-lists the old split).
  const answeredBuckets = new Set<string>();
  for (const a of allAnswers) {
    const qb = questionBucket(a.question) ?? disagreementBucket(a.question);
    if (qb) answeredBuckets.add(qb);
    const looksBudget = /\b(budget|launch cost|afford|runway|spend on|spend at most)\b/i.test(
      `${a.question} ${a.answer}`
    );
    if (!looksBudget) {
      const ab = disagreementBucket(a.answer);
      if (ab) answeredBuckets.add(ab);
    }
  }
  const bucketOfDisagreement = (d: IdeaReviewDisagreement) =>
    disagreementBucket(`${d.topic} ${d.sides.map((s) => `${s.agent} ${s.view}`).join(" ")}`);
  const resolvedByAnswers = (d: IdeaReviewDisagreement) => {
    const b = bucketOfDisagreement(d);
    return !!b && answeredBuckets.has(b);
  };
  const leadDisagreements = Array.isArray(j.disagreements)
    ? sanitizeDisagreements(j.disagreements).filter((d) => !resolvedByAnswers(d))
    : prev.disagreements.filter((d) => !resolvedByAnswers(d));

  return {
    ...prev,
    generatedAt: new Date().toISOString(),
    revision,
    answers: [...(prev.answers ?? []), ...answers],
    changes: sanitizeChanges(j.changes, 5),
    headline: cleanText(j.headline, 500) || prev.headline,
    pitch: cleanText(j.pitch, 700) || prev.pitch,
    verdict: normVerdict(j.verdict ?? prev.verdict),
    featurePlan: leadFeatures.length ? leadFeatures : prev.featurePlan,
    disagreements: leadDisagreements,
    questions: nextQuestions,
  };
}



