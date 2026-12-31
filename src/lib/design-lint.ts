/**
 * Deterministic Design Lint for uploaded Stitch HTML.
 *
 * Local-only and advisory; inspired by Hallmark's Floor / Reflex / Finish
 * quality gates (MIT, https://github.com/Nutlope/hallmark). No AI calls and no
 * external services. Ambiguous heuristics are warnings, not hard failures.
 */

import { findImgTags } from "./img-alt.ts";

export type LintSeverity = "floor" | "reflex" | "finish";

export type LintFileInput = {
  filename: string;
  content: string;
};

export type LintFinding = {
  severity: LintSeverity;
  ruleId: string;
  message: string;
  file: string;
  line?: number;
  suggestion: string;
  snippet?: string;
};

export type LintCounts = { floor: number; reflex: number; finish: number };

export type DesignLintReport = {
  ok: boolean;
  files: number;
  findings: LintFinding[];
  counts: LintCounts;
  score: number;
};

type Rgb = { r: number; g: number; b: number };

const SEVERITY_COST: Record<LintSeverity, number> = { floor: 18, reflex: 6, finish: 2 };

function parseHexColor(raw: string): Rgb | null {
  const m = raw.trim().match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
  if (!m) return null;
  let h = m[1];
  if (h.length === 3) h = h.split("").map((c) => c + c).join("");
  return {
    r: parseInt(h.slice(0, 2), 16),
    g: parseInt(h.slice(2, 4), 16),
    b: parseInt(h.slice(4, 6), 16),
  };
}

function parseRgbColor(raw: string): Rgb | null {
  const m = raw.trim().match(/^rgba?\(\s*(\d{1,3})\s*[,\s]\s*(\d{1,3})\s*[,\s]\s*(\d{1,3})(?:\s*[,/]\s*([\d.]+))?\s*\)$/i);
  if (!m) return null;
  if (m[4] !== undefined && Number(m[4]) < 0.5) return null;
  const r = Number(m[1]);
  const g = Number(m[2]);
  const b = Number(m[3]);
  if ([r, g, b].some((v) => v < 0 || v > 255)) return null;
  return { r, g, b };
}

