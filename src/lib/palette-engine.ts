/**
 * App-facing wrapper around the palette engine in `scripts/color/`.
 *
 * The engine lives there because it runs without a build step (Node ESM) and
 * is tested by `npm run test:color`. This module is the only place the app
 * touches it, so the surface stays small:
 *
 *   pickPaletteEngine(input) -> legacy Palette (unchanged shape) + 16 tokens
 *
 * Deterministic: the seed is the project id, so a project always gets the same
 * palette. That matters because the palette is baked into the Stitch prompt
 * and into stored `StitchPrompt.colorScheme` strings.
 *
 * Anchors are a statically imported snapshot (`color-anchors.json`, generated
 * from the ui-ux-pro-max catalogue). No filesystem, no Python at runtime; if
 * the snapshot is missing the engine falls back to free-form generation, and
 * if that throws we keep the old library so Design never breaks.
 */

import anchors from "./color-anchors.json";
import { bestPalettes } from "../../scripts/color/index.mjs";
import { toLegacyPalette } from "../../scripts/color/tokens.mjs";
import { describePalette as describeLegacy, pickPalette as pickLegacy } from "./palettes";
import type { Palette, PaletteInput } from "./palettes";

type AnchorSnapshot = { rows?: Array<Record<string, unknown>> };
const ANCHOR_ROWS = ((anchors as AnchorSnapshot).rows ?? []) as Array<Record<string, unknown>>;

export type EngineResult = {
  /** Six-field shape the app stores and renders. */
  palette: Palette;
  /** Full 16-token set (bg, surface2, onPrimary, muted, border, …). */
  tokens: Record<string, string>;
  /** 0–100 from the calibrated rubric. */
  score: number;
  /** Catalogue palette this was derived from, when one matched. */
  anchor: string | null;
  issues: string[];
  /** True when the engine could not run and the old library answered. */
  fallback: boolean;
  candidates: Array<{ palette: Palette; tokens: Record<string, string>; score: number }>;
};

/**
 * Pick the palette for a project.
 *
 * @param input same shape the old pickPalette took
 */
