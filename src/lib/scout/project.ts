/**
 * The bridge from Scout (idea chat / digest / room / engine / Play Store)
 * into the pipeline: an idea becomes a real Project + approved Idea + its
 * PRD.md document, so every idea walks the same road —
 * 1 Ideas → 2 Refine → 3 Design → 4 Docs → 5 Export.
 *
 * The PRD lives ONLY as the PRD.md document inside Docs. Chats (Home, rooms)
 * never paste the PRD text — the AI answers in its own words and the buttons
 * under the reply (Continue to Refine · Open PRD doc) carry the links.
 */
import { prisma } from "@/lib/db";
import { inferAppPlatform, type AppPlatform } from "@/lib/platforms";
import { draftIdeaFromSource } from "@/lib/refine-draft";
import { sentenceSafeCut } from "@/lib/doc-health";
import { productName, writePrd, type PrdScores } from "./prd";
import { cleanFeatureList } from "./review-brief";

export type CreatePrdArgs = {
  userId: string;
  idea: string;
  title?: string;
  /** Concrete MVP features (e.g. from web research) — land on the Idea so
   * Refine opens with a real feature list instead of 0 / 0. */
  features?: string[];
  targetAudience?: string;
  monetization?: string;
  context?: string;
  sourceUrl?: string;
  scores?: PrdScores | null;
  ownerName?: string;
  category?: string;
  platform?: "mobile" | "web" | "desktop" | null;
};

export type CreatePrdResult = {
  projectId: string;
  ideaId: string;
  title: string;
  prd: string;
  refineUrl: string;
  docsUrl: string;
  exportUrl: string;
};

function pitchOf(idea: string): string {
  // Cut on a sentence boundary — a stored pitch is never truncated mid-sentence.
  return sentenceSafeCut(idea, 320);
}

/** Deterministic PRD markdown (crawler skeleton, no LLM) for an idea. */
export function prdMarkdown(args: {
  idea: string;
  name?: string;
  context?: string;
  sourceUrl?: string;
  scores?: PrdScores | null;
  ownerName?: string;
  features?: string[];
  targetAudience?: string;
  monetization?: string;
  platform?: "mobile" | "web" | "desktop" | null;
}): string {
  const ideaText = String(args.idea || "").trim();
  if (!ideaText) throw new Error("Empty idea — nothing to write a PRD for.");
  return writePrd({
    idea: ideaText,
    name: (args.name || productName(ideaText)).trim(),
    context: args.context,
    sourceUrl: args.sourceUrl,
    scores: args.scores ?? null,
    owner: args.ownerName || "Megah",
    features: args.features,
    targetAudience: args.targetAudience,
    monetization: args.monetization,
    platform: args.platform ?? null,
  });
}

/**
 * Guarantees the idea has its PRD.md document in Docs without overwriting an
 * existing one. Used by the routes that create their own Project rows (engine
 * items, Play Store opportunities) so their ideas reach Docs the same way
 * createPrdProject's ideas do.
 */
export async function ensurePrdDoc(
  ideaId: string,
  args: {
    idea: string;
    name?: string;
    context?: string;
    sourceUrl?: string;
    scores?: PrdScores | null;
    ownerName?: string;
    features?: string[];
    targetAudience?: string;
    monetization?: string;
    platform?: "mobile" | "web" | "desktop" | null;
  }
): Promise<{ created: boolean; content: string }> {
  const existing = await prisma.document.findUnique({
    where: { ideaId_kind: { ideaId, kind: "PRD" } },
    select: { id: true, content: true },
  });
  if (existing && existing.content.trim()) {
    return { created: false, content: existing.content };
  }
  const content = prdMarkdown(args);
  if (existing) {
    await prisma.document.update({ where: { id: existing.id }, data: { content } });
    return { created: false, content };
  }
  await prisma.document.create({ data: { ideaId, kind: "PRD", content } });
  return { created: true, content };
}

export async function createPrdProject(args: CreatePrdArgs): Promise<CreatePrdResult> {
  const ideaText = String(args.idea || "").trim();
  if (!ideaText) throw new Error("Empty idea — nothing to write a PRD for.");
  const title = (args.title || productName(ideaText)).trim();
  // Platform is written at creation time (never left null for the docs to
  // guess "Web application"): explicit arg wins, else detect from the idea.
  const platform: AppPlatform | null =
    args.platform !== undefined ? args.platform : inferAppPlatform(ideaText);
  let features = cleanFeatureList(args.features ?? [], 12);
  let targetAudience = args.targetAudience?.trim() || "";
  let monetization = args.monetization?.trim() || null;
  let pitch = pitchOf(ideaText);
  // Scout/Make-PRD intake: fewer than 4 concrete features (or none) → draft
  // 6–10 from the item content at creation, same quality as the Play Store
  // draft. If the draft fails, features stay empty (Draft button in Refine),
  // never a junk list.
  if (features.length < 4) {
    const draft = await draftIdeaFromSource({
      title,
      sourceText: [ideaText, args.context].filter(Boolean).join("\n\n"),
      userId: args.userId,
    });
    if (draft) {
      features = draft.features;
      if (draft.targetAudience && !targetAudience) targetAudience = draft.targetAudience;
      if (draft.monetization && !monetization) monetization = draft.monetization;
      if (draft.pitch) pitch = sentenceSafeCut(draft.pitch, 4000);
    }
  }
  const prd = prdMarkdown({
    idea: ideaText,
    name: title,
    context: args.context,
    sourceUrl: args.sourceUrl,
    scores: args.scores ?? null,
    ownerName: args.ownerName,
    features,
    targetAudience,
    monetization: monetization ?? undefined,
    platform,
  });

  const prefs = [
    args.sourceUrl ? `Source: ${args.sourceUrl}` : "",
    args.scores
      ? `Crawler score: ${args.scores.total}/20 (pain ${args.scores.pain}, money ${args.scores.money}, build ${args.scores.build} ${args.scores.buildSize}, kenya ${args.scores.kenya})`
      : "",
    args.context ? `\nContext:\n${args.context}` : "",
  ]
    .filter(Boolean)
    .join("\n");

  const project = await prisma.project.create({
    data: {
      userId: args.userId,
      name: title,
      category: args.category || "from-idea-chat",
      platform,
      status: "refine",
      // Keep the source material on the project so the Refine "Draft idea"
      // button stays available when no draft could be produced at creation.
      preferences: prefs || `Source brief:\n${ideaText.slice(0, 4000)}`,
      ideas: {
        create: {
          title,
          pitch,
          features: JSON.stringify(features),
          targetAudience: targetAudience || "To be sharpened in Refine",
          monetization: monetization || null,
          status: "approved",
          documents: { create: { kind: "PRD", content: prd } },
        },
      },
    },
    include: { ideas: true },
  });
  const idea = project.ideas[0];
  return {
    projectId: project.id,
    ideaId: idea.id,
    title,
    prd,
    refineUrl: `/refine/${project.id}/${idea.id}`,
    docsUrl: `/docs/${idea.id}`,
    exportUrl: `/export/${idea.id}`,
  };
}
