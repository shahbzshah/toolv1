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
/** Strong pricing vocabulary in an answer — used when the question wording is loose. */
const PRICING_TEXT =
  /\b(subscri\w*|paywall|credit packs?|credit\b|freemium|free trial|tier\w*|per month|\/mo\b|per shop|per seat|pricing|price point|monet\w*|ksh\s?\d|usd\s?\d|\$\s?\d|€\s?\d|£\s?\d)\b/i;
/** Questions that are about the audience, not the money ("Who is the paying user?"). */
const AUDIENCE_ONLY_Q =
  /^(?:who\b|which (?:users|people|customers)\b|\btarget (?:user|audience|customer|segment)\b)/i;
/** A "who…" question only counts as money when it asks how/what they pay. */
const ASKS_HOW_THEY_PAY =
  /\b(how much|pric\w*|paywall|subscri\w*|tier\w*|charge\w*|cost|model|plan|fee)\b/i;

/** Pick the founder answer that decides `topic` (latest answer wins). */
export function answerForTopic(
  answers: IdeaReviewAnswer[] | undefined,
  topic: "audience" | "money"
): string | null {
  const list = [...(answers ?? [])].reverse();
  if (topic === "audience") {
    const matches: { q: string; ans: string }[] = [];
    for (const a of list) {
      const q = String(a?.question ?? "").replace(/\s+/g, " ").trim();
      const ans = String(a?.answer ?? "").replace(/\s+/g, " ").trim();
      if (!q || !ans) continue;
      if (AUDIENCE_Q.test(q)) matches.push({ q, ans });
    }
    if (matches.length === 0) return null;
    // Prefer the target-user answer over a "who is the paying user?" one.
    const preferred = matches.find((m) => !/\bpaying\b/i.test(m.q)) ?? matches[0];
    return preferred.ans;
  }
  // Money, pass 1: the question itself is about pricing/payment.
  for (const a of list) {
    const q = String(a?.question ?? "").replace(/\s+/g, " ").trim();
    const ans = String(a?.answer ?? "").replace(/\s+/g, " ").trim();
    if (!q || !ans) continue;
    if (!MONEY_Q.test(q)) continue;
    // "Who is the paying user?" is an audience question unless it asks how they pay.
    if (AUDIENCE_ONLY_Q.test(q) && !ASKS_HOW_THEY_PAY.test(q)) continue;
    return ans;
  }
  // Money, pass 2: the answer clearly names a pricing model even though its
  // question was worded loosely (e.g. "What would fans pay for?" / "What
  // should the first test look like?").
  for (const a of list) {
    const q = String(a?.question ?? "").replace(/\s+/g, " ").trim();
    const ans = String(a?.answer ?? "").replace(/\s+/g, " ").trim();
    if (!q || !ans) continue;
    if (PRICING_TEXT.test(ans)) return ans;
  }
  return null;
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

  const pitchLines = [
    headline || `Team-reviewed plan (revision ${revision}).`,
    features.length ? `MVP: ${features.join("; ")}.` : "",
    targetAudience ? `Target user: ${targetAudience}` : "",
    monetization ? `Monetization: ${monetization}` : "",
  ].filter(Boolean);
  const pitch = pitchLines.join("\n\n").slice(0, 1600);

  const lines: string[] = [];
  lines.push(
    `TEAM REVIEW — canonical revised plan (revision ${revision}, panel verdict ${String(
      review.verdict ?? "caution"
    ).toUpperCase()})`
  );
  lines.push(`Headline: ${headline || "(none)"}`);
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
