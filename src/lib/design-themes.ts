/**
 * Pilot design directions derived from the owner's sample references.
 *
 * These are intentionally material specs (tokens + layout/component/chart
 * guidance), not a single "style". Every theme has equal standing in the
 * random deal; there is no default theme.
 */

export type DesignThemeMode = "dark" | "light";

export type DesignThemeTokens = {
  bg: string;
  surface: string;
  raised: string;
  border: string;
  ink: string;
  inkMuted: string;
  inkSubtle: string;
  primary: string;
  onPrimary: string;
  secondary: string;
  onSecondary: string;
  accent: string;
  success: string;
  warning: string;
  danger: string;
  focusRing: string;
};

export type DesignTheme = {
  id: string;
  name: string;
  mode: DesignThemeMode;
  tagline: string;
  tokens: DesignThemeTokens;
  material: string[];
  layout: string[];
  components: string[];
  charts: string;
  avoid: string[];
};

export const PILOT_THEMES: DesignTheme[] = [
  {
    id: "oscillate-lime",
    name: "Oscillate Lime",
    mode: "dark",
    tagline: "Charcoal fintech with electric lime, olive depth, and crisp off-white type.",
    tokens: {
      bg: "#0F0F0F",
      surface: "#1A1B18",
      raised: "#252722",
      border: "#343630",
      ink: "#F8F8F8",
      inkMuted: "#B8BDB0",
      inkSubtle: "#8C9184",
      primary: "#C4F82A",
      onPrimary: "#151A05",
      secondary: "#5DD62C",
      onSecondary: "#071004",
      accent: "#39A8FF",
      success: "#5DD62C",
      warning: "#FFB84D",
      danger: "#FF6B6B",
      focusRing: "#C4F82A",
    },
    material: [
      "Near-black charcoal canvas layered with slightly lighter graphite cards.",
      "Large 24-28px rounded cards, pill buttons/chips, circular icon buttons, and soft inner highlights.",
      "Lime is the primary action and active-state color; olive/dark green adds depth; electric blue is reserved for data accents.",
      "Numeric balances and primary stats use bold, tightly tracked type; labels stay small and muted.",
    ],
    layout: [
      "Mobile: bottom navigation with a raised lime center action button and clear active state.",
      "Mobile: stacked balance/card widgets above lists and chart modules; generous spacing inside cards and tight rhythm between modules.",
      "Web: left rail or top bar with a bright lime primary CTA; card grid with wide chart card and stat tiles.",
    ],
    components: [
      "balance hero card",
      "pill segmented control",
      "circular icon action button",
      "rounded list row",
      "bottom navigation with center CTA",
      "stat tile",
      "soft glow highlight behind the primary action",
    ],
    charts:
      "Smooth line/area chart in lime with a bright active marker and subtle glow; rounded bar charts in lime with blue secondary bars; muted gridlines with clear focus labels.",
    avoid: [
      "Do not turn the canvas pure black with neon everywhere; keep surfaces layered and restrained.",
      "Do not make every label uppercase or add an eyebrow above every heading.",
      "Do not use generic purple gradients or glassmorphism panels.",
    ],
  },
  {
    id: "obsidian-coral",
    name: "Obsidian Coral",
    mode: "dark",
    tagline: "Glossy charcoal banking with warm coral, blush highlights, and soft chart glows.",
    tokens: {
      bg: "#121317",
      surface: "#1C1E24",
      raised: "#272A32",
      border: "#3A3D47",
      ink: "#F8FAFC",
      inkMuted: "#B6BBC7",
      inkSubtle: "#858B99",
      primary: "#FF7A6B",
      onPrimary: "#2A0905",
      secondary: "#F6D7D2",
      onSecondary: "#32211D",
      accent: "#39A8FF",
      success: "#5FEDB0",
      warning: "#FFB84D",
      danger: "#FF6B6B",
      focusRing: "#FF9A8F",
    },
    material: [
      "Charcoal glass-like cards with soft edge highlights and restrained shadows.",
      "Coral gradient hero cards for primary balances/actions; blush is a soft secondary surface; cool blue only for secondary data or charts.",
      "Large rounded cards, compact pill chips, circular icon buttons, and a raised coral center action.",
      "Strong white headline numerals, cool grey supporting copy, and subtle divider lines.",
    ],
    layout: [
      "Mobile: stacked slide-like hero card, upcoming/quick-action tiles, then transaction or activity list.",
      "Mobile: bottom navigation with a coral center button; segmented time filters (Daily/Weekly/Monthly) as pills.",
      "Web: dark dashboard shell with coral primary cards and a wide analytics chart panel.",
    ],
    components: [
      "coral gradient balance card",
      "circular icon quick action",
      "pill time filter",
      "transaction row with avatar/icon",
      "soft chart tooltip badge",
      "bottom navigation with center CTA",
    ],
    charts:
      "Smooth coral area chart with soft gradient fill and an emphasized tooltip/active point; clean axis labels; muted grid; secondary blue series only where needed.",
    avoid: [
      "Do not flood every card with coral; reserve the accent for the main action, balance, or active state.",
      "Do not add multiple competing gradients in one screen.",
      "Do not use generic neon cyberpunk styling.",
    ],
  },
  {
    id: "aubergine-amber",
    name: "Aubergine Amber",
    mode: "dark",
    tagline: "Deep plum learning-app frame with cream cards, warm orange progress, and playful icon tiles.",
    tokens: {
      bg: "#2E2338",
      surface: "#3A2B43",
      raised: "#493654",
      border: "#5C4667",
      ink: "#F5F1F0",
      inkMuted: "#D6C9DA",
      inkSubtle: "#B09DB8",
      primary: "#FF8A3D",
      onPrimary: "#2B1200",
      secondary: "#F5F1F0",
      onSecondary: "#2E2338",
      accent: "#7DD3FC",
      success: "#5FEDB0",
      warning: "#FFD166",
      danger: "#FF6B6B",
      focusRing: "#FFB27F",
    },
    material: [
      "Deep plum canvas with soft lavender tonal backgrounds; cream cards sit on top as the main reading surface.",
      "Progress bars use warm orange fills on muted plum tracks; small pastel square icon tiles add warmth and playfulness.",
      "Generous rounded cards and pill controls; strong white/plum headings with friendly compact labels.",
      "A subtle illustrated/icon accent is welcome; keep illustrations small and purposeful, never decorative clutter.",
    ],
    layout: [
      "Mobile: progress/status hero at top, stacked lesson or step cards with status icons, highlighted active row.",
      "Mobile: listening/player style screen with a prominent cream content card, waveform/progress, and one primary orange control.",
      "Mobile: profile/insight screen with ring or bar chart and small stat cards; bottom navigation or back/close header as appropriate.",
    ],
    components: [
      "progress hero card",
      "lesson/task row with status icon and active highlight",
      "pastel icon tile",
      "waveform or listening card",
      "pill toggle",
      "small metric card",
    ],
    charts:
      "Donut/ring or rounded bar charts in orange, coral, and accent colors on cream or plum surfaces; compact legends with clear labels.",
    avoid: [
      "Do not make the cream cards feel like a plain white admin dashboard; keep the plum frame present.",
      "Do not use harsh pure black shadows; use soft plum-tinted depth.",
      "Do not overfill with playful icons; one clear icon per action.",
    ],
  },
  {
    id: "cobalt-lime",
    name: "Cobalt Lime",
    mode: "dark",
    tagline: "Deep navy finance dashboard with lime actions, electric blue data, and glassy cards.",
    tokens: {
      bg: "#0B1220",
      surface: "#141E31",
      raised: "#1D2A42",
      border: "#2B3B58",
      ink: "#F8FAFC",
      inkMuted: "#B4C0D4",
      inkSubtle: "#8292AC",
      primary: "#C4F82A",
      onPrimary: "#151A05",
      secondary: "#39A8FF",
      onSecondary: "#041524",
      accent: "#7DD3FC",
      success: "#5FEDB0",
      warning: "#FFB84D",
      danger: "#FF6B6B",
      focusRing: "#C4F82A",
    },
    material: [
      "Deep navy canvas with layered slate-blue cards and thin cool borders.",
      "Lime is the main CTA and active pill; electric blue is the data/chart accent; white/ice text keeps contrast crisp.",
      "Rounded 20-26px cards, pill filters, circular icon tiles, and a soft lime glow around primary highlights.",
      "Compact card grids with clear numerical hierarchy and small muted labels.",
    ],
    layout: [
      "Mobile: wallet/overview stats at top, quick actions row, cards carousel, then payments/activity list.",
      "Mobile: bottom navigation with a lime active pill/center action; clean chart segment above transaction list.",
      "Web: dark analytics shell with navy cards, lime primary actions, electric blue chart series, and dense but readable data tables.",
    ],
    components: [
      "wallet/stat hero",
      "quick action tile row",
      "pill segment filter",
      "glassy card carousel",
      "activity row with brand icon",
      "bottom navigation with lime active state",
    ],
    charts:
      "Bright rounded bar charts using lime and electric blue series; smooth navy area charts with blue glow; clear value labels and muted axes.",
    avoid: [
      "Do not make charts a rainbow; use lime and blue as the two main series.",
      "Do not stack too many card shadows; use thin borders and subtle glow instead.",
      "Do not use default white cards on the navy canvas.",
    ],
  },
  {
    id: "cool-mist-light",
    name: "Cool Mist Light",
    mode: "light",
    tagline: "Pale cool-grey surfaces, soft shadows, calm geometric typography, and airy cards.",
    tokens: {
      bg: "#EFF2F9",
      surface: "#E4EBF1",
      raised: "#FFFFFF",
      border: "#CBD5DF",
      ink: "#263440",
      inkMuted: "#536574",
      inkSubtle: "#748593",
      primary: "#4F6B85",
      onPrimary: "#FFFFFF",
      secondary: "#D7E2EB",
      onSecondary: "#263440",
      accent: "#5C7FA3",
      success: "#2F7D5A",
      warning: "#9A5B00",
      danger: "#B42318",
      focusRing: "#4F6B85",
    },
    material: [
      "Pale cool-grey background with slightly darker cool panels and white raised cards.",
      "Soft, diffused shadows and gentle inner highlights create a tactile, neumorphic feel without heavy borders.",
      "Muted steel blue is the primary action; use restrained accents and plenty of calm whitespace.",
      "Clean geometric sans headings and body copy with medium/semibold emphasis; no novelty display fonts.",
    ],
    layout: [
      "Mobile: airy card stack with generous corner radii and clear whitespace; one primary action per view.",
      "Mobile: bottom sheet or light modal for actions; simple pill buttons and minimal iconography.",
      "Web: spacious light dashboard with white floating cards on the mist background and soft depth separation.",
    ],
    components: [
      "soft-shadow floating card",
      "quiet pill button",
      "cool-grey input field with clear focus ring",
      "minimal icon button",
      "calm stat tile",
      "white bottom sheet",
    ],
    charts:
      "Simple steel-blue line or bar charts on white cards; soft fill under the line, muted gridlines, high-contrast labels, no neon.",
    avoid: [
      "Do not add neon or high-saturation gradients; this direction is calm and cool.",
      "Do not use heavy dark shadows; keep depth soft and diffused.",
      "Do not crowd screens; preserve whitespace and one clear action.",
    ],
  },
];

