/**
 * Pure planning for the Stitch project canvas (screenInstances).
 *
 * `edit_screens` mints edited REVISION screens but leaves the canvas pointing
 * at the originals. Re-sending fixes then edits the canvas screens again, and
 * old leftovers pile up beside the originals — a project ends up with e.g. 12
 * canvas instances for 7 design screens (Export & ZIP x3, Resize & Upscale x3,
 * Batch Workspace x2, ...). These pure helpers decide, without touching
 * Stitch or the DB:
 *
 *  1. pickCanonicalScreenIds — which screens to edit/select: ONE per distinct
 *     screen title, in canvas order (falling back to the listed screens when
 *     the canvas can't be read), so an edit creates one revision per design
 *     screen instead of one per leftover copy.
 *  2. planCanvasRetarget — retarget the canvas instances at the revisions and
 *     COLLAPSE duplicate instances (same screen title → same revision → one
 *     instance), leaving non-screen entries (design systems/assets) alone.
 *  3. isCanvasRetargetApplied — verify a re-read of the canvas: the PATCH
 *     must have reduced it to the planned instances, exactly the planned
 *     number pointing at revision screens.
 */

import { screenRefId, screenTitleKey } from "./stitch-merge.ts";

export type CanvasInstance = Record<string, unknown> & {
  sourceScreen?: unknown;
  label?: unknown;
};

export type StitchScreenSummary = {
  id?: string;
  name?: string;
  title?: string;
};

export type CanvasRetargetPlan = {
  /** Instances to PATCH (duplicate entries collapsed). */
  instances: CanvasInstance[];
  /** Instances in the PATCH that point at a revision screen. */
  retargeted: number;
  /** Duplicate canvas instances collapsed away. */
  collapsed: number;
  /** Bare revision screen ids the plan targets (for post-PATCH verification). */
  revisionIds: string[];
};

function instLabel(inst: CanvasInstance): string {
  return typeof inst.label === "string" ? inst.label : "";
}

/** Key for one canvas instance's screen: its title, else its label, else id. */
function canvasGroupKey(
  sid: string,
  label: string,
  titlesById: Map<string, string>
): string {
  const title = screenTitleKey(titlesById.get(sid));
  if (title) return title;
  const labelKey = screenTitleKey(label);
  if (labelKey) return labelKey;
  return `id:${sid}`;
}

/**
 * Pick the screens to send to edit_screens: one per distinct title, in canvas
 * order, so duplicated occurrences of the same design screen (leftovers from
 * earlier edits) are neither re-edited nor turned into more revisions.
 * Returns the canonical screen ids plus the id → title map the canvas
 * retarget needs for every known screen (duplicates included).
 */
export function pickCanonicalScreenIds(args: {
  instances: CanvasInstance[];
  screens: StitchScreenSummary[];
}): { selectedIds: string[]; titlesById: Map<string, string> } {
  const titlesById = new Map<string, string>();
  for (const s of args.screens) {
    const id = screenRefId(s.id || s.name);
    if (id) titlesById.set(id, typeof s.title === "string" ? s.title : "");
  }
  // Canvas instance labels fill titles missing from list_screens.
  for (const inst of args.instances) {
    const sid = screenRefId(inst.sourceScreen);
    if (!sid) continue;
    const label = instLabel(inst);
    if (label && !screenTitleKey(titlesById.get(sid))) titlesById.set(sid, label);
  }

  const selectedIds: string[] = [];
  const seen = new Set<string>();
  // Canvas order first: only screens actually shown, one per distinct title.
  for (const inst of args.instances) {
    const sid = screenRefId(inst.sourceScreen);
    if (!sid) continue;
    const key = canvasGroupKey(sid, instLabel(inst), titlesById);
    if (seen.has(key)) continue;
    seen.add(key);
    selectedIds.push(sid);
  }
  // Canvas unreadable/empty: fall back to the listed screens, same dedupe.
  if (selectedIds.length === 0) {
    for (const s of args.screens) {
      const id = screenRefId(s.id || s.name);
      if (!id) continue;
      const key = canvasGroupKey(id, "", titlesById);
      if (seen.has(key)) continue;
      seen.add(key);
      selectedIds.push(id);
    }
  }
  return { selectedIds, titlesById };
}

