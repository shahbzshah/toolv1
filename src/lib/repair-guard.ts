import {
  checkConsistency,
  type ConsistencyIssue,
} from "./consistency.ts";
import {
  detectLockViolations,
  type LockViolation,
  type TechDecisions,
} from "./decisions.ts";
import type { IdeaLike } from "./constants.ts";
import { forbiddenChoicesForKind, type ForbiddenChoice } from "./audit-fix.ts";

export type RepairCandidateCheck = {
  /** Locked-decision violations found in the candidate document. */
  violations: LockViolation[];
  /** Blocking audit errors the candidate would add vs the current docs. */
  newAuditErrors: string[];
  ok: boolean;
};

/**
 * Pre-save guard for audit repair: a regenerated document is only saved when
 * it names no non-locked stack value as a choice AND introduces no new
 * blocking audit error compared with the current doc set.
 */
export function checkRepairCandidate(opts: {
  kind: string;
  content: string;
  locked: TechDecisions;
  docs: { kind: string; content: string }[];
  idea: IdeaLike;
  techDecisionsRaw?: string | null;
}): RepairCandidateCheck {
  const violations = detectLockViolations(opts.content, opts.locked);
  const before = checkConsistency({
    docs: opts.docs,
    idea: opts.idea,
    techDecisionsRaw: opts.techDecisionsRaw,
  });
  const afterDocs = opts.docs.some((d) => d.kind === opts.kind)
    ? opts.docs.map((d) =>
        d.kind === opts.kind ? { ...d, content: opts.content } : d
      )
    : [...opts.docs, { kind: opts.kind, content: opts.content }];
  const after = checkConsistency({
    docs: afterDocs,
    idea: opts.idea,
    techDecisionsRaw: opts.techDecisionsRaw,
  });
  const beforeBlocking = before.issues.filter((i) => i.severity === "blocking");
  const afterBlocking = after.issues.filter((i) => i.severity === "blocking");
  const counts = (list: ConsistencyIssue[]) => {
    const m = new Map<string, number>();
    for (const i of list) m.set(i.message, (m.get(i.message) ?? 0) + 1);
    return m;
  };
  const beforeCounts = counts(beforeBlocking);
  const afterCounts = counts(afterBlocking);
  const newAuditErrors: string[] = [];
  for (const [message, afterCount] of afterCounts) {
    const beforeCount = beforeCounts.get(message) ?? 0;
    for (let i = beforeCount; i < afterCount; i++) newAuditErrors.push(message);
  }
  return {
    violations,
    newAuditErrors,
    ok: violations.length === 0 && newAuditErrors.length === 0,
  };
}

/** Human-readable rejection text used as retry feedback + the failure reason. */
export function describeRepairRejection(
  violations: LockViolation[],
  newAuditErrors: string[]
): string {
  const parts: string[] = [];
  if (violations.length > 0) {
    parts.push(
      `non-locked stack values named as the choice: ${violations
        .map((v) => `${v.value} (locked ${v.label}: ${v.locked})`)
        .join("; ")}`
    );
  }
  if (newAuditErrors.length > 0) {
    parts.push(`new audit errors: ${newAuditErrors.join(" | ")}`);
  }
  return parts.join(" — ");
}

export type RepairPromptContext = {
  locked: TechDecisions;
  forbidden: ForbiddenChoice[];
};

/** Collect forbidden choices for a repair: audit violations + current doc's own. */
export function repairForbiddenChoices(opts: {
  issues: ConsistencyIssue[];
  kind: string;
  locked: TechDecisions;
  currentContent?: string | null;
}): ForbiddenChoice[] {
  const map = new Map<string, ForbiddenChoice>();
  const add = (c: ForbiddenChoice) => {
    const id = `${c.key}|${c.value}`;
    if (!c.value || map.has(id)) return;
    map.set(id, c);
  };
  for (const c of forbiddenChoicesForKind(opts.issues, opts.kind)) add(c);
  for (const v of detectLockViolations(opts.currentContent ?? "", opts.locked)) {
    add({ value: v.value, key: v.key, locked: v.locked });
  }
  return [...map.values()];
}
