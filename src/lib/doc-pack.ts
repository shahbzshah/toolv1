/**
 * Finish-pack runner: generates every applicable document a project is
 * missing (or whose saved copy is a stub / whose last attempt failed) with a
 * server-side time budget, persisting per-doc status in DocGeneration so the
 * pack is resumable, never dies silently, and auto-retries failed docs once
 * at the end of the run. Shared by /api/docs/pack (status + run).
 */

import { prisma } from "@/lib/db";
import { AIConfigError } from "@/lib/ai";
import { applicableKinds, toIdeaLike } from "@/lib/constants";
import { generateDocForIdea } from "@/lib/docgen";
import { isStubDoc } from "@/lib/doc-health";

export type DocPackKindStatus = {
  kind: string;
  label: string;
  status: "ready" | "missing" | "queued" | "generating" | "failed";
  error?: string | null;
  attempts?: number;
};

export type DocPackStatus = {
  total: number;
  ready: number;
  kinds: DocPackKindStatus[];
  pending: string[];
  failed: { kind: string; label: string; error: string }[];
};

export type DocPackResult = {
  /** Nothing left for this pack run to attempt (all ready, or only retried failures remain). */
  done: boolean;
  progressed: boolean;
  generated: { kind: string; label: string; content: string; id: string }[];
  failed: { kind: string; label: string; error: string }[];
  remaining: string[];
  status: DocPackStatus;
};

async function loadPack(ideaId: string) {
  return prisma.idea.findUnique({
    where: { id: ideaId },
    include: {
      project: { select: { id: true, category: true } },
      documents: {
        select: { id: true, kind: true, content: true, updatedAt: true },
      },
      docGenerations: true,
    },
  });
}

/**
 * The PRD written at intake goes stale when the Refined Brief is saved later
 * (locked features / pitch / audience / monetization changed). The pack then
 * regenerates PRD first so every other doc builds on it.
 */
function prdStaleFor(
  docs: { kind: string; content: string; updatedAt: Date }[]
): boolean {
  const brief = docs.find((d) => d.kind === "REFINED_BRIEF");
  const prd = docs.find((d) => d.kind === "PRD");
  if (!brief?.content?.trim() || !prd?.content?.trim()) return false;
  return brief.updatedAt.getTime() > prd.updatedAt.getTime() + 1000;
}

/** Current per-doc status for the Docs page (denominator = applicable kinds). */
export async function getDocPackStatus(ideaId: string): Promise<DocPackStatus> {
  const idea = await loadPack(ideaId);
  if (!idea) throw new Error("Idea not found.");
  const applicable = applicableKinds(toIdeaLike(idea, idea.project));
  const docByKind = new Map(idea.documents.map((d) => [d.kind, d]));
  const genByKind = new Map(idea.docGenerations.map((g) => [g.kind, g]));
  const prdStale = prdStaleFor(idea.documents);

  const kinds: DocPackKindStatus[] = applicable.map((d) => {
    const content = docByKind.get(d.kind)?.content ?? "";
    const gen = genByKind.get(d.kind);
    if (d.kind === "PRD" && prdStale) {
      return { kind: d.kind, label: d.label, status: "queued" };
    }
    if (content.trim() && !isStubDoc(content)) {
      return { kind: d.kind, label: d.label, status: "ready" };
    }
    if (gen?.status === "generating") {
      return {
        kind: d.kind,
        label: d.label,
        status: "generating",
        error: gen.error,
        attempts: gen.attempts,
      };
    }
    if (gen?.status === "failed") {
      return {
        kind: d.kind,
        label: d.label,
        status: "failed",
        error: gen.error,
        attempts: gen.attempts,
      };
    }
    return {
      kind: d.kind,
      label: d.label,
      status: content.trim() ? "queued" : "missing",
    };
  });

  const pending = kinds.filter((k) => k.status !== "ready").map((k) => k.kind);
  const failed = kinds
    .filter((k) => k.status === "failed")
    .map((k) => ({
      kind: k.kind,
      label: k.label,
      error: k.error || "Generation failed.",
    }));
  return {
    total: kinds.length,
    ready: kinds.length - pending.length,
    kinds,
    pending,
    failed,
  };
}