export const DESIGN_THEME_MAP: Record<string, DesignTheme> = Object.fromEntries(
  PILOT_THEMES.map((t) => [t.id, t])
);

export function getDesignTheme(id: string | null | undefined): DesignTheme | null {
  if (!id) return null;
  return DESIGN_THEME_MAP[id] ?? null;
}

export function themeCandidatesList(themes: DesignTheme[]): DesignThemeCandidate[] {
  return themes.map((t) => ({
    id: t.id,
    name: t.name,
    mode: t.mode,
    tagline: t.tagline,
    tokens: {
      bg: t.tokens.bg,
      surface: t.tokens.surface,
      primary: t.tokens.primary,
      secondary: t.tokens.secondary,
      accent: t.tokens.accent,
      ink: t.tokens.ink,
    },
  }));
}

/** Exact token line used in prompts and stored colorScheme; mirrors palette engine format. */
export function describeDesignTheme(theme: DesignTheme): string {
  const t = theme.tokens;
  return (
    `${theme.name} (${theme.mode}) — ` +
    `background ${t.bg}, surface ${t.surface}, raised ${t.raised}, ` +
    `border ${t.border}, text ${t.ink}, muted text ${t.inkMuted}, subtle ${t.inkSubtle}, ` +
    `primary ${t.primary} (text on it ${t.onPrimary}), ` +
    `secondary ${t.secondary} (text on it ${t.onSecondary}), accent ${t.accent}, ` +
    `success ${t.success}, warning ${t.warning}, danger ${t.danger}, focus ${t.focusRing}`
  );
}

