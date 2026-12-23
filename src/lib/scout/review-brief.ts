/**
 * Review → spec bridge. The Team review panel (Idea Room) produces the
 * canonical, founder-answered plan (IdeaReview on OpportunityReview /
 * EngineReview rows). Every downstream step that creates a Project/Idea
 * (Hunter send-to-builder, Engine to-refine) reads the latest review through
 * this module, so Refine opens with the REVISED pitch, audience,
 * monetization and MVP features instead of the pre-review brief text.
 *
 * Client-safe: only type imports.
 */
import type { IdeaReview, IdeaReviewAnswer } from "./types";

/**
 * Words that are tags/platform/category noise, never a feature. The old
 * fallback feature path turned scan tags into the MVP checklist ("google play",
 * "ai app", "mobile", "ai").
 */
const TAG_WORDS = new Set([
  "ai", "app", "apps", "application", "mobile", "android", "ios", "web", "web app",
  "google play", "play store", "app store", "mobile app", "ai app", "ai tool",
  "saas", "startup", "general", "productivity", "tool", "tools", "platform",
  "software", "technology", "tech", "free", "paid", "consumer", "business", "b2b",
  "b2c", "social", "lifestyle", "utility", "utilities", "game", "games",
  "education", "health", "finance", "entertainment", "other", "misc", "unknown",
  "signal", "idea", "trend", "launch", "show hn", "github", "reddit",
  "hacker news", "chatbot", "gpt", "chatgpt", "llm", "openai",
]);

/** True when a string reads like a tag/category label, not a feature. */
export function isTagLikeFeature(raw: unknown): boolean {
  const t = String(raw ?? "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
  if (t.length < 4) return true;
  if (TAG_WORDS.has(t)) return true;
  const words = t.split(/[\s,/&+-]+/).filter(Boolean);
  if (words.length === 1) return TAG_WORDS.has(words[0]) || t.length < 6;
  if (words.length <= 2 && words.every((w) => TAG_WORDS.has(w))) return true;
  return false;
}

/** Clean a feature list: trim, dedupe, drop tag-like noise, cap. */
export function cleanFeatureList(list: unknown, max = 8): string[] {
  if (!Array.isArray(list)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const entry of list) {
    if (typeof entry !== "string") continue;
    const f = oneLine(entry.replace(/\s+/g, " ").trim(), 260);
    if (f.length < 4 || isTagLikeFeature(f)) continue;
    const key = f.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(f);
    if (out.length >= max) break;
  }
  return out;
}

/** Parse an OpportunityReview/EngineReview content column into IdeaReview. */
export function parseIdeaReview(content: string | null | undefined): IdeaReview | null {
  if (!content) return null;
  try {
    const j = JSON.parse(content) as IdeaReview;
    return j && typeof j === "object" && Array.isArray(j.agents) ? j : null;
  } catch {
    return null;
  }
}

export function oneLine(raw: unknown, max: number): string {
  const t = String(raw ?? "").replace(/\s+/g, " ").trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max);
  const sp = cut.lastIndexOf(" ");
  return (sp > max * 0.6 ? cut.slice(0, sp) : cut).replace(/[\s,;:.!?–—-]+$/u, "") + "…";
}

const AUDIENCE_Q =
  /(^who\b|\bwho\b|\btarget (?:user|audience|customer|segment|market)\b|\bprimary (?:user|audience|customer)\b|\baudience\b|\bfor whom\b|\bwhich (?:users|people|customers)\b|\bcustomer (?:segment|base)\b|\bpersona\b|\bpaying (?:user|customer)\b)/i;
const MONEY_Q =
  /\b(monet\w*|pric\w*|pay|pays|paying|payment\w*|paywall|revenue|subscri\w*|tier\w*|charge\w*|earn\w*|upsell|credits?|in-app|iap|how much|free vs|paid|ads?|make money|business model|willing to pay)\b/i;
/** Questions that are about the audience, not the money ("Who is the paying user?"). */
const AUDIENCE_ONLY_Q =
  /^(?:who\b|which (?:users|people|customers)\b|\btarget (?:user|audience|customer|segment)\b)/i;
