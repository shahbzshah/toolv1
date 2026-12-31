/**
 * Design memory — pure helpers (no DB/AI imports).
 *
 * A prompt regeneration must keep the existing design direction: palette
 * colors, style, components and the chosen theme stay exactly as they are.
 * The memory resets only when the user picks new colors, a new theme id or
 * shuffles the theme.
 */

export type RememberedDesign = {
  colorScheme?: string | null;
  style?: string | null;
  components?: string | null;
};

export type DesignMemoryChoice = {
  customPalette?: unknown;
  manualPrimary?: string | null;
  shuffleTheme?: boolean;
  manualThemeId?: string | null;
};

/** Return the existing prompt to remember, or null when the user picked new. */
export function rememberDesignOnRegenerate<
  T extends { colorScheme?: string | null },
>(existing: T | null | undefined, opts: DesignMemoryChoice): T | null {
  if (opts.customPalette || opts.manualPrimary || opts.shuffleTheme || opts.manualThemeId) {
    return null;
  }
  if (!existing?.colorScheme) return null;
  return existing;
}

/** The DESIGN MEMORY block appended to the Stitch prompt. */
export function designMemoryBlock(remembered: RememberedDesign | null): string {
  if (!remembered) return "";
  return `\n\nDESIGN MEMORY (existing app/project — keep exactly): color ${remembered.colorScheme}; style ${remembered.style}; components ${remembered.components}. Do not reset colors/theme/buttons.\n`;
}