export function parseCssColor(raw: string | null | undefined): Rgb | null {
  if (!raw) return null;
  const value = raw.trim();
  if (value.startsWith("#")) return parseHexColor(value);
  if (/^rgba?\(/i.test(value)) return parseRgbColor(value);
  return null;
}

function channel(v: number): number {
  const c = v / 255;
  return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

export function relativeLuminance(rgb: Rgb): number {
  return 0.2126 * channel(rgb.r) + 0.7152 * channel(rgb.g) + 0.0722 * channel(rgb.b);
}

export function contrastRatio(a: Rgb, b: Rgb): number {
  const l1 = relativeLuminance(a);
  const l2 = relativeLuminance(b);
  const hi = Math.max(l1, l2);
  const lo = Math.min(l1, l2);
  return (hi + 0.05) / (lo + 0.05);
}

function rgbToHsl(rgb: Rgb): { h: number; s: number; l: number } {
  const r = rgb.r / 255;
  const g = rgb.g / 255;
  const b = rgb.b / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return { h: 0, s: 0, l };
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h: number;
  if (max === r) h = ((g - b) / d) % 6;
  else if (max === g) h = (b - r) / d + 2;
  else h = (r - g) / d + 4;
  return { h: ((h * 60) % 360 + 360) % 360, s, l };
}

function stripTags(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;|&#160;/gi, " ")
    .replace(/&[a-z]+;/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function lineAt(content: string, index: number): number {
  return content.slice(0, Math.max(0, index)).split(/\r?\n/).length;
}

function snippetAt(content: string, index: number, len = 120): string {
  return content.slice(Math.max(0, index - 12), index + len).replace(/\s+/g, " ").trim();
}

/** Nearest heading before an index — names the button's section in the fix prompt. */
export function sectionAt(content: string, index: number): string {
  const before = content.slice(0, Math.max(0, index));
  const matches = [...before.matchAll(/<h([1-6])[^>]*>([\s\S]*?)<\/h\1>/gi)];
  const last = matches[matches.length - 1];
  if (!last) return "";
  const text = stripTags(last[2] ?? "").slice(0, 60);
  return text;
}

function getAttr(tag: string, name: string): string | null {
  const m = tag.match(new RegExp(`(?:^|\\s)${name}\\s*=\\s*(["'])([\\s\\S]*?)\\1`, "i"));
  return m ? m[2] : null;
}

function hasAttr(tag: string, name: string): boolean {
  return new RegExp(`(?:^|\\s)${name}(?:\\s*=|\\s|>|$)`, "i").test(tag);
}

function parseDeclarations(block: string): {
  color: string | null;
  background: string | null;
  fontSizePx: number | null;
  fontWeight: number | null;
} {
  let color: string | null = null;
  let background: string | null = null;
  let fontSizePx: number | null = null;
  let fontWeight: number | null = null;
  for (const part of block.split(";")) {
    const idx = part.indexOf(":");
    if (idx < 0) continue;
    const prop = part.slice(0, idx).trim().toLowerCase();
    const val = part.slice(idx + 1).trim().replace(/\s*!important/i, "");
    if (prop === "color" && !val.includes("var(")) color = val;
    if ((prop === "background" || prop === "background-color") && !val.includes("gradient") && !val.includes("var(") && !val.includes("url(")) {
      background = val;
    }
    if (prop === "font-size") {
      const m = val.match(/^([\d.]+)px$/i);
      if (m) fontSizePx = Number(m[1]);
      const rem = val.match(/^([\d.]+)rem$/i);
      if (rem) fontSizePx = Number(rem[1]) * 16;
    }
    if (prop === "font-weight") {
      const n = Number(val);
      if (Number.isFinite(n)) fontWeight = n;
      if (/bold/i.test(val)) fontWeight = 700;
    }
  }
  return { color, background, fontSizePx, fontWeight };
}

function checkContrastPair(input: {
  colorRaw: string | null;
  bgRaw: string | null;
  fontSizePx: number | null;
  fontWeight: number | null;
  file: string;
  content: string;
  index: number;
  context: string;
}): LintFinding | null {
  const fg = parseCssColor(input.colorRaw);
  const bg = parseCssColor(input.bgRaw);
  if (!fg || !bg) return null;
  const ratio = contrastRatio(fg, bg);
  const large = (input.fontSizePx ?? 0) >= 24 || ((input.fontSizePx ?? 0) >= 18.66 && (input.fontWeight ?? 400) >= 700);
  const min = large ? 3 : 4.5;
  if (ratio >= min) return null;
  return {
    severity: "floor",
    ruleId: "contrast",
    message: `Text/background contrast is ${ratio.toFixed(2)}:1 (needs at least ${min}:1).`,
    file: input.file,
    line: lineAt(input.content, input.index),
    suggestion: "Darken the text or lighten the background until the contrast ratio meets WCAG AA.",
    snippet: snippetAt(input.content, input.index),
  };
}

function lintOne(file: LintFileInput): LintFinding[] {
  const content = file.content || "";
  const findings: LintFinding[] = [];
  const isHtml = /<html|<body|<div|<section|<main/i.test(content);

  if (isHtml) {
    // --- Document basics -------------------------------------------------
    if (!/<meta[^>]+name\s*=\s*["']viewport["']/i.test(content)) {
      findings.push({
        severity: "floor",
        ruleId: "missing-viewport",
        message: "HTML is missing a responsive viewport meta tag.",
        file: file.filename,
        suggestion: 'Add <meta name="viewport" content="width=device-width, initial-scale=1"> in <head>.',
      });
    }
    if (!/<title[^>]*>[\s\S]*?<\/title>/i.test(content)) {
      findings.push({
        severity: "finish",
        ruleId: "missing-title",
        message: "Page has no descriptive <title>.",
        file: file.filename,
        suggestion: "Add a short page title that names the screen.",
      });
    }

    // --- Images / labels / buttons ---------------------------------------
    for (const m of findImgTags(content)) {
      if (!m.hasAlt) {
        findings.push({
          severity: "floor",
          ruleId: "image-missing-alt",
          message: "Image is missing an alt attribute.",
          file: file.filename,
          line: lineAt(content, m.index ?? 0),
          suggestion: 'Add meaningful alt text, or alt="" if the image is purely decorative.',
          snippet: snippetAt(content, m.index ?? 0),
        });
      }
    }

    const labelForIds = new Set<string>();
    for (const lm of content.matchAll(/<label\b[^>]*for\s*=\s*["']([^"']+)["'][^>]*>/gi)) {
      labelForIds.add(lm[1]);
    }
    for (const m of content.matchAll(/<(input|textarea|select)\b[^>]*>/gi)) {
      const tag = m[0];
      const idx = m.index ?? 0;
      if (/^<input$/i.test(m[1]) && /type\s*=\s*["'](hidden|submit|button|reset|image)["']/i.test(tag)) continue;
      if (/aria-label|aria-labelledby|title\s*=/i.test(tag)) continue;
      const id = getAttr(tag, "id");
      if (id && labelForIds.has(id)) continue;
      // Wrapped inside a still-open <label> ... </label>?
      const before = content.slice(0, idx);
      const openLabel = before.toLowerCase().lastIndexOf("<label");
      const closeLabel = before.toLowerCase().lastIndexOf("</label>");
      if (openLabel > closeLabel) continue;
      findings.push({
        severity: "floor",
        ruleId: "form-control-without-label",
        message: `<${m[1].toLowerCase()}> has no associated label or accessible name.`,
        file: file.filename,
        line: lineAt(content, idx),
        suggestion: 'Add a visible <label for="...">, aria-label, or aria-labelledby; a placeholder is not a label.',
        snippet: snippetAt(content, idx),
      });
    }

    for (const m of content.matchAll(/<button\b([^>]*)>([\s\S]*?)<\/button>/gi)) {
      const attrs = m[1] ?? "";
      const inner = m[2] ?? "";
      if (/aria-label|aria-labelledby|title\s*=/i.test(attrs)) continue;
      if (stripTags(inner)) continue;
      if (/<img[^>]*alt\s*=\s*["'][^"']+/i.test(inner)) continue;
      const section = sectionAt(content, m.index ?? 0);
      findings.push({
        severity: "floor",
        ruleId: "button-without-name",
        message: `Icon-only button has no text or accessible name${
          section ? ` (in the "${section}" section)` : ""
        }.`,
        file: file.filename,
        line: lineAt(content, m.index ?? 0),
        suggestion:
          'REQUIRED: add aria-label="<the action this button performs>" to THIS <button> element (visible text inside it also works; a title alone is not enough).',
        snippet: snippetAt(content, m.index ?? 0),
      });
    }

    // --- Tracked caps / gradient AI-tell heuristics (advisory) -----------
    let trackedCaps = 0;
    for (const m of content.matchAll(/<([a-z0-9]+)\b[^>]*class\s*=\s*["'][^"']*["'][^>]*>([^<]{1,44})<\/\1>/gi)) {
      const open = m[0].slice(0, m[0].indexOf(">") + 1);
      const cls = getAttr(open, "class") ?? "";
      if (/uppercase/i.test(cls) && /tracking-(wide|wider|widest|\[[^\]]+\])/i.test(cls) && stripTags(m[2]).length > 0) {
        trackedCaps++;
      }
    }
    if (trackedCaps >= 4) {
      findings.push({
        severity: "reflex",
        ruleId: "repeated-tracked-caps",
        message: `${trackedCaps} tracked uppercase labels found — a common AI-generated pattern.`,
        file: file.filename,
        suggestion: "Keep tracked caps for at most one small eyebrow/metadata role; use sentence-case labels elsewhere.",
      });
    }
    for (const m of content.matchAll(/<([a-z0-9]+)\b[^>]*>/gi)) {
      const cls = getAttr(m[0], "class");
      if (cls && /bg-clip-text/i.test(cls) && /text-transparent/i.test(cls)) {
        findings.push({
          severity: "reflex",
          ruleId: "gradient-headline",
          message: "Gradient text treatment found on an element.",
          file: file.filename,
          line: lineAt(content, m.index ?? 0),
          suggestion: "Use solid ink for headlines unless a brand gradient is explicitly required.",
          snippet: snippetAt(content, m.index ?? 0),
        });
        break;
      }
    }
  }

  // --- CSS checks: focus, motion, contrast --------------------------------
  // Which theme the screen shows by default. Overrides scoped to the OTHER
  // theme (e.g. `html:not(.dark)` on a `<html class="dark">` screen) are not
  // on screen, so their contrast pair must not be reported as a finding.
  const htmlTag = content.match(/<html\b[^>]*>/i)?.[0] ?? "";
  const defaultDark =
    /\bclass\s*=\s*["'][^"']*\bdark\b/i.test(htmlTag) ||
    /<body\b[^>]*class\s*=\s*["'][^"']*\bdark\b/i.test(content);
  const defaultLight = /\bclass\s*=\s*["'][^"']*\blight\b/i.test(htmlTag);
  // Pair styles inside CSS rules.
  const cssText = content.match(/<style\b[^>]*>[\s\S]*?<\/style>/gi)?.join("\n") ?? "";
  for (const m of cssText.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selector = (m[1] ?? "").trim();
    if (selector.startsWith("@media") || selector.startsWith("@supports") || selector.startsWith("@keyframes")) continue;
    if (defaultDark && /:not\(\.dark\)/i.test(selector)) continue;
    if (defaultLight && /:not\(\.light\)/i.test(selector)) continue;
    const decl = parseDeclarations(m[2] ?? "");
    if (!decl.color || !decl.background) continue;
    if (decl.color.includes("inherit") || decl.background.includes("inherit")) continue;
    const finding = checkContrastPair({
      colorRaw: decl.color,
      bgRaw: decl.background,
      fontSizePx: decl.fontSizePx,
      fontWeight: decl.fontWeight,
      file: file.filename,
      content,
      index: content.indexOf(m[0]),
      context: "css",
    });
    if (finding) findings.push(finding);
  }
  // Inline style attributes with both color and background.
  for (const m of content.matchAll(/style\s*=\s*["']([^"']+)["']/gi)) {
    const decl = parseDeclarations(m[1] ?? "");
    if (!decl.color || !decl.background) continue;
    const finding = checkContrastPair({
      colorRaw: decl.color,
      bgRaw: decl.background,
      fontSizePx: decl.fontSizePx,
      fontWeight: decl.fontWeight,
      file: file.filename,
      content,
      index: m.index ?? 0,
      context: "inline",
    });
    if (finding) findings.push(finding);
  }

  const focusRemovals = [...content.matchAll(/outline\s*:\s*(?:none|0)(?:\s*!important)?/gi)];
  if (focusRemovals.length > 0) {
    const hasReplacement =
      /:focus(?:-visible)?[^{}]*\{[^{}]*(?:box-shadow\s*:(?!\s*(?:none|0)\b)\s*[^;]+|outline\s*:(?!\s*(?:none|0)\b)\s*[^;]+)/i.test(content) ||
      /focus(?:-visible)?:(?:[^\s"']*)(?:ring|outline)/i.test(content);
    if (!hasReplacement) {
      findings.push({
        severity: "floor",
        ruleId: "focus-outline-removed",
        message: "Focus outline is removed without a replacement focus style.",
        file: file.filename,
        line: lineAt(content, focusRemovals[0].index ?? 0),
        suggestion: "Keep a visible :focus-visible style (outline or high-contrast ring).",
        snippet: snippetAt(content, focusRemovals[0].index ?? 0),
      });
    }
  }

  const motionMatch = content.match(/@keyframes|animation\s*:|transition\s*:|animate-|transition-/i);
  if (motionMatch && !/prefers-reduced-motion/i.test(content)) {
    findings.push({
      severity: "floor",
      ruleId: "motion-without-reduced-motion",
      message: "Transitions/animations are used without a prefers-reduced-motion fallback.",
      file: file.filename,
      line: lineAt(content, motionMatch.index ?? 0),
      suggestion: "Add @media (prefers-reduced-motion: reduce) { *, *::before, *::after { animation-duration: 0.01ms !important; transition-duration: 0.01ms !important; } }.",
      snippet: snippetAt(content, motionMatch.index ?? 0),
    });
  }

  // --- Engine taste checks: solid fills, no glass, no pastel, no AI purple ---
  // Gradient fills (CSS gradients or Tailwind gradient utilities).
  const gradientMatch = content.match(/(?:linear|radial|conic)-gradient\s*\(|bg-gradient-to-/i);
  if (gradientMatch) {
    findings.push({
      severity: "floor",
      ruleId: "gradient",
      message: "Gradient fill found. Use solid fills only.",
      file: file.filename,
      line: lineAt(content, gradientMatch.index ?? 0),
      suggestion: "Replace gradients with one solid fill per surface; keep the accent for the primary action only.",
      snippet: snippetAt(content, gradientMatch.index ?? 0),
    });
  }

  // Glass blur.
  const glassMatch = content.match(/backdrop-filter|-webkit-backdrop-filter|backdrop-blur|glassmorphism/i);
  if (glassMatch) {
    findings.push({
      severity: "floor",
      ruleId: "glass-blur",
      message: "Glass blur (backdrop-filter) found. Use solid surfaces.",
      file: file.filename,
      line: lineAt(content, glassMatch.index ?? 0),
      suggestion: "Remove backdrop-filter/blur and use a solid surface colour.",
      snippet: snippetAt(content, glassMatch.index ?? 0),
    });
  }

  // Neumorphism (inset shadow pairing or the word itself).
  const neuWord = content.match(/neumorph/i);
  const insetShadow =
    /box-shadow\s*:[^;]*inset/i.test(content) && /box-shadow\s*:[^;]*rgba/i.test(content);
  if (neuWord || insetShadow) {
    const idx = neuWord?.index ?? content.search(/box-shadow/i);
    findings.push({
      severity: "floor",
      ruleId: "neumorphism",
      message: "Neumorphism or inset-only shadow found. Use flat solid surfaces or hard shadows.",
      file: file.filename,
      line: lineAt(content, Math.max(0, idx)),
      suggestion: "Remove inset/soft paired shadows; use a solid fill and a visible 1px border or hard shadow.",
      snippet: snippetAt(content, Math.max(0, idx)),
    });
  }

  // Emoji icons.
  const emojiRe = /[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/u;
  const emojiMatch = content.match(emojiRe);
  if (emojiMatch) {
    findings.push({
      severity: "reflex",
      ruleId: "emoji-icon",
      message: "Emoji icon found. Use line/SVG icons only.",
      file: file.filename,
      line: lineAt(content, emojiMatch.index ?? 0),
      suggestion: "Replace emoji with a simple line icon (sun/moon, arrow, check) or plain text.",
      snippet: snippetAt(content, emojiMatch.index ?? 0),
    });
  }

  // AI purple and pastel softness (from colours that actually style the
  // screen). Script blocks hold theme config JSON (Tailwind/Material tokens
  // for the runtime) and `html:not(.dark)` rules only apply to the inactive
  // light theme on a dark screen — scanning those flagged every dark Stitch
  // screen for pastel/token values it never renders.
  let styleSource = content
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ")
    .replace(/\/\*[\s\S]*?\*\//g, " ");
  if (defaultDark) styleSource = styleSource.replace(/html:not\(\.dark\)[^{}]*\{[^{}]*\}/gi, " ");
  if (defaultLight) styleSource = styleSource.replace(/html:not\(\.light\)[^{}]*\{[^{}]*\}/gi, " ");
  const purple = new Set<string>();
  const pastel = new Set<string>();
  for (const m of styleSource.matchAll(/#[0-9a-f]{6}\b|#[0-9a-f]{3}\b|rgba?\([^)]*\)/gi)) {
    const raw = m[0];
    if (/rgba?\(/i.test(raw) && /,\s*0?\.\d+\s*\)/.test(raw)) continue;
    const rgb = parseCssColor(raw);
    if (!rgb) continue;
    const hsl = rgbToHsl(rgb);
    if (hsl.h >= 250 && hsl.h <= 305 && hsl.s >= 0.4 && hsl.l >= 0.25 && hsl.l <= 0.78) {
      purple.add(raw.toLowerCase());
    }
  }
  // Pastel washes are surface fills — a pale mint TEXT colour on a dark
  // screen is light ink, not a pastel wash, so only backgrounds count.
  for (const m of styleSource.matchAll(/background(?:-color)?\s*:\s*([^;"'}]+)/gi)) {
    for (const c of (m[1] ?? "").matchAll(/#[0-9a-f]{6}\b|#[0-9a-f]{3}\b|rgba?\([^)]*\)/gi)) {
      const raw = c[0];
      if (/rgba?\(/i.test(raw) && /,\s*0?\.\d+\s*\)/.test(raw)) continue;
      const rgb = parseCssColor(raw);
      if (!rgb) continue;
      const hsl = rgbToHsl(rgb);
      if (hsl.l >= 0.84 && hsl.l <= 0.97 && hsl.s >= 0.15) {
        pastel.add(raw.toLowerCase());
      }
    }
  }
  if (purple.size > 0) {
    findings.push({
      severity: "reflex",
      ruleId: "ai-purple",
      message: `Violet/purple accent colour found (${[...purple].slice(0, 3).join(", ")}).`,
      file: file.filename,
      suggestion: "Replace AI-default purple/violet with the chosen family accent hex.",
    });
  }
  if (pastel.size >= 2) {
    findings.push({
      severity: "reflex",
      ruleId: "pastel-softness",
      message: `Pastel colour set found (${[...pastel].slice(0, 3).join(", ")}).`,
      file: file.filename,
      suggestion: "Use solid high-contrast surfaces from the family tokens; no pastel washes.",
    });
  }

  // Faint hairlines on dark surfaces.
  const hasDarkBg = [...content.matchAll(/background(?:-color)?\s*:\s*(#[0-9a-f]{3,6})/gi)].some((m) => {
    const rgb = parseCssColor(m[1]);
    return rgb ? relativeLuminance(rgb) < 0.05 : false;
  });
  let faintAt: number | null = null;
  for (const m of content.matchAll(/border(?:-[a-z]+)?\s*:\s*([^;"'}]+)/gi)) {
    const val = m[1] ?? "";
    const rgba = val.match(/rgba\([^)]*,\s*([\d.]+)\s*\)/i);
    // Alpha under 10% is effectively invisible; 12-14% hairlines are faint
    // but visible, so they must not be reported as invisible.
    if (rgba && Number(rgba[1]) < 0.1) {
      faintAt = m.index ?? 0;
      break;
    }
    const hex = val.match(/#[0-9a-f]{6}\b/i);
    if (hex && hasDarkBg) {
      const rgb = parseCssColor(hex[0]);
      if (rgb && relativeLuminance(rgb) < 0.06) {
        faintAt = m.index ?? 0;
        break;
      }
    }
  }
  if (faintAt !== null) {
    findings.push({
      severity: "reflex",
      ruleId: "faint-hairline",
      message: "Hairline border is nearly invisible on the dark surface.",
      file: file.filename,
      line: lineAt(content, faintAt),
      suggestion: "Raise the hairline to the secondary text colour, or use alpha 0.30-0.40 on the border colour, so it is visible at 100% zoom.",
      snippet: snippetAt(content, faintAt),
    });
  }

  // Placeholder copy / empty data cells.
  const bodyText = stripTags(content).toLowerCase();
  const placeholderHit =
    bodyText.match(/lorem ipsum|placeholder text|coming soon|\btbd\b|insert text/)?.[0] ??
    content.match(/>\s*--\s*</i)?.[0] ??
    null;
  if (placeholderHit) {
    findings.push({
      severity: "reflex",
      ruleId: "placeholder-copy",
      message: `Placeholder copy found: "${placeholderHit.trim()}".`,
      file: file.filename,
      suggestion: "Fill each metric, row and chart with consistent sample data and one small 'Sample data' note.",
    });
  }

  // Real theme toggle on every HTML screen (dark default, toggle to light).
  if (
    isHtml &&
    !/(theme|dark|light)[-_ ]?(toggle|switch)|toggle[-_ ]?(theme|mode)|aria-label\s*=\s*["'][^"']*(theme|dark|light)[^"']*["']|id\s*=\s*["'][^"']*theme[^"']*["']/i.test(
      content
    )
  ) {
    findings.push({
      severity: "reflex",
      ruleId: "missing-theme-toggle",
      message: "No theme toggle control found on this screen.",
      file: file.filename,
      suggestion: "Add one visible theme toggle (sun/moon line icon) in the top bar; it switches dark to light tokens.",
    });
  }

  return findings;
}

export function lintDesignFiles(files: LintFileInput[]): DesignLintReport {
  const findings: LintFinding[] = [];
  const seen = new Set<string>();
  for (const file of files) {
    if (!file.content?.trim()) continue;
    for (const f of lintOne(file)) {
      const key = `${f.ruleId}|${f.file}|${f.line ?? 0}|${f.message}`;
      if (seen.has(key)) continue;
      seen.add(key);
      findings.push(f);
    }
  }
  const counts: LintCounts = { floor: 0, reflex: 0, finish: 0 };
  for (const f of findings) counts[f.severity]++;
  const order: Record<LintSeverity, number> = { floor: 0, reflex: 1, finish: 2 };
  findings.sort((a, b) => order[a.severity] - order[b.severity]);
  let score = 100;
  for (const f of findings) score -= SEVERITY_COST[f.severity];
  score = Math.max(0, Math.min(100, score));
  return {
    ok: counts.floor === 0,
    files: files.filter((f) => f.content?.trim()).length,
    findings,
    counts,
    score,
  };
}
