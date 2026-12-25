import { prisma } from "@/lib/db";
import { chatJson } from "@/lib/ai";
import { completeAiUsage, estimateTokens, logAiUsage } from "@/lib/usage";
import { getSetting } from "@/lib/settings";
import {
  dealThemeCandidates,
  describeDesignTheme,
  getDesignTheme,
  parseDesignThemeSnapshot,
  pickValidThemeCandidate,
  themeCandidatesList,
  type DesignMemory,
  type DesignTheme,
  type DesignThemeCandidate,
  type DesignThemeSnapshot,
} from "@/lib/design-themes";

export const DESIGN_PILOT_SETTING_KEY = "DESIGN_PILOT_MODE";

/** Reversible pilot flag: env wins, otherwise the admin system vault setting. */
export async function isDesignPilotEnabled(): Promise<boolean> {
  const env = (process.env.DESIGN_PILOT_MODE || "").trim().toLowerCase();
  if (env) return ["pilot", "on", "1", "true", "enabled"].includes(env);
  try {
    const value = (await getSetting(DESIGN_PILOT_SETTING_KEY))?.trim().toLowerCase();
    return !!value && ["pilot", "on", "1", "true", "enabled"].includes(value);
  } catch {
    return false;
  }
}

/** Build user-scoped design memory from theme events (no secrets/content). */
export async function loadDesignMemory(userId: string): Promise<DesignMemory> {
  const events = await prisma.designThemeEvent
    .findMany({
      where: { userId },
      orderBy: { createdAt: "desc" },
      take: 200,
      select: { themeId: true, type: true },
    })
    .catch(() => []);

  const recentThemeIds: string[] = [];
  for (const ev of events) {
    if (ev.type !== "used") continue;
    if (!recentThemeIds.includes(ev.themeId)) recentThemeIds.push(ev.themeId);
    if (recentThemeIds.length >= 2) break;
  }

  const latestFeedback = new Map<string, "liked" | "disliked">();
  for (const ev of events) {
    if (ev.type !== "liked" && ev.type !== "disliked") continue;
    if (!latestFeedback.has(ev.themeId)) latestFeedback.set(ev.themeId, ev.type);
  }
  const likedThemeIds: string[] = [];
  const dislikedThemeIds: string[] = [];
  for (const [themeId, type] of latestFeedback) {
    if (type === "liked") likedThemeIds.push(themeId);
    else dislikedThemeIds.push(themeId);
  }
  return { recentThemeIds, likedThemeIds, dislikedThemeIds };
}

export async function recordThemeEvent(input: {
  userId: string;
  projectId?: string | null;
  themeId: string;
  type: "used" | "liked" | "disliked" | "shuffled";
}): Promise<void> {
  await prisma.designThemeEvent
    .create({
      data: {
        userId: input.userId,
        projectId: input.projectId ?? null,
        themeId: input.themeId.slice(0, 80),
        type: input.type,
      },
    })
    .catch((err) => {
      console.warn("[design-theme] event failed:", err instanceof Error ? err.message : err);
    });
}

export type ChooseThemeResult = {
  theme: DesignTheme;
  candidates: DesignThemeCandidate[];
  reason: string;
  source: "ai" | "random-fallback" | "saved" | "shuffled" | "manual";
  reused: boolean;
  snapshot: DesignThemeSnapshot;
};

type ExistingPromptTheme = {
  designThemeId?: string | null;
  designThemeSnapshot?: string | null;
  designDirectionReason?: string | null;
  designDirectionSource?: string | null;
};

/**
 * Choose the design direction for a project's Stitch prompt.
 * - Reuses the saved theme on ordinary regenerations (stable per project).
 * - On first choose or explicit shuffle: weighted random deal (no default) +
 *   AI picks from only those candidates using the idea and user memory.
 * - Any AI/runtime failure falls back to a random candidate, never a default.
 */
