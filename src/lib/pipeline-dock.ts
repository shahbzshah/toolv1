/**
 * Bottom pipeline dock copy (FIX 2026-12-26): every dock step shows its text
 * label (Ideas, Refine, Design, Docs, Export); locked steps explain WHY they
 * are locked and WHAT unlocks them via title/tooltip + aria-label.
 */
export const DOCK_LABELS = ["Ideas", "Refine", "Design", "Docs", "Export"] as const;

const UNLOCK_HINTS: Record<number, string> = {
  0: "Ideas is the start of the pipeline — open Ideas to begin.",
  1: "Refine unlocks from Ideas; save the refined brief in Refine to complete it.",
  2: "Design unlocks after Refine: save the refined brief in Refine first.",
  3: "Docs unlocks after Design: finish Design (upload a design or run Stitch generation) first.",
  4: "Export unlocks after Docs: generate every required document in Docs first.",
};

/** Tooltip/aria text for a locked dock step: why it is locked + what unlocks it. */
export function dockLockMessage(index: number, label: string, waitingOn: string): string {
  const hint =
    UNLOCK_HINTS[index] ?? `${label} unlocks after ${waitingOn} is done.`;
  return `Locked — ${waitingOn} is not done yet. ${hint}`;
}

/** Tooltip text for each dock step state. */
export function dockStepTitle(args: {
  index: number;
  label: string;
  state: "current" | "done" | "todo";
  waitingOn?: string;
}): string {
  const full = `${String(args.index + 1).padStart(2, "0")} ${args.label}`;
  if (args.state === "current") return `${full} — current step`;
  if (args.state === "done") return `${full} — done. Open ${args.label}.`;
  return `${full} — ${dockLockMessage(
    args.index,
    args.label,
    args.waitingOn || "the previous step"
  )}`;
}