type CanvasGroup = {
  key: string;
  /** Instance indices in canvas order; [0] is the primary that survives. */
  indices: number[];
  edited: boolean;
  target: string | null;
};

/**
 * Plan the in-place canvas update for edited screens.
 *
 * Instances are grouped by screen identity (title, else label, else id) so
 * every duplicate copy of an edited screen collapses onto ONE surviving
 * instance — the first in canvas order — retargeted at the revision that
 * matches the group's title. Duplicate-title revisions (Stitch returns one
 * per selected screen) collapse the same way: the first revision per title
 * wins. Groups with no title match fall back to canvas order when the
 * leftover revision count lines up exactly. Non-screen entries and groups
 * that were not part of the edit are left untouched.
 */
export function planCanvasRetarget(args: {
  projectId: string;
  instances: CanvasInstance[];
  selectedIds: string[];
  titlesById: Map<string, string>;
  revisions: StitchScreenSummary[];
}): CanvasRetargetPlan {
  const { projectId, instances } = args;
  const selected = new Set(args.selectedIds.map(screenRefId).filter(Boolean));
  const revs = args.revisions
    .map((r) => ({ id: screenRefId(r.id || r.name), key: screenTitleKey(r.title) }))
    .filter((r) => !!r.id);
  const nothing: CanvasRetargetPlan = {
    instances,
    retargeted: 0,
    collapsed: 0,
    revisionIds: [],
  };
  if (selected.size === 0 || revs.length === 0 || instances.length === 0) return nothing;

  const revByKey = new Map<string, string>();
  for (const r of revs) {
    if (r.key && !revByKey.has(r.key)) revByKey.set(r.key, r.id);
  }

  // Group canvas instances by screen identity (canvas order preserved).
  const groups = new Map<string, CanvasGroup>();
  const groupOfIndex = new Array<CanvasGroup | null>(instances.length).fill(null);
  instances.forEach((inst, i) => {
    const sid = screenRefId(inst.sourceScreen);
    if (!sid) return; // design-system / asset entries stay untouched
    const key = canvasGroupKey(sid, instLabel(inst), args.titlesById);
    let g = groups.get(key);
    if (!g) {
      g = { key, indices: [], edited: false, target: null };
      groups.set(key, g);
    }
    g.indices.push(i);
    if (selected.has(sid)) g.edited = true;
    groupOfIndex[i] = g;
  });

  // Match edited groups to revisions by title key first.
  const used = new Set<string>();
  const needOrder: CanvasGroup[] = [];
  for (const g of groups.values()) {
    if (!g.edited) continue;
    const target = revByKey.get(g.key);
    if (target) {
      g.target = target;
      used.add(target);
    } else {
      needOrder.push(g);
    }
  }

  // Renamed screens: canvas-order fallback when the leftover counts line up.
  const leftover = revs.filter((r) => !used.has(r.id));
  if (needOrder.length > 0 && leftover.length === needOrder.length) {
    needOrder.forEach((g, k) => {
      g.target = leftover[k].id;
      used.add(leftover[k].id);
    });
  }

  const refFor = (id: string) => `projects/${projectId}/screens/${id}`;
  const next: CanvasInstance[] = [];
  let retargeted = 0;
  let collapsed = 0;
  instances.forEach((inst, i) => {
    const g = groupOfIndex[i];
    if (!g || !g.edited || !g.target) {
      next.push(inst);
      return;
    }
    if (g.indices[0] !== i) {
      // Duplicate copy of an edited screen: collapsed away.
      collapsed += 1;
      return;
    }
    next.push({ ...inst, sourceScreen: refFor(g.target) });
    retargeted += 1;
  });

  if (retargeted === 0) return nothing;
  return {
    instances: next,
    retargeted,
    collapsed,
    revisionIds: revs.filter((r) => used.has(r.id)).map((r) => r.id),
  };
}

/**
 * Post-PATCH verification on a fresh canvas read: the canvas must now hold
 * exactly the planned instances (duplicates really collapsed) and exactly the
 * planned number of them must point at revision screens.
 */