export async function chooseDesignTheme(input: {
  userId: string;
  projectId: string;
  idea: { title: string; pitch: string; targetAudience?: string; features: string[]; platform?: string | null };
  shuffle?: boolean;
  manualThemeId?: string | null;
  existingPrompt?: ExistingPromptTheme | null;
}): Promise<ChooseThemeResult> {
  const manual = getDesignTheme(input.manualThemeId);
  if (manual) {
    const existingSnap0 = parseDesignThemeSnapshot(input.existingPrompt?.designThemeSnapshot);
    const candidates = existingSnap0?.candidates?.length
      ? existingSnap0.candidates
      : themeCandidatesList(dealThemeCandidates({ count: 3 }));
    const withManual = candidates.some((c) => c.id === manual.id)
      ? candidates
      : [...themeCandidatesList([manual]), ...candidates].slice(0, 3);
    return {
      theme: manual,
      candidates: withManual,
      reason: "Picked manually from engine candidates.",
      source: "manual",
      reused: false,
      snapshot: { theme: manual, candidates: withManual },
    };
  }
  const existingSnap = parseDesignThemeSnapshot(input.existingPrompt?.designThemeSnapshot);
  if (!input.shuffle && existingSnap && input.existingPrompt?.designThemeId === existingSnap.theme.id) {
    const prevSource = input.existingPrompt.designDirectionSource;
    return {
      theme: existingSnap.theme,
      candidates: existingSnap.candidates,
      reason: input.existingPrompt.designDirectionReason || "",
      source: prevSource === "ai" || prevSource === "random-fallback" ? prevSource : "saved",
      reused: true,
      snapshot: existingSnap,
    };
  }

  const memory = await loadDesignMemory(input.userId);
  const dealt = dealThemeCandidates({ memory, count: 3 });
  const candidates = dealt.length > 0 ? dealt : dealThemeCandidates({ count: 3 });
  const candidateList = themeCandidatesList(candidates);

  const memorySummary = [
    memory.recentThemeIds.length
      ? `Recently used themes (avoid repeating when possible): ${memory.recentThemeIds.join(", ")}.`
      : "No recent theme history yet.",
    memory.likedThemeIds.length ? `Liked themes: ${memory.likedThemeIds.join(", ")}.` : "No liked themes yet.",
    memory.dislikedThemeIds.length ? `Disliked themes: ${memory.dislikedThemeIds.join(", ")}.` : "No disliked themes yet.",
  ].join(" ");

  const candidateText = candidates
    .map((t) => {
      return (
        `- id: ${t.id}\n  name: ${t.name} (${t.mode})\n  intent: ${t.tagline}\n  material: ${t.material[0]}\n  tokens: background ${t.tokens.bg}, surface ${t.tokens.surface}, primary ${t.tokens.primary}, secondary ${t.tokens.secondary}, accent ${t.tokens.accent}\n  fit note: ${describeDesignTheme(t).slice(0, 180)}`
      );
    })
    .join("\n\n");

  const system =
    "You are the design director for an app studio. Choose ONE of the randomly dealt design themes for the project. Respond ONLY with valid JSON (no markdown).";
  const user = `Choose the best design theme for this app idea.

App: ${input.idea.title}
Pitch: ${input.idea.pitch}
Audience: ${input.idea.targetAudience || "n/a"}
Platform: ${input.idea.platform || "AI decides"}
Features: ${input.idea.features.slice(0, 10).join("; ") || "n/a"}

RANDOMLY DEALT CANDIDATES — you may only choose one of these exact ids:
${candidateText}

User design memory:
${memorySummary}

Guidance:
- Pick the candidate that best fits this app's job, audience, and platform.
- Every candidate was dealt fairly; there is no default theme. Do not pick an id that is not listed.
- Use memory to avoid repeats and respect likes/dislikes, but do not force a theme if another candidate fits this app better.
- Return a short specific reason (max 30 words).

Return JSON: {"themeId": string, "reason": string}`;

  let chosen: DesignTheme | null = null;
  let reason = "";
  let source: "ai" | "random-fallback" = "random-fallback";

  try {
    const attemptId = await logAiUsage({
      userId: input.userId,
      projectId: input.projectId,
      kind: "design",
      tokensIn: estimateTokens(system.length + user.length),
    });
    try {
      const result = await chatJson<{ themeId?: unknown; reason?: unknown }>(
        [
          { role: "system", content: system },
          { role: "user", content: user },
        ],
        { temperature: 0.3, maxTokens: 350, userId: input.userId }
      );
      const valid = pickValidThemeCandidate(candidates, result?.themeId);
      if (valid) {
        chosen = valid;
        reason = typeof result?.reason === "string" ? result.reason.trim().slice(0, 240) : "";
        source = "ai";
      } else {
        reason = "AI picked a theme outside the random shortlist; kept the first random candidate.";
      }
      await completeAiUsage(attemptId, estimateTokens(JSON.stringify(result ?? {}).length));
    } catch (err) {
      // Selection is advisory: never block prompt generation if this AI call
      // fails. The prompt call itself will surface any provider failure.
      console.warn("[design-theme] AI selection failed, using random candidate:", err instanceof Error ? err.message : err);
      reason = "AI theme selection was unavailable; kept a random candidate.";
    }
  } catch (err) {
    console.warn("[design-theme] selection usage log failed:", err instanceof Error ? err.message : err);
    reason = "AI theme selection was unavailable; kept a random candidate.";
  }

  if (!chosen) {
    // Never fall back to a hardcoded default — keep the first random candidate.
    chosen = candidates[0];
    source = "random-fallback";
  }

  const theme = getDesignTheme(chosen.id) ?? chosen;
  const snapshot: DesignThemeSnapshot = { theme, candidates: candidateList };
  return {
    theme,
    candidates: candidateList,
    reason,
    source,
    reused: false,
    snapshot,
  };
}