/**
 * Run the Finish pack for one idea. Processes pending docs in order until the
 * time budget is spent, then retries docs that failed in this run once.
 * A second call resumes exactly where this one stopped (status lives in the DB).
 */
export async function runDocPack(
  ideaId: string,
  opts: { userId?: string | null; budgetMs?: number } = {}
): Promise<DocPackResult> {
  const budgetMs = opts.budgetMs ?? 210_000;
  // Keep a safety margin under the route's 300s maxDuration.
  const deadlineAt = Date.now() + budgetMs;
  // Leave room for the final status query.
  const workDeadlineAt = deadlineAt - 8_000;

  const idea = await loadPack(ideaId);
  if (!idea) throw new Error("Idea not found.");
  if (idea.status !== "approved") {
    throw new Error("Approve this idea first (click 'I Like This! ✅').");
  }
  const applicable = applicableKinds(toIdeaLike(idea, idea.project));
  const docByKind = new Map(idea.documents.map((d) => [d.kind, d]));
  const genByKind = new Map(idea.docGenerations.map((g) => [g.kind, g]));
  const prdStale = prdStaleFor(idea.documents);

  // Docs that need work: missing, stub (short/cut — 22-word specs count as
  // not ready), stale PRD (Refined Brief saved after it), or last attempt failed.
  const pending = applicable.filter((d) => {
    const content = docByKind.get(d.kind)?.content ?? "";
    const gen = genByKind.get(d.kind);
    if (d.kind === "PRD" && prdStale) return true;
    if (!content.trim()) return true;
    if (isStubDoc(content)) return true;
    return gen?.status === "failed";
  });
  // PRD first when stale — the rest of the pack must build on the fresh PRD.
  const ordered = prdStale
    ? [...pending].sort((a, b) =>
        a.kind === "PRD" ? -1 : b.kind === "PRD" ? 1 : 0
      )
    : pending;

  const generated: DocPackResult["generated"] = [];
  const failedMap = new Map<string, { kind: string; label: string; error: string }>();

  const tryOne = async (d: (typeof applicable)[number]): Promise<"ok" | "failed" | "budget"> => {
    if (workDeadlineAt - Date.now() < 20_000) return "budget";
    try {
      const doc = await generateDocForIdea(ideaId, d.kind, {
        userId: opts.userId,
        deadlineAt: workDeadlineAt,
      });
      generated.push({ kind: d.kind, label: d.label, content: doc.content, id: doc.id });
      failedMap.delete(d.kind);
      return "ok";
    } catch (err) {
      // Missing/invalid AI config affects every doc — abort the whole pack
      // with the actionable message instead of failing each kind in turn.
      if (err instanceof AIConfigError) throw err;
      const message = err instanceof Error ? err.message : "Generation failed.";
      failedMap.set(d.kind, { kind: d.kind, label: d.label, error: message });
      return "failed";
    }
  };

  // Pass 1 — every doc that needs work (stop early when the budget runs out;
  // the remaining docs stay pending for the next call).
  let deferred = false;
  for (const d of ordered) {
    const outcome = await tryOne(d);
    if (outcome === "budget") {
      deferred = true;
      break;
    }
  }

  // Pass 2 — one automatic retry of docs that failed in this run.
  if (!deferred) {
    for (const f of [...failedMap.values()]) {
      if (workDeadlineAt - Date.now() < 20_000) {
        deferred = true;
        break;
      }
      const d = applicable.find((x) => x.kind === f.kind);
      if (d) await tryOne(d);
    }
  }

  const status = await getDocPackStatus(ideaId);
  const failedKinds = new Set(status.failed.map((f) => f.kind));
  const onlyFailuresLeft = status.pending.every((k) => failedKinds.has(k));
  const done =
    status.pending.length === 0 || (!deferred && onlyFailuresLeft);

  return {
    done,
    progressed: generated.length > 0,
    generated,
    failed: [...failedMap.values()],
    remaining: status.pending,
    status,
  };
}