/** Design-material + Hallmark-inspired quality guardrails for a chosen theme. */
export function themePromptBlock(theme: DesignTheme): string {
  return `DESIGN THEME — use EXACTLY this material direction, no substitutions:
${describeDesignTheme(theme)}
Theme intent: ${theme.tagline}
Material & surfaces:
${theme.material.map((l) => `- ${l}`).join("\n")}
Layout:
${theme.layout.map((l) => `- ${l}`).join("\n")}
Signature components:
${theme.components.map((l) => `- ${l}`).join("\n")}
Data & charts: ${theme.charts}
Do not do these:
${theme.avoid.map((l) => `- ${l}`).join("\n")}

QUALITY FLOOR — every screen must satisfy:
- Text/background contrast meets WCAG AA; never use low-contrast grey text on tinted cards.
- Every interactive control has a visible keyboard focus state (focus ring in ${theme.tokens.focusRing}) and a clear label.
- Layout works at phone and desktop widths; touch targets are at least 44px on mobile; no overlapping or clipped content.
- Motion is subtle and respects reduced motion; do not rely on animation to communicate state.
- Do not invent claims, ratings, numbers, or testimonials not present in this brief; use realistic sample data only where the screen obviously needs it.
- Avoid generic AI-design tells: no eyebrow label above every heading, no tracked-caps labels everywhere, no one random colored word in a headline, no grid of empty decorative cards, no filler "modern SaaS" copy.
- State real actions clearly (empty/loading/error states where relevant) rather than decorative controls that do nothing.`;
}

