/**
 * "What the AI does not know" list helpers (no server deps — shared by the
 * scorecard validator and the opportunity page).
 *
 * The scorecard merges the LLM's own unknowns with the canonical
 * STANDING_UNKNOWNS. Both describe the same four topics, the model in a
 * short paraphrase, so exact-string dedupe left each topic listed twice.
 * Topic keys collapse them.
 */

/** Topic slug for one "Title — detail" unknown line. Known topics share a
 *  slug across wordings; anything else keys on its own normalised text. */
export function unknownTopic(text: string): string {
  const t = String(text ?? "").toLowerCase();
  if (/retention|churn|\bd[17]\b|\bd30\b|day[- ]?(?:7|30)\b/.test(t)) return "retention";
  if (/\bdau\b|\bmau\b|active[- ]?user|monthly active|daily active/.test(t)) return "active-users";
  if (/\bcac\b|\bltv\b|ad efficiency|acquisition cost|lifetime value|ad spend/.test(t)) return "unit-economics";
  if (/\brevenue\b|\barpu\b|\bmrr\b|\barr\b/.test(t)) return "revenue";
  return t.replace(/[^a-z0-9]+/g, " ").trim().slice(0, 60);
}

/**
 * One entry per topic. `keep` picks the surviving wording:
 *  - "first"   — canonical list supplied first wins (scorecard validation)
 *  - "longest" — the richer sentence wins (cached analyses rendered in UI)
 * Output order follows each topic's first occurrence either way.
 */
export function dedupeUnknowns(
  list: string[],
  keep: "first" | "longest" = "first"
): string[] {
  const byTopic = new Map<string, string>();
  for (const raw of list) {
    const text = String(raw ?? "").replace(/\s+/g, " ").trim();
    if (!text) continue;
    const key = unknownTopic(text);
    const prev = byTopic.get(key);
    if (prev == null) byTopic.set(key, text);
    else if (keep === "longest" && text.length > prev.length) byTopic.set(key, text);
  }
  return [...byTopic.values()];
}