/** A "who…" question only counts as money when it asks how/what they pay. */
const ASKS_HOW_THEY_PAY =
  /\b(how much|pric\w*|paywall|subscri\w*|tier\w*|charge\w*|cost|model|plan|fee)\b/i;

/** Strong pricing / monetisation vocabulary in an answer sentence. */
const MONEY_STRONG =
  /\b(monet\w*|paywall|subscri\w*|credit packs?|credit\b|freemium|free trial|tiers?|pricing|price|priced|paid (?:plan|tier)s?|premium (?:characters?|tier|plan|features?|chats?)|in-app|iap|upsell|per month|\/mo\b|per shop|per seat|per user|willing to pay|ad-supported|ads?-free|revenue|charge per|one-?time (?:purchase|unlock|payment))\b/i;
/**
 * Launch budget / spend — money the founder puts IN, never the pricing model.
 * Previously "What's your launch budget?" answers landed in MONETIZATION
 * because a KSh amount matched the pricing regex.
 */
const BUDGET_ANY =
  /\b(launch budget|budget|marketing (?:spend|budget)|spend (?:on|\() ?(?:launch|ads|marketing|growth|promotion)|how much (?:can|will|do|are you|would you)\b[^?]*\b(?:spend|invest|afford|put in)|runway|out-of-pocket|bootstrap(?:ping)? (?:cost|budget)|startup costs?|can afford)\b/i;
/** Audience vocabulary in an answer sentence. */
const AUDIENCE_TEXT =
  /\b(consumer|consumers|user|users|chatters?|audience|customers?|shops?|kiosks?|merchants?|sellers?|buyers?|students?|parents?|professionals?|teams?|creators?|gamers?|fans?|people|millennials?|gen ?z|teens?|small (?:business|shops?)|smbs?|niche|persona|demographic)\b/i;

/**
 * Split an answer into sentences / clauses. Terminators (. ! ?) stay attached
 * to their sentence so picked excerpts keep their full stop, and common
 * abbreviations (e.g. i.e. etc. vs.) are not treated as sentence boundaries.
 */
function splitSentences(text: string): string[] {
  const t = String(text ?? "")
    .replace(/\s+/g, " ")
    .replace(/\b(e\.g|i\.e|etc|vs|eg|ie)\./gi, "$1\u0000")
    .trim();
  if (!t) return [];
  const out: string[] = [];
  let buf = "";
  const flush = () => {
    const s = buf.replace(/\u0000/g, ".").replace(/^[\s;]+|[\s;]+$/g, "").trim();
    if (s) out.push(s);
    buf = "";
  };
  for (let i = 0; i < t.length; i++) {
    const ch = t[i];
    if (ch === "\n" || ch === ";") {
      flush();
      continue;
    }
    buf += ch;
    if ((ch === "." || ch === "!" || ch === "?") && /\s/.test(t[i + 1] ?? " ")) {
      flush();
    }
  }
  flush();
  return out;
}

function pickSentences(
  text: string,
  test: (s: string) => boolean,
  max = 2
): string {
  return splitSentences(text)
    .filter(test)
    .slice(0, max)
    .join(" ")
    .trim();
}

type CleanAnswer = { q: string; ans: string };

/**
 * Pick the founder answer content that decides `topic` (latest wins), by
 * MEANING rather than position:
 *  - never reads a launch-budget answer as monetisation;
 *  - when the founder packed several decisions into one answer, keeps only
 *    the audience-flavoured (or money-flavoured) sentences.
 */
export function answerForTopic(
  answers: IdeaReviewAnswer[] | undefined,
  topic: "audience" | "money"
): string | null {
  const list: CleanAnswer[] = [...(answers ?? [])]
    .map((a) => ({
      q: String(a?.question ?? "").replace(/\s+/g, " ").trim(),
      ans: String(a?.answer ?? "").replace(/\s+/g, " ").trim(),
    }))
    .filter((a) => a.q && a.ans)
    .reverse(); // latest first

  if (topic === "audience") {
    // 1. Answers to audience questions (target-user preferred over "paying user").
    const audienceAnswers = list.filter(
      (a) => AUDIENCE_Q.test(a.q) && !BUDGET_ANY.test(a.q)
    );
    const ordered = [
      ...audienceAnswers.filter((a) => !/\bpaying\b/i.test(a.q)),
      ...audienceAnswers.filter((a) => /\bpaying\b/i.test(a.q)),
    ];
    for (const a of ordered) {
      if (!MONEY_STRONG.test(a.ans)) return a.ans;
      // Multi-part answer: keep the audience sentences, drop the paywall part.
      const picked = pickSentences(
        a.ans,
        (s) => AUDIENCE_TEXT.test(s) && !MONEY_STRONG.test(s) && !BUDGET_ANY.test(s),
        2
      );
      if (picked) return picked;
      const kept = splitSentences(a.ans)
        .filter((s) => !MONEY_STRONG.test(s) && !BUDGET_ANY.test(s))
        .join(" ");
      return kept || a.ans;
    }
    // 2. No audience question: audience sentences from any non-budget answer.
    for (const a of list) {
      if (BUDGET_ANY.test(a.q)) continue;
      const picked = pickSentences(
        a.ans,
        (s) => AUDIENCE_TEXT.test(s) && !MONEY_STRONG.test(s) && !BUDGET_ANY.test(s),
        2
      );
      if (picked) return picked;
    }
    return null;
  }

  // --- money ---
  // 1. Answers to monetisation questions — never a launch-budget question.
  for (const a of list) {
    if (BUDGET_ANY.test(a.q)) continue;
    if (AUDIENCE_ONLY_Q.test(a.q) && !ASKS_HOW_THEY_PAY.test(a.q)) continue;
    if (!MONEY_Q.test(a.q)) continue;
    return a.ans;
  }
  // 2. Any answer sentence that names a pricing model, skipping budget talk
  // (and discounting budget-question answers entirely).
  for (const a of list) {
    if (BUDGET_ANY.test(a.q)) continue;
    const picked = pickSentences(
      a.ans,
      (s) => MONEY_STRONG.test(s) && !BUDGET_ANY.test(s),
      2
    );
    if (picked) return picked;
  }
  return null;
}

function lowerFirst(s: string): string {
  const t = s.trim();
  if (!t) return t;
  // Keep acronyms like "AI", "SMB" intact.
  if (/^[A-Z]{2,}/.test(t)) return t;
  return t.charAt(0).toLowerCase() + t.slice(1);
}

function stripEnd(s: string): string {
  return s.trim().replace(/[.!?]+$/u, "").trim();
}

/**
 * Deterministic fallback pitch when the review has no lead-written pitch
 * (older stored reviews): proper sentences instead of raw "Target user: …"
 * labels.
 */
function composePitch(
  headline: string,
  features: string[],
  targetAudience: string | null,
  monetization: string | null
): string {
  const out: string[] = [];
  const h = headline.trim();
  if (h) out.push(/[.!?]$/.test(h) ? h : `${h}.`);
  if (targetAudience) out.push(`It is built for ${lowerFirst(stripEnd(targetAudience))}.`);
  if (features.length) {
    out.push(`The first release covers ${features.map(stripEnd).join("; ")}.`);
  }
  if (monetization) {
    const m = lowerFirst(stripEnd(monetization));
    // "monetise with …" / "charge …" read better after "It plans to", while
    // noun phrases ("subscription tiers …") read better after "It makes money with".
    out.push(
      /^(?:monetis|monetiz|charg|earn|sell|run|use|pay|test|offer)/i.test(m)
        ? `It plans to ${m}.`
        : `It makes money with ${m}.`
    );
  }
  return out.join(" ");
}

export type ReviewSpec = {
  revision: number;
  verdict: IdeaReview["verdict"];
  headline: string;
  /** Pitch for the Idea row — built ONLY from the review (never the old brief). */
  pitch: string;
  targetAudience: string | null;
  monetization: string | null;
  features: string[];
  /** Canonical context block stored on project.preferences (review first). */
  brief: string;
};

/**
 * Turn the latest review revision into the spec the pipeline writes onto the
 * new Project/Idea: revised pitch, answered audience/monetization, and the
 * MVP feature list from the plan's add/keep entries (cuts are dropped).
 */
export function reviewToSpec(review: IdeaReview | null | undefined): ReviewSpec | null {
  if (!review || typeof review !== "object") return null;
  const headline = oneLine(review.headline, 400);
  const revision =
    typeof review.revision === "number" && review.revision > 0 ? review.revision : 1;
  const plan = Array.isArray(review.featurePlan) ? review.featurePlan : [];

  let features = cleanFeatureList(
    plan.filter((f) => f && f.action !== "cut").map((f) => f.feature),
    8
  );
  if (features.length < 2) {
    // Lead plan thin/truncated: top up from the specialists' add/keep proposals.
    const fromAgents = (Array.isArray(review.agents) ? review.agents : []).flatMap((a) =>
      (Array.isArray(a?.features) ? a.features : [])
        .filter((f) => f && f.action !== "cut")
        .map((f) => f.feature)
    );
    features = cleanFeatureList([...features, ...fromAgents], 8);
  }

  const answers = Array.isArray(review.answers) ? review.answers : [];
  const targetAudience = answerForTopic(answers, "audience");
  const monetization = answerForTopic(answers, "money");

  // The lead writes a real 2-3 sentence pitch; older stored reviews fall back
  // to a sentence-composed one (never raw "Target user: …" labels).
  const written = typeof review.pitch === "string" ? review.pitch.replace(/\s+/g, " ").trim() : "";
  const pitch = (
    written || composePitch(headline, features, targetAudience, monetization)
  ).slice(0, 1600);

  const lines: string[] = [];
  lines.push(
    `TEAM REVIEW — canonical revised plan (revision ${revision}, panel verdict ${String(
      review.verdict ?? "caution"
    ).toUpperCase()})`
  );
  lines.push(`Headline: ${headline || "(none)"}`);
  if (written) lines.push(`Pitch: ${oneLine(written, 600)}`);
  if (Array.isArray(review.changes) && review.changes.length > 0) {
    lines.push("What changed in this revision:");
    for (const c of review.changes.slice(0, 6)) lines.push(`- ${oneLine(c, 300)}`);
  }
  if (answers.length > 0) {
    lines.push("Founder answers (authoritative facts — the idea must follow these):");
    for (const a of answers.slice(0, 8)) {
      lines.push(`- Q: ${oneLine(a.question, 300)} → A: ${oneLine(a.answer, 800)}`);
    }
  }
  if (plan.length > 0) {
    lines.push("Feature plan (recommended MVP scope):");
    for (const f of plan.slice(0, 8)) {
      if (!f) continue;
      lines.push(
        `- ${String(f.action ?? "add").toUpperCase()}: ${oneLine(f.feature, 260)}${
          f.why ? ` — ${oneLine(f.why, 480)}` : ""
        }`
      );
    }
  }
  if (Array.isArray(review.disagreements) && review.disagreements.length > 0) {
    lines.push("Panel disagreements still open:");
    for (const d of review.disagreements.slice(0, 3)) {
      lines.push(
        `- ${oneLine(d.topic, 160)}: ${d.sides
          .map((s) => `${s.agent} — ${oneLine(s.view, 240)}`)
          .join(" | ")}`
      );
    }
  }
  if (Array.isArray(review.questions) && review.questions.length > 0) {
    lines.push("Open questions:");
    for (const q of review.questions.slice(0, 4)) lines.push(`- ${oneLine(q, 300)}`);
  }
  lines.push(
    "Any earlier brief statement that contradicts the founder answers or this plan is superseded — never repeat it (old pitch, old audience, cut scope)."
  );

  return {
    revision,
    verdict: review.verdict,
    headline,
    pitch,
    targetAudience,
    monetization,
    features,
    brief: lines.join("\n").slice(0, 14000),
  };
}
