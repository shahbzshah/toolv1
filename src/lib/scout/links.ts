/**
 * Chat link hygiene — pure, client-safe. Models write `/refine/<invented-id>`
 * links in prose; those IDs don't match the real project/idea URLs. Replace
 * any refine link with the real `refineUrl` when we have it, or strip the
 * unverifiable link when we don't.
 */
export function sanitizeRefineLinks(
  text: string,
  realRefineUrl?: string | null
): string {
  const raw = String(text ?? "");
  if (!raw) return raw;
  // Matches "/refine/<anything>" with an optional origin, stopping at
  // whitespace, ")", "]" or a trailing quote.
  const REFINE_URL_RE = /(?:https?:\/\/[^\s)\]"']+)?\/refine\/[^\s)\]"']+/g;
  if (realRefineUrl) {
    return raw.replace(REFINE_URL_RE, realRefineUrl);
  }
  return raw
    .replace(REFINE_URL_RE, "")
    .replace(/\(\s*\)/g, "")
    .replace(/[ \t]{2,}/g, " ");
}
