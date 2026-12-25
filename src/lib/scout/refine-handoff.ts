/**
 * Research chat → Refine handoff (FIX 2026-12-26).
 *
 * Research answers deliberately do NOT emit the {title, idea} PRD block, so
 * Home had no result/CTA to move forward. This pure module turns the chat
 * thread (user turns + research findings + MVP feature bullets) into a
 * ready-to-create Refine idea: title, concept pitch, 6–10 concrete MVP
 * features, derived audience, monetization and full research context.
 */
import { cleanFeatureList, isGenericAudience } from "./review-brief.ts";

export type HandoffSource = {
  id?: number;
  title?: string;
  url?: string;
  domain?: string;
};

export type HandoffMessage = {
  role: "user" | "assistant";
  content: string;
  sources?: HandoffSource[];
};

export type RefineHandoff = {
  title: string;
  idea: string;
  features: string[];
  targetAudience: string;
  monetization: string | null;
  context: string;
};

export const APPROVAL_INTENT_RE =
  /\b(?:okay|ok|fine|happy|good)\s+with\s+(?:this|it|that)\b|\b(?:sounds?|looks?)\s+good\b|\bi(?:'m| am)\s+(?:okay|ok|happy)\b|\blet(?:'s| us)\s+(?:do|build|go|develop|proceed)\b|\bgo\s+ahead\b|\bdevelop\s+(?:this|it)\b|\bbuild\s+(?:this|it)\b|\bapprove(?:d)?\b/i;

export function isApprovalIntent(text: string): boolean {
  return APPROVAL_INTENT_RE.test(String(text ?? ""));
}

