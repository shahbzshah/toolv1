/**
 * Product-title cleaner for engine ideas.
 *
 * The deterministic engine brief writes idea text as
 * "Mobile app · AI: Chai: Chat AI Platform" (platform · category: name).
 * Used verbatim as the Idea title it leaked tag prefixes into the browser
 * title, breadcrumb, H1, Refine's Product Identity card and the analyst
 * greeting. This strips leading tag/category segments and keeps the product
 * name itself ("Chai: Chat AI Platform").
 */

const PLATFORM_SEG =
  /^(?:mobile(?:\s*(?:\+|and)\s*web)?(?:\s+app)?|web(?:\s+app)?|desktop(?:\s+app)?|android|ios|ai(?:\s+(?:app|tool|platform|assistant))?|saas|app|apps?)$/i;

const CATEGORY_SEG =
  /^(?:ai|developer tools?|devtools?|finance|fintech|health|fitness|education|productivity|commerce|e-?commerce|social|media|gaming|games?|general|business|marketing|design|utilit(?:y|ies)|lifestyle|news|travel|food|music|video|photo(?:graphy)?|shopping|communication|tools?|software|tech(?:nology)?|entertainment|kids|parenting|sports|automotive|real estate)$/i;

function isTagSegment(seg: string): boolean {
  const t = seg.trim().toLowerCase();
  if (!t || t.length > 32) return false;
  return PLATFORM_SEG.test(t) || CATEGORY_SEG.test(t);
}

export function cleanIdeaTitle(raw: unknown): string {
  let s = String(raw ?? "").replace(/\s+/g, " ").trim();
  if (!s) return "";
  // Strip up to three leading "tag:" / "tag ·" segments.
  for (let i = 0; i < 3; i++) {
    const m = s.match(/^([^·:]{1,32}?)\s*(?:·|:)\s*(.+)$/);
    if (!m) break;
    if (!isTagSegment(m[1])) break;
    s = m[2].trim();
  }
  return s;
}
