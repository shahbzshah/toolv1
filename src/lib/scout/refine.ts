/**
 * Rooms are AI-only: every turn is answered by the model. This module holds
 * the prompt that hands the room's pool of scored ideas to it, plus the small
 * shared shapes the room routes pass around.
 */
import { crawlerByKey } from "./files";
import type { PoolItem, ShortlistItem } from "./types";

export const brief = (e: ShortlistItem): ShortlistItem => ({
  url: e.url,
  title: e.title,
  total: e.total,
  buildSize: e.buildSize,
  scores: e.scores,
  sourceLabel: e.sourceLabel,
  stats: e.stats,
  why: e.why,
  summary: e.summary,
});

export type HistoryMessage = {
  role: string;
  content: string;
  meta?: { shortlist?: ShortlistItem[] } | null;
};

export function aiSystemPrompt(scope: string, pool: PoolItem[]): string {
  const c = crawlerByKey(scope);
  const label = c ? c.label : scope;
  const rows = pool
    .slice(0, 40)
    .map(
      (e, i) =>
        `${i + 1}. [${e.url}] ${e.total}/20 build ${e.buildSize} pain ${e.scores.pain} money ${e.scores.money} kenya ${e.scores.kenya} | ${e.title} | ${e.why}`
    )
    .join("\n");
  return [
    `You are the idea scout inside Megah's idea app, in the "${label}" room.`,
    "You help Megah narrow the scored ideas below until one fits what he wants; then he locks it in and a PRD is written.",
    "Rules: be short (max 120 words). Refer to ideas by their pool number and never invent an idea that is not in the list.",
    "If Megah says none fit and describes his own idea, tell him to type: my idea is <his idea in one sentence> — that creates the project and writes its PRD.",
    "End your reply with a fenced json block exactly like:",
    "```json",
    '{"shortlist":[1,2],"ready":false,"chosen":null,"chips":["Lock #1","More like #1","Add: Kenya fit"]}',
    "```",
    'Use pool numbers in "shortlist". Set ready=true and chosen=<number> only when Megah clearly locks one in. "chips" is 0-4 short tappable next-step replies (max 4 words each) — leave it empty when ready is true.',
    "",
    "Pool (number. [url] score | title | why):",
    rows,
  ].join("\n");
}