export function isCanvasRetargetApplied(args: {
  projectId: string;
  after: CanvasInstance[];
  expectedInstances: number;
  targetRevisionIds: string[];
  retargeted: number;
}): boolean {
  if (args.after.length !== args.expectedInstances) return false;
  if (args.retargeted <= 0) return false;
  const refs = new Set(
    args.targetRevisionIds.map((id) => `projects/${args.projectId}/screens/${id}`)
  );
  let hit = 0;
  for (const inst of args.after) {
    if (typeof inst.sourceScreen === "string" && refs.has(inst.sourceScreen)) hit += 1;
  }
  return hit === args.retargeted;
}

/** Distinct screen ids referenced by canvas instances, in canvas order. */
export function canvasScreenIds(instances: CanvasInstance[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const inst of instances) {
    const raw = typeof inst.sourceScreen === "string" ? inst.sourceScreen : "";
    // Canvas also holds design-system / asset instances — only screen refs are
    // screens. Screen refs always look like projects/<p>/screens/<id>.
    if (!raw.includes("/screens/")) continue;
    const sid = screenRefId(raw);
    if (!sid || seen.has(sid) || sid.includes("/")) continue;
    seen.add(sid);
    out.push(sid);
  }
  return out;
}

/**
 * Pick one id per screen title from listed screens. A known preferred id
 * (e.g. the revision `edit_screens` just minted) wins; otherwise the LAST
 * occurrence wins (newest revision).
 */
export function pickNewestScreenIds(args: {
  screens: StitchScreenSummary[];
  preferIds?: Iterable<string>;
}): string[] {
  const prefer = new Set(
    [...(args.preferIds ?? [])].map((id) => screenRefId(id)).filter(Boolean)
  );
  const groups = new Map<string, string[]>();
  for (const s of args.screens) {
    const id = screenRefId(s.id || s.name);
    if (!id) continue;
    const titleKey = screenTitleKey(s.title || s.name || id) || `id:${id}`;
    const ids = groups.get(titleKey) ?? [];
    ids.push(id);
    groups.set(titleKey, ids);
  }
  const out: string[] = [];
  for (const ids of groups.values()) {
    const preferred = ids.find((id) => prefer.has(id));
    out.push(preferred ?? ids[ids.length - 1]);
  }
  return out;
}

export type CanvasDedupeDuplicate = {
  title: string;
  keptId: string;
  removed: number;
};

/**
 * Collapse duplicate-title canvas instances to ONE card per screen title.
 * Keeps the preferred id (newest revision) when known, else the LAST instance
 * of the group. Non-screen instances (design systems/assets) are untouched.
 */
export function planCanvasDedupe(args: {
  instances: CanvasInstance[];
  titlesById: Map<string, string>;
  preferIds?: Iterable<string>;
}): {
  instances: CanvasInstance[];
  collapsed: number;
  duplicates: CanvasDedupeDuplicate[];
} {
  const prefer = new Set(
    [...(args.preferIds ?? [])].map((id) => screenRefId(id)).filter(Boolean)
  );
  const groups = new Map<string, { indices: number[]; title: string }>();
  args.instances.forEach((inst, i) => {
    const sid = screenRefId(inst.sourceScreen);
    if (!sid) return;
    const key = canvasGroupKey(sid, instLabel(inst), args.titlesById);
    const g = groups.get(key) ?? {
      indices: [],
      title: args.titlesById.get(sid) || instLabel(inst) || key,
    };
    g.indices.push(i);
    groups.set(key, g);
  });
  const keep = new Set<number>();
  const duplicates: CanvasDedupeDuplicate[] = [];
  for (const g of groups.values()) {
    if (g.indices.length === 1) {
      keep.add(g.indices[0]);
      continue;
    }
    const preferredIndex = g.indices.find((i) =>
      prefer.has(screenRefId(args.instances[i].sourceScreen))
    );
    const chosenIndex = preferredIndex ?? g.indices[g.indices.length - 1];
    keep.add(chosenIndex);
    duplicates.push({
      title: g.title,
      keptId: screenRefId(args.instances[chosenIndex].sourceScreen),
      removed: g.indices.length - 1,
    });
  }
  const instances = args.instances.filter((inst, i) => {
    const sid = screenRefId(inst.sourceScreen);
    return !sid || keep.has(i);
  });
  return {
    instances,
    collapsed: args.instances.length - instances.length,
    duplicates,
  };
}
