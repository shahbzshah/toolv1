/**
 * Raw Stitch tool-output parsing — pure (no SDK/DB imports) so the tests can
 * pin it without Stitch.
 *
 * Why: @google/stitch-sdk projects a generation response to ONE screen
 * (`outputComponents[...].design.screens[0]`, older builds hardcoded
 * `outputComponents[1]`). Stitch returns several outputComponents with the
 * generated screens at index 0 of each, so every screen after the first was
 * dropped ("expected object at projection path" when that layout differed).
 * We call the tool directly and scan EVERY component for EVERY screen.
 */

export type StitchRawScreen = {
  id?: string;
  name?: string;
  title?: string;
  htmlCode?: { downloadUrl?: string };
  screenshot?: { downloadUrl?: string };
  [key: string]: unknown;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

/** Parse a tool result that may still be a JSON string. */
function parseRaw(raw: unknown): unknown {
  if (typeof raw !== "string") return raw;
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

/** Bare screen id from "projects/<p>/screens/<id>", a URL or a plain id. */
export function stitchRawScreenId(screen: StitchRawScreen | null | undefined): string {
  if (!screen) return "";
  for (const candidate of [screen.id, screen.name]) {
    if (typeof candidate === "string" && candidate.trim()) {
      const raw = candidate.trim();
      const idx = raw.lastIndexOf("/screens/");
      const id = idx >= 0 ? raw.slice(idx + "/screens/".length) : raw;
      if (id) return id;
    }
  }
  return "";
}

/**
 * Collect every screen from a generate_screen_from_text / edit_screens /
 * list_screens style response. Handles outputComponents entries where
 * design.screens holds one screen at index 0, entries where design.screens
 * holds many, and a plain screens array. Duplicate ids are kept once.
 */
export function extractStitchOutputScreens(raw: unknown): StitchRawScreen[] {
  const parsed = parseRaw(raw);
  const out: StitchRawScreen[] = [];
  const seenIds = new Set<string>();
  const seenRefs = new Set<object>();

  const addScreens = (screens: unknown) => {
    if (!Array.isArray(screens)) return;
    for (const item of screens) {
      if (!isRecord(item)) continue;
      if (seenRefs.has(item)) continue;
      const id = stitchRawScreenId(item as StitchRawScreen);
      if (id && seenIds.has(id)) continue;
      seenRefs.add(item);
      if (id) seenIds.add(id);
      out.push(item as StitchRawScreen);
    }
  };

  const visit = (node: unknown, depth: number) => {
    if (depth > 5) return;
    if (Array.isArray(node)) {
      // A bare array of screens (e.g. tool returned screens directly).
      if (node.some((n) => isRecord(n) && (n.htmlCode || n.id || n.name))) {
        addScreens(node);
      }
      for (const item of node) visit(item, depth + 1);
      return;
    }
    if (!isRecord(node)) return;
    if (isRecord(node.design)) {
      addScreens(node.design.screens);
      visit(node.design, depth + 1);
    }
    if (Array.isArray(node.screens)) addScreens(node.screens);
    if (Array.isArray(node.outputComponents)) {
      for (const comp of node.outputComponents) visit(comp, depth + 1);
    }
    // Some responses wrap the payload (structuredContent / result / data).
    for (const key of ["structuredContent", "result", "data", "response"]) {
      if (isRecord(node[key])) visit(node[key], depth + 1);
    }
  };

  visit(parsed, 0);
  return out;
}

/** Short shape summary used in the exact error text when no screen is found. */
export function describeStitchOutputShape(raw: unknown): string {
  const parsed = parseRaw(raw);
  if (!isRecord(parsed)) {
    return `response type ${Array.isArray(parsed) ? "array" : typeof parsed}`;
  }
  const keys = Object.keys(parsed).slice(0, 12);
  const comps = Array.isArray(parsed.outputComponents) ? parsed.outputComponents.length : 0;
  const compShapes = Array.isArray(parsed.outputComponents)
    ? parsed.outputComponents
        .slice(0, 6)
        .map((c) => {
          if (!isRecord(c)) return typeof c;
          const design = isRecord(c.design) ? c.design : null;
          const count = design && Array.isArray(design.screens) ? design.screens.length : 0;
          return `${Object.keys(c).slice(0, 4).join("+") || "empty"}${design ? `:screens=${count}` : ""}`;
        })
        .join(", ")
    : "none";
  return `keys=${keys.join(",") || "none"}; outputComponents=${comps}${compShapes !== "none" ? ` [${compShapes}]` : ""}`;
}
