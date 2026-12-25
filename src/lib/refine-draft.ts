/**
 * Shared "draft the first version of an idea from source material" helper.
 * Used by Play Store Hunter (POST /api/refine/draft) and crawler intake
 * (engine to-refine, Scout Make PRD) so every source lands in Refine with the
 * same quality: 6–10 concrete MVP features, a specific audience and a real
 * monetization model — never source labels ("hackernews") or generic defaults.
 */

import { chat } from "@/lib/ai";
import {
  parseDraftReply,
  type DraftIdea,
} from "@/lib/scout/review-brief";

export { parseDraftReply };
export type { DraftIdea };

export const DRAFT_SYSTEM = `You are a product strategist. You are given the full source material about a real opportunity (Play Store market analysis, a crawler item, a panel review brief, or idea notes). Draft the FIRST complete version of the app idea from it.

Output ONLY a fenced JSON block — no other text:

\`\`\`update
{
  "features": ["6-10 concrete, specific MVP features — what the app DOES, not vague goals"],
  "pitch": "2-3 complete sentences: what it is, who it's for, why it wins",
  "targetAudience": "specific audience derived from the source material — describe who they are, their situation and what they already do. NEVER 'General users', 'Everyone', or 'People searching for X apps on the Play Store'",
  "monetization": "concrete monetization model derived from the source (e.g. freemium with a paid tier, subscription per month, one-time purchase, ad-supported) — never 'Undecided' unless the source truly gives no signal"
}
\`\`\`

Rules:
- Features must be concrete and buildable (e.g. "offline-first task sync via local SQLite" not "great UX").
- NEVER output bare tags, platforms, categories or source labels as features ("ai", "app", "mobile", "android", "google play", "web app", "productivity", "hackernews", "hacker news", "show hn", "github", "reddit", "product hunt", "news", "generic template text").
- If the source contains a "TEAM REVIEW" section, that is the panel's revised plan and the founder's answers are authoritative facts: build features, pitch, audience and monetization from it, and ignore any earlier pitch/audience/scope that contradicts it.
- Otherwise, base everything on the source material: target the weaknesses and gaps it found, keep the strengths.
- For Play Store analysis, derive features from the complaint themes and gap, and the audience from WHO has those complaints (role, situation, country/market if stated) — not the raw scan keyword.
- "pitch" must be complete sentences — never cut off mid-sentence.
- "features" must be the COMPLETE list.`;

/**
 * Draft an idea from source material. Returns null on any failure (AI error,
 * unparsable reply, fewer than 4 real features) — the caller then lands Refine
 * with an empty feature list so the Draft button stays available, never junk.
 */
export async function draftIdeaFromSource(args: {
  title: string;
  sourceText: string;
  userId?: string | null;
  timeoutMs?: number;
  maxTokens?: number;
  minFeatures?: number;
}): Promise<DraftIdea | null> {
  const source = String(args.sourceText ?? "").trim();
  if (!source) return null;
  const user = `App: ${String(args.title ?? "").trim()}\n\nSource material:\n${source.slice(0, 12000)}`;
  try {
    const reply = await chat(
      [
        { role: "system", content: DRAFT_SYSTEM },
        { role: "user", content: user },
      ],
      {
        temperature: 0.6,
        maxTokens: args.maxTokens ?? 3000,
        timeoutMs: args.timeoutMs ?? 50_000,
        userId: args.userId,
      }
    );
    const draft = parseDraftReply(reply);
    if (!draft || draft.features.length < (args.minFeatures ?? 4)) return null;
    return draft;
  } catch (err) {
    console.warn(
      "[refine-draft] draft failed:",
      err instanceof Error ? err.message.slice(0, 200) : err
    );
    return null;
  }
}
