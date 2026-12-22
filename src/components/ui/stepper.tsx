"use client";

import Link from "next/link";

export const PIPELINE_STEPS = ["Ideas", "Refine", "Design", "Docs", "Export"] as const;

/** Icons per stage (Material Symbols names), shared with the mobile drawer. */
export const STEP_ICONS = ["lightbulb", "tune", "dashboard_customize", "description", "ios_share"] as const;

export type PipelineStepperProps = {
  /** 0-based index of the active stage. */
  current: number;
  /**
   * Backward-navigation hrefs, one per step (null = no link). Completed
   * steps render as links only when an href is supplied; the active and
   * future steps never link (forward jumps stay blocked).
   */
  links?: Array<string | null>;
  className?: string;
};

/**
 * The pipeline stepper, rendered as pills (active = solid lime pill with
 * icon + label, completed = bordered pill linking backward, future =
 * muted pill with a lock). Used in the mobile drawer; on desktop the
 * steps live in the floating bottom dock (see AppHeader).
 */
export default function PipelineStepper({
  current,
  links,
  className = "",
}: PipelineStepperProps) {
  return (
    <nav aria-label="Pipeline" className={`flex items-center gap-1.5 ${className}`}>
      {PIPELINE_STEPS.map((label, i) => {
        const isActive = i === current;
        const isDone = i < current;
        const href = isDone ? links?.[i] ?? null : null;
        const inner = (
          <>
            <span aria-hidden className="material-symbols text-[16px] leading-none">
              {STEP_ICONS[i]}
            </span>
            <span>{label}</span>
            {isDone && (
              <span aria-hidden className="material-symbols text-[14px] leading-none text-score-high">
                check_circle
              </span>
            )}
            {!isActive && !isDone && (
              <span aria-hidden className="material-symbols text-[12px] leading-none opacity-70">
                lock
              </span>
            )}
          </>
        );
        const cls = `flex items-center gap-1.5 rounded-full px-3 py-1.5 text-sm transition-colors ${
          isActive
            ? "bg-primary font-semibold text-primary-foreground"
            : isDone
              ? "border border-border bg-card font-medium text-foreground hover:border-primary/60 hover:text-primary"
              : "cursor-not-allowed text-muted-foreground/60"
        }`;
        return href ? (
          <Link key={label} href={href} className={cls} title={`Back to ${label}`}>
            {inner}
          </Link>
        ) : (
          <span key={label} className={cls} aria-current={isActive ? "step" : undefined}>
            {inner}
          </span>
        );
      })}
    </nav>
  );
}

/** 0-based pipeline step for a pathname (5 = History, treated as after Export). */
export function pipelineStepFromPath(pathname: string): number {
  if (pathname.startsWith("/refine")) return 1;
  if (pathname.startsWith("/stitch")) return 2;
  if (pathname.startsWith("/docs")) return 3;
  if (pathname.startsWith("/export")) return 4;
  if (pathname.startsWith("/history")) return 5;
  if (pathname.startsWith("/projects")) return 5;
  return 0;
}

/**
 * Same as pipelineStepFromPath, but null on the Scout surfaces (Home, Ideas,
 * Crawlers, Rooms) — those are not pipeline stages, so AppHeader hides the
 * "Stage x of 5" pill, the floating steps dock and the drawer pipeline block
 * there instead of pretending the page is "Stage 1 · Hunter".
 */
export function pipelineStageOrNull(pathname: string): number | null {
  if (pathname === "/") return null;
  if (pathname.startsWith("/ideas")) return null;
  if (pathname.startsWith("/crawlers")) return null;
  if (pathname.startsWith("/rooms")) return null;
  return pipelineStepFromPath(pathname);
}