export function pickPaletteEngine(input: PaletteInput): EngineResult {
  const text = `${input.title} ${input.pitch} ${input.features.join(" ")}`.trim();

  try {
    // Generate-more = explore: free-form color machine across the full
    // hue wheel + all harmony schemes, not catalogue anchor variants
    // (those repeat near-identical shades of the same anchor).
    const explore = Boolean(input.seedSuffix);
    const shortlist = bestPalettes(
      explore
        ? {
            seed: input.projectId + input.seedSuffix,
            mode: input.mode,
            category: "",
            anchorRows: [],
          }
        : {
            seed: input.projectId,
            mode: input.mode,
            category: text,
            title: input.title,
            pitch: input.pitch,
            features: input.features,
            anchorRows: ANCHOR_ROWS,
          },
      { n: 240, top: 24 }
    );

    // Spread: same-category projects scored the same top anchor and got
    // the same colour every time. Pick deterministically (project id
    // hash) among near-best palettes with distinct primaries — stable
    // per project, varied across projects, quality stays near the top.
    const hueOf = (hex: string): number => {
      const m = hex.replace("#", "");
      if (m.length < 6) return -1;
      const r = parseInt(m.slice(0, 2), 16) / 255;
      const g = parseInt(m.slice(2, 4), 16) / 255;
      const b = parseInt(m.slice(4, 6), 16) / 255;
      const max = Math.max(r, g, b);
      const min = Math.min(r, g, b);
      if (max === min) return -1;
      const d = max - min;
      let h = 0;
      if (max === r) h = ((g - b) / d) % 6;
      else if (max === g) h = (b - r) / d + 2;
      else h = (r - g) / d + 4;
      return (h * 60 + 360) % 360;
    };
    const seenHueBuckets = new Set<number>();
    const distinct = shortlist.filter((p) => {
      const primary = String(
        (p.tokens as Record<string, string> | undefined)?.primary ?? ""
      ).toLowerCase();
      const hue = hueOf(primary);
      if (hue < 0) return false;
      const bucket = Math.floor(hue / 30);
      if (seenHueBuckets.has(bucket)) return false;
      seenHueBuckets.add(bucket);
      return true;
    });
    const topScore = distinct[0]?.score ?? 0;
    const near = distinct.filter((p) => (p.score as number) >= topScore - 6);
    let hash = 5381;
    for (let i = 0; i < input.projectId.length; i++) {
      hash = ((hash << 5) + hash + input.projectId.charCodeAt(i)) >>> 0;
    }
    let manual = input.manualPrimary
      ? shortlist.find(
          (p) =>
            String((p.tokens as Record<string, string> | undefined)?.primary ?? "").toLowerCase() ===
            input.manualPrimary!.toLowerCase()
        )
      : undefined;
    // Generated-more candidates come from seed variants / forced modes;
    // search those engine runs so an applied pick always resolves.
    if (input.manualPrimary && !manual) {
      outer: for (const mode of [undefined, "dark", "light"] as const) {
        for (let i = 1; i <= 20; i++) {
          const extra = bestPalettes(
            {
              seed: `${input.projectId}:${i}`,
              mode,
              category: "",
              anchorRows: [],
            },
            { n: 240, top: 24 }
          );
          manual = extra.find(
            (p) =>
              String((p.tokens as Record<string, string> | undefined)?.primary ?? "").toLowerCase() ===
              input.manualPrimary!.toLowerCase()
          );
          if (manual) break outer;
        }
      }
    }
    const best = manual ?? (near.length > 0 ? near[hash % near.length] : shortlist[0]);
    // Dark palettes outscore light, so an unfiltered top-6 is all dark.
    // Balance modes when none forced; strict filter when forced.
    const candidatePool = input.mode
      ? distinct.filter((p) => p.mode === input.mode)
      : [
          ...distinct.filter((p) => p.mode === "dark").slice(0, 3),
          ...distinct.filter((p) => p.mode === "light").slice(0, 3),
        ];
    const candidates = (candidatePool.length ? candidatePool : near).slice(0, 6).map((p) => ({
      palette: { ...(toLegacyPalette(p) as Palette), fits: [] },
      tokens: p.tokens as Record<string, string>,
      score: p.score as number,
    }));
    if (best) {
      const legacy = toLegacyPalette(best) as Palette;
      return {
        palette: { ...legacy, fits: [] },
        tokens: best.tokens as Record<string, string>,
        score: best.score as number,
        anchor: (best.variantOf as string | undefined) ?? null,
        issues: (best.issues as string[] | undefined) ?? [],
        fallback: false,
        candidates,
      };
    }
  } catch (err) {
    // Never let a colour problem break Design.
    console.error("[palette-engine] falling back to the static library:", err);
  }

  const fallback = pickLegacy(input);
  return {
    palette: fallback,
    tokens: {},
    score: 0,
    anchor: null,
    issues: [],
    fallback: true,
    candidates: [],
  };
}

/**
 * Prompt line for the Stitch hand-off.
 *
 * The old line named six roles; the engine produces sixteen, and the extra
 * ones (on-primary, muted, border, surface-2) are exactly what a UI generator
 * otherwise invents. Falls back to the old sentence when there are no tokens.
 */
export function describePaletteEngine(result: EngineResult): string {
  const t = result.tokens;
  if (!t.primary) return describeLegacy(result.palette);

  return (
    `${result.palette.name} (${result.palette.mode}) — ` +
    `background ${t.bg}, surface ${t.surface}, raised ${t.surface2}, ` +
    `border ${t.border}, text ${t.ink}, muted text ${t.inkMuted}, subtle ${t.inkSubtle}, ` +
    `primary ${t.primary} (text on it ${t.onPrimary}), ` +
    `secondary ${t.secondary} (text on it ${t.onSecondary}), accent ${t.accent}, ` +
    `success ${t.success}, warning ${t.warning}, danger ${t.danger}, focus ${t.focusRing}`
  );
}