/** True when an assistant answer reads like research findings (not small talk). */
export function looksLikeResearchAnswer(
  text: string,
  hasSources = false,
  hasAgents = false
): boolean {
  if (hasSources || hasAgents) return true;
  const t = String(text ?? "").trim();
  if (t.length < 160) return false;
  return (
    /(?:^|\n)\s*(?:#{1,3}\s|\*\*|[-*•]\s|\d+[.)]\s)/.test(t) ||
    /\b(mvp|features?|competitors?|pricing|market|gaps?|opportunit(?:y|ies)|users?\s+expect)\b/i.test(
      t
    )
  );
}

function stripMarkdown(raw: string): string {
  return String(raw ?? "")
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/[*_`>#]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function sentencesOf(raw: string): string[] {
  return stripMarkdown(raw)
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 20);
}

function titleCase(s: string): string {
  const small = new Set(["a", "an", "the", "and", "or", "for", "of", "in", "on", "to", "with", "by", "from", "at"]);
  return s
    .split(/\s+/)
    .filter(Boolean)
    .map((w, i) =>
      i > 0 && small.has(w.toLowerCase())
        ? w.toLowerCase()
        : w.charAt(0).toUpperCase() + w.slice(1)
    )
    .join(" ");
}

function deriveTitle(messages: HandoffMessage[]): string {
  const userTurns = messages.filter(
    (m) => m.role === "user" && !isApprovalIntent(m.content)
  );
  for (const msg of [...userTurns].reverse()) {
    let raw = stripMarkdown(msg.content)
      .replace(
        /^(?:please\s+)?(?:research|researching|analyse|analyze|look\s+into|look\s+at|explore|find|check|what\s+about|tell\s+me\s+about|ideas?\s+for)\s+/i,
        ""
      )
      .replace(/[?!.]+$/g, "")
      .trim();
    raw = raw.replace(
      /\b(?:market\s+research|research|analysis|competitors?|apps?\s+like|opportunity)\b/gi,
      " "
    );
    raw = raw.replace(/\s+/g, " ").replace(/^[\s,;:-]+|[\s,;:-]+$/g, "");
    if (raw.length < 3) continue;
    const words = raw.split(/\s+/).slice(0, 7).join(" ");
    const title = titleCase(words).slice(0, 72).trim();
    if (title.length >= 3) return title;
  }
  const firstAssistant = messages.find((m) => m.role === "assistant");
  const heading = firstAssistant
    ? String(firstAssistant.content ?? "").match(/^\s*#{1,3}\s+(.{3,72})/m)?.[1]
    : null;
  if (heading) return stripMarkdown(heading).slice(0, 72);
  return "Refined Research Idea";
}

function extractFeatureBullets(messages: HandoffMessage[]): string[] {
  const out: string[] = [];
  let currentHeading = "";
  let sawHeading = false;
  for (const m of messages) {
    if (m.role !== "assistant") continue;
    for (const raw of String(m.content ?? "").split(/\r?\n/)) {
      const line = raw.trim();
      if (!line) continue;
      const heading =
        line.match(/^#{1,4}\s+(.+)$/)?.[1] ??
        line.match(/^\*\*([^*]+)\*\*\s*:?\s*$/)?.[1];
      if (heading) {
        currentHeading = stripMarkdown(heading).replace(/[:.]+$/g, "").trim();
        sawHeading = true;
        continue;
      }
      const bullet = line.match(/^(?:[-*•]|\d+[.)])\s+(.+)$/);
      if (!bullet) continue;
      const featureSection = /feature|mvp|what to build|build list|scope|capabilit/i.test(
        currentHeading
      );
      const nonFeatureSection = /gap|complain|competitor|what (?:already )?exists|pricing|monet|who it|audience|market/i.test(
        currentHeading
      );
      if (sawHeading && (!featureSection || nonFeatureSection)) continue;
      const text = stripMarkdown(bullet[1])
        .replace(/^(?:mvp\s+)?feature\s*[:\-–—]\s*/i, "")
        .trim();
      if (text.length >= 6) out.push(text);
    }
  }
  const prose = messages
    .filter((m) => m.role === "assistant")
    .map((m) => stripMarkdown(m.content))
    .join(" ");
  const cap = prose.match(
    /\b(?:adding|adds|including|includes|providing|provides|offering|offers)\s+([^.;]+)/i
  );
  if (cap) {
    for (const part of cap[1].split(/,|\band\b/i)) {
      const t = part.trim().replace(/^(?:a|an|the)\s+/i, "");
      if (t.length >= 6) out.push(t);
    }
  }
  return cleanFeatureList(out, 20);
}

function extractAudience(messages: HandoffMessage[], title: string): string {
  const all = messages
    .filter((m) => m.role === "assistant" || m.role === "user")
    .map((m) => String(m.content ?? ""))
    .join("\n");
  const labeled = all.match(
    /(?:target\s+audience|who\s+it(?:'s|\s+is)\s+for|ideal\s+(?:user|customer)|built\s+for|designed\s+for|audience)\**\s*[:\-–—]\s*\**\s*([^\n]+)/i
  );
  if (labeled) {
    const val = stripMarkdown(labeled[1])
      .split(/\s+(?:Why|Monetization|Pricing|Features|MVP|Gaps?)\b/i)[0]
      .trim()
      .slice(0, 260);
    if (val.length >= 6 && !isGenericAudience(val)) return val;
  }
  const prose = messages
    .filter((m) => m.role === "assistant")
    .map((m) => stripMarkdown(m.content))
    .join(" ");
  const aimedRe =
    /\b(?:aimed\s+at|built\s+for|designed\s+for|made\s+for|ideal\s+for)\s+([^.;]{8,120})/gi;
  let aimed: RegExpExecArray | null;
  while ((aimed = aimedRe.exec(prose))) {
    const before = prose.slice(Math.max(0, aimed.index - 14), aimed.index);
    // Skip negative gap bullets ("Not built for chaotic schedules").
    if (/\b(?:not|isn't|aren't|never|no longer)\s*$/i.test(before)) continue;
    const val = aimed[1]
      .replace(/\s+(?:because|so|which|that|but|and they)\b.*$/i, "")
      .trim()
      .slice(0, 200);
    if (val.length >= 8 && !isGenericAudience(val)) return val;
  }
  // Derive from the research request/title: "Habit Tracking Apps for Busy Parents"
  // → "Busy Parents who need habit tracking apps".
  const forMatch = title.match(/^(.{3,64}?)\s+for\s+([^,.;]{3,60})$/i);
  if (forMatch) {
    const topic = forMatch[1].trim().toLowerCase();
    const who = titleCase(forMatch[2].trim());
    return `${who} who need ${topic}`;
  }
  return "";
}

function extractMonetization(messages: HandoffMessage[]): string | null {
  const all = messages
    .filter((m) => m.role === "assistant")
    .map((m) => String(m.content ?? ""))
    .join("\n");
  const labeled = all.match(
    /(?:monetization|monetisation|pricing(?:\s+signals?)?|business\s+model|revenue(?:\s+model)?)\**\s*[:\-–—]\s*\**\s*([^\n]+)/i
  );
  if (labeled) {
    const val = stripMarkdown(labeled[1]).trim().slice(0, 200);
    if (val) return val;
  }
  const sentence = sentencesOf(all).find((s) =>
    /\b(subscription|freemium|paid\s+(?:tier|plan)|per\s+month|\/mo\b|one-?time|in-?app\s+purchase|ad-?supported|credits?)\b/i.test(
      s
    )
  );
  return sentence ? sentence.slice(0, 200) : null;
}

function deriveIdea(messages: HandoffMessage[]): string {
  const assistants = messages.filter((m) => m.role === "assistant");
  for (let i = assistants.length - 1; i >= 0; i -= 1) {
    const sents = sentencesOf(assistants[i].content);
    if (sents.length > 0) {
      const text = sents.slice(0, 2).join(" ").slice(0, 600).trim();
      if (text.length >= 12) return text;
    }
  }
  const lastUser = [...messages]
    .reverse()
    .find((m) => m.role === "user" && !isApprovalIntent(m.content));
  if (lastUser) {
    const t = stripMarkdown(lastUser.content);
    if (t.length >= 12) return t.slice(0, 600);
  }
  return "";
}

/** Full research transcript (incl. source titles/URLs) — becomes Refine context. */
export function buildHandoffContext(messages: HandoffMessage[]): string {
  const parts: string[] = [];
  for (const m of messages) {
    const who = m.role === "user" ? "User" : "Assistant";
    parts.push(`${who}:\n${String(m.content ?? "").trim()}`);
    if (m.sources?.length) {
      parts.push(
        `Sources:\n${m.sources
          .map((s) => `[${s.id ?? "?"}] ${s.title ?? ""}${s.url ? ` — ${s.url}` : ""}`)
          .join("\n")}`
      );
    }
  }
  return parts.join("\n\n").slice(0, 14000);
}

/** Deterministic extraction from the chat thread (no AI). */
export function buildRefineHandoff(messages: HandoffMessage[]): RefineHandoff {
  const clean = (Array.isArray(messages) ? messages : [])
    .filter(
      (m) =>
        (m?.role === "user" || m?.role === "assistant") &&
        typeof m?.content === "string" &&
        m.content.trim()
    )
    .slice(-20);
  const title = deriveTitle(clean);
  const extractedFeatures = extractFeatureBullets(clean);
  const audience =
    extractAudience(clean, title) ||
    `People researching ${title} who face the gaps identified in this research`;
  const monetization = extractMonetization(clean);
  const salientUser = [...clean]
    .reverse()
    .find((m) => m.role === "user" && !isApprovalIntent(m.content));
  const idea =
    deriveIdea(clean) ||
    `A product concept developed from the research chat: ${title}.${
      salientUser ? ` ${stripMarkdown(salientUser.content).slice(0, 240)}` : ""
    }`;
  return {
    title: title.slice(0, 72),
    idea: idea.slice(0, 800),
    features: extractedFeatures.slice(0, 10),
    targetAudience: audience.slice(0, 260),
    monetization,
    context: buildHandoffContext(clean),
  };
}

const FEATURE_PADS = [
  "Guided onboarding that sets up the user's first workflow in minutes",
  "Core workspace with saved progress and searchable history",
  "Smart search, filters and comparison across saved items",
  "Personalised recommendations based on the user's activity",
  "Reminders and notifications that keep users on track",
  "Simple account, plan and billing management",
  "Feedback and ratings loop that improves recommendations",
  "Share progress and results with a link or invite",
];

/**
 * Merge the optional AI draft with deterministic chat extraction and guarantee
 * 6–10 concrete MVP features + a derived (non-generic) audience. Source/tag
 * labels never survive cleanFeatureList.
 */
export function mergeRefineHandoff(
  base: RefineHandoff,
  draft: {
    features?: string[];
    pitch?: string;
    targetAudience?: string;
    monetization?: string;
  } | null
): RefineHandoff {
  const draftClean = cleanFeatureList(draft?.features ?? [], 10);
  const baseClean = cleanFeatureList(base.features, 10);
  const combined =
    draftClean.length >= 6 ? draftClean : [...draftClean, ...baseClean];
  const deduped: string[] = [];
  const seen = new Set<string>();
  const keyOf = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  for (const f of combined) {
    const key = keyOf(f);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    deduped.push(f);
  }
  const candidatePads = cleanFeatureList(
    [
      ...base.features,
      ...FEATURE_PADS.map((p) =>
        p
          .replace("{title}", base.title)
          .replace("{audience}", base.targetAudience)
      ),
    ],
    20
  );
  for (const pad of candidatePads) {
    if (deduped.length >= 6 && deduped.length <= 10) break;
    if (deduped.length >= 10) break;
    const key = keyOf(pad);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    deduped.push(pad);
  }
  for (const pad of FEATURE_PADS) {
    if (deduped.length >= 6) break;
    const key = keyOf(pad);
    if (!seen.has(key)) {
      seen.add(key);
      deduped.push(pad);
    }
  }
  const features = deduped.slice(0, 10);
  const draftAudience =
    draft?.targetAudience && !isGenericAudience(draft.targetAudience)
      ? draft.targetAudience.trim()
      : "";
  const baseAudience =
    base.targetAudience && !isGenericAudience(base.targetAudience)
      ? base.targetAudience.trim()
      : "";
  const targetAudience =
    draftAudience ||
    baseAudience ||
    `People researching ${base.title} who face the gaps identified in this research`;
  return {
    ...base,
    idea: draft?.pitch?.trim() || base.idea,
    features,
    targetAudience: targetAudience.slice(0, 260),
    monetization:
      (draft?.monetization?.trim() || base.monetization || null)?.slice(0, 200) ??
      null,
  };
}


