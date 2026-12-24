/**
 * Quote-aware <img> tag scanning for alt detection/healing.
 *
 * The old regex (`/<img\b(?![^>]*\balt\s*=)[^>]*>/`) broke on real Stitch
 * screens in two ways:
 * - `data-alt="…"` matched `\balt\s*=`, so a tag with only data-alt was
 *   treated as already having alt and never healed.
 * - A `>` inside a quoted attribute value (e.g. an SVG data URI in src)
 *   ended the tag match early, so a real alt after it was never seen.
 *
 * This scanner walks the tag respecting single/double quotes, parses
 * attribute names properly (data-alt is not alt), and tolerates
 * non-breaking / zero-width whitespace around attribute names and `=`.
 */

export type ImgTag = {
  /** Full tag text, from `<img` through the closing `>`. */
  tag: string;
  /** Index of `<img` in the source. */
  index: number;
  /** True only for a real `alt` attribute (not `data-alt`). */
  hasAlt: boolean;
};

const ZERO_WIDTH = /[\u200b-\u200d\ufeff]/g;
const ZERO_WIDTH_ONE = /[\u200b-\u200d\ufeff]/;

function isSpace(ch: string): boolean {
  return /\s/.test(ch) || ch === "\u00a0" || ZERO_WIDTH_ONE.test(ch);
}

function normalizeAttrName(raw: string): string {
  return raw.replace(ZERO_WIDTH, "").toLowerCase();
}

/** Find the index just past the closing `>` of a tag starting at `start`, respecting quotes. */
function tagEnd(html: string, start: number): number {
  let quote: string | null = null;
  for (let i = start; i < html.length; i++) {
    const ch = html[i];
    if (quote) {
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === ">") {
      return i + 1;
    }
  }
  return html.length;
}

/** Parse attribute names inside one tag and report whether a real alt exists. */
function tagHasAlt(tag: string): boolean {
  // Skip "<img"
  let i = 4;
  while (i < tag.length) {
    // Skip whitespace and stray slashes between attributes.
    while (i < tag.length && (isSpace(tag[i]) || tag[i] === "/")) i++;
    if (i >= tag.length || tag[i] === ">") break;

    const nameStart = i;
    while (
      i < tag.length &&
      !isSpace(tag[i]) &&
      tag[i] !== "=" &&
      tag[i] !== "/" &&
      tag[i] !== ">"
    ) {
      i++;
    }
    const name = normalizeAttrName(tag.slice(nameStart, i));
    if (name === "alt") return true;
    if (!name) {
      i++;
      continue;
    }

    // Skip an optional =value (quoted or bare).
    while (i < tag.length && isSpace(tag[i])) i++;
    if (tag[i] === "=") {
      i++;
      while (i < tag.length && isSpace(tag[i])) i++;
      const q = tag[i];
      if (q === '"' || q === "'") {
        i++;
        while (i < tag.length && tag[i] !== q) i++;
        if (i < tag.length) i++; // closing quote
      } else {
        while (i < tag.length && !isSpace(tag[i]) && tag[i] !== ">") i++;
      }
    }
  }
  return false;
}

export function findImgTags(html: string): ImgTag[] {
  const out: ImgTag[] = [];
  const lower = html.toLowerCase();
  let from = 0;
  for (;;) {
    const index = lower.indexOf("<img", from);
    if (index === -1) break;
    const after = html[index + 4];
    // Must be a real tag boundary: <img>, <img/>, <img ...> — not <image>.
    if (after !== undefined && !isSpace(after) && after !== "/" && after !== ">") {
      from = index + 4;
      continue;
    }
    const end = tagEnd(html, index);
    const tag = html.slice(index, end);
    out.push({ tag, index, hasAlt: tagHasAlt(tag) });
    from = end;
  }
  return out;
}

/** Add alt="" to every <img> that has no real alt attribute. */
export function addMissingImgAlt(html: string): string {
  if (!html) return html;
  const missing = findImgTags(html).filter((t) => !t.hasAlt);
  if (missing.length === 0) return html;
  let out = html;
  // Insert back-to-front so earlier indexes stay valid.
  for (let k = missing.length - 1; k >= 0; k--) {
    const { tag, index } = missing[k];
    const insertAt = tag.endsWith("/>")
      ? index + tag.length - 2
      : tag.endsWith(">")
        ? index + tag.length - 1
        : index + tag.length;
    out = `${out.slice(0, insertAt)} alt=""${out.slice(insertAt)}`;
  }
  return out;
}