export type DesignThemeCandidate = {
  id: string;
  name: string;
  mode?: DesignThemeMode;
  tagline?: string;
  tokens?: { bg: string; surface: string; primary: string; secondary: string; accent: string; ink: string };
};

export type DesignThemeSnapshot = {
  theme: DesignTheme;
  candidates: DesignThemeCandidate[];
};

export function parseDesignThemeSnapshot(raw: string | null | undefined): DesignThemeSnapshot | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<DesignThemeSnapshot> & Partial<DesignTheme>;
    if (parsed && typeof parsed === "object") {
      if (parsed.theme && typeof parsed.theme.id === "string" && parsed.theme.tokens) {
        return { theme: parsed.theme as DesignTheme, candidates: Array.isArray(parsed.candidates) ? parsed.candidates : [] };
      }
      if (typeof parsed.id === "string" && parsed.tokens) {
        return { theme: parsed as DesignTheme, candidates: [] };
      }
    }
  } catch {
    /* ignore */
  }
  return null;
}

export type DesignMemory = {
  recentThemeIds: string[];
  likedThemeIds: string[];
  dislikedThemeIds: string[];
};

export function themeMemoryWeight(themeId: string, memory: DesignMemory): number {
  if (memory.likedThemeIds.includes(themeId)) return 2;
  if (memory.dislikedThemeIds.includes(themeId)) return 0.25;
  return 1;
}

/**
 * Deal a random shortlist of themes. No default/preferred theme. Recent themes
 * are excluded when enough other themes exist; likes/dislikes weight the draw
 * with a capped multiplier so variety is preserved.
 */
export function dealThemeCandidates(input: {
  memory?: DesignMemory;
  themes?: DesignTheme[];
  count?: number;
  rng?: () => number;
} = {}): DesignTheme[] {
  const themes = input.themes ?? PILOT_THEMES;
  const count = Math.max(1, Math.min(input.count ?? 3, themes.length));
  const rng = input.rng ?? (() => Math.random());
  const memory: DesignMemory = input.memory ?? { recentThemeIds: [], likedThemeIds: [], dislikedThemeIds: [] };
  const recent = new Set(memory.recentThemeIds);
  const nonRecent = themes.filter((t) => !recent.has(t.id));
  // Exclude recent themes when the pool still has enough non-recent options;
  // otherwise fall back to the whole pool (never return fewer than `count`).
  const pool = nonRecent.length >= count ? nonRecent : [...themes];
  const weighted: Array<{ theme: DesignTheme; weight: number }> = pool.map((theme) => ({
    theme,
    weight: themeMemoryWeight(theme.id, memory),
  }));
  const picked: DesignTheme[] = [];
  while (picked.length < count && weighted.length > 0) {
    const remaining = weighted.filter((w) => !picked.some((p) => p.id === w.theme.id));
    if (remaining.length === 0) break;
    const total = remaining.reduce((sum, w) => sum + w.weight, 0);
    let r = rng() * total;
    let chosen = remaining[remaining.length - 1];
    for (const item of remaining) {
      r -= item.weight;
      if (r <= 0) {
        chosen = item;
        break;
      }
    }
    picked.push(chosen.theme);
  }
  return picked;
}

/** Validate the AI-picked theme id against the random deal. */
export function pickValidThemeCandidate(
  candidates: DesignTheme[],
  pickedId: unknown
): DesignTheme | null {
  if (typeof pickedId !== "string") return null;
  const found = candidates.find((t) => t.id === pickedId.trim());
  return found ?? null;
}
