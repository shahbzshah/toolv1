"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import UploadPanel, { type UploadItem } from "@/components/UploadPanel";
import StackLockPanel from "@/components/StackLockPanel";
import DecisionsPanel from "@/components/DecisionsPanel";
import RepoAnalysisPanel from "@/components/RepoAnalysisPanel";
import { DOC_KINDS, type DocKindDef } from "@/lib/constants";
import {
  parseTechDecisions,
  type DetectedDecision,
  type TechDecisions,
} from "@/lib/decisions";
import type { ConsistencyIssue } from "@/lib/consistency";
import { timeAgo } from "@/lib/hunter/ui";
import {
  apiFetch,
  consumeSavedState,
  locationKey,
  readJson,
} from "@/lib/api";
import { useEscapeClose } from "@/lib/shortcuts";
import { usePageTitle } from "@/lib/usePageTitle";
import { useFocusTrap } from "@/lib/useFocusTrap";
import QuotaIndicator from "@/components/QuotaIndicator";
import SiteMap from "@/components/SiteMap";
import { Card, EmptyState, Expander, LoadingState, Spinner } from "@/components/ui";
import { buildSiteMap } from "@/lib/sitemap";
import {
  fixKindsFor,
  formatFixSummary,
  type FixDocResult,
} from "@/lib/audit-fix";

// Doc kinds the fix pass can regenerate from the locked stack — kept in
// sync with STACK_SENSITIVE_KINDS in src/lib/docgen.ts.
const ALIGN_KINDS = new Set([
  "TECHNICAL_SPEC",
  "FOLDER_STRUCTURE",
  "RULES",
  "MASTER_PROMPT",
  "BUILD_GUIDE",
  "ARCHITECTURE",
  "TASKS",
  "VOICE_SPEC",
  "SYNC_SPEC",
  "BRD",
  "DATABASE_SCHEMA",
  "API_SPEC",
]);

type Idea = {
  id: string;
  projectId: string;
  title: string;
  status: string;
  updatedAt?: string;
  features?: string[] | string | null;
  project: { id: string; category: string };
};

function parseIdeaFeatures(raw: Idea["features"]): string[] {
  if (Array.isArray(raw)) {
    return raw.filter((value): value is string => typeof value === "string");
  }
  if (typeof raw !== "string") return [];
  const text = raw.trim();
  if (!text) return [];
  try {
    const parsed: unknown = JSON.parse(text);
    if (Array.isArray(parsed)) {
      return parsed.filter((value): value is string => typeof value === "string");
    }
  } catch {
    return [];
  }
  return [];
}

type PackStatusKind = {
  kind: string;
  label: string;
  status: "ready" | "missing" | "queued" | "generating" | "failed";
  error?: string | null;
};

/**
 * Every required doc that is not ready, with its reason. The Finish-pack
 * banner must count the same set as the audit's missing docs — including
 * unattempted/time-budget docs, never just the last slice's failures.
 */
function pendingDocsFromPackStatus(
  status:
    | {
        kinds?: PackStatusKind[];
        ready?: number;
        failed?: { kind: string; label: string; error?: string | null }[];
      }
    | null
    | undefined
): { kind: string; label: string; error: string }[] {
  if (!status) return [];
  if (Array.isArray(status.kinds) && status.kinds.length > 0) {
    return status.kinds
      .filter((k) => k.status !== "ready")
      .map((k) => ({
        kind: k.kind,
        label: k.label,
        error:
          (k.error && k.error.trim()) ||
          (k.status === "failed"
            ? "Generation failed."
            : k.status === "generating"
              ? "Still generating — click Finish pack to resume."
              : "Not generated yet — click Finish pack to generate it."),
      }));
  }
  return (status.failed ?? []).map((f) => ({
    kind: f.kind,
    label: f.label,
    error: f.error || "Generation failed.",
  }));
}


// ---------------------------------------------------------------------------
// DocHistoryMenu — foundation addition (version history UI).
// Isolated component: the later search/word-count/print/stale-badge/retry
// worker should add its controls next to this, not inside it.
// ---------------------------------------------------------------------------

type DocVersion = {
  id: string;
  version: number;
  createdAt: string;
};

function DocHistoryMenu({
  docId,
  kindLabel,
  onRestored,
}: {
  docId: string;
  kindLabel: string;
  onRestored: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [versions, setVersions] = useState<DocVersion[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [previewId, setPreviewId] = useState<string | null>(null);
  // Version contents are fetched on demand — the versions list intentionally
  // omits them. Cached by version id so re-opening a preview is instant.
  const [previewContents, setPreviewContents] = useState<Record<string, string>>(
    {}
  );
  const [previewLoadingId, setPreviewLoadingId] = useState<string | null>(null);
  const [restoring, setRestoring] = useState<string | null>(null);
  const [menuError, setMenuError] = useState<string | null>(null);

  // Esc closes the history dropdown.
  useEscapeClose(() => {
    setOpen(false);
    setPreviewId(null);
  });

  async function toggle() {
    const next = !open;
    setOpen(next);
    if (next && versions === null && !loading) {
      setLoading(true);
      setMenuError(null);
      try {
        const res = await apiFetch(`/api/docs/${docId}/versions`);
        if (res.status === 401) return; // redirect already fired
        const data = await res.json();
        if (!res.ok) throw new Error(data.error ?? "Failed to load history.");
        setVersions(data.versions ?? []);
      } catch (err) {
        setMenuError(err instanceof Error ? err.message : "Failed to load history.");
      } finally {
        setLoading(false);
      }
    }
  }

  async function openPreview(versionId: string) {
    if (previewId === versionId) {
      setPreviewId(null);
      return;
    }
    setPreviewId(versionId);
    if (previewContents[versionId] != null || previewLoadingId === versionId) {
      return;
    }
    setPreviewLoadingId(versionId);
    setMenuError(null);
    try {
      const res = await apiFetch(`/api/docs/${docId}/versions/${versionId}`);
      if (res.status === 401) return; // redirect already fired
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Failed to load preview.");
      setPreviewContents((prev) => ({
        ...prev,
        [versionId]: data.version?.content ?? "",
      }));
    } catch (err) {
      setMenuError(
        err instanceof Error ? err.message : "Failed to load preview."
      );
    } finally {
      setPreviewLoadingId(null);
    }
  }

  async function restore(versionId: string) {
    if (restoring) return;
    setRestoring(versionId);
    setMenuError(null);
    try {
      const res = await apiFetch(`/api/docs/${docId}/restore`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ versionId }),
      });
      if (res.status === 401) return; // redirect already fired
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Restore failed.");
      setVersions(null); // refetch next open — restore snapshot a new version
      setPreviewId(null);
      setOpen(false);
      onRestored();
    } catch (err) {
      setMenuError(err instanceof Error ? err.message : "Restore failed.");
    } finally {
      setRestoring(null);
    }
  }

  return (
    <div className="relative">
      <button
        onClick={toggle}
        title="Version history"
        className="inline-flex min-h-[44px] items-center gap-1.5 rounded-md border border-border bg-transparent px-3 py-1.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground md:min-h-0"
      >
        <span className="material-symbols text-[16px]">history</span>
        <span>History</span>
        {versions !== null && versions.length > 0 && (
          <span className="rounded-full bg-secondary px-1.5 font-mono text-[10px]">
            {versions.length}
          </span>
        )}
      </button>
      {open && (
        <>
          <div
            className="fixed inset-0 z-40"
            onClick={() => {
              setOpen(false);
              setPreviewId(null);
            }}
          />
          <div className="card-elevated absolute right-0 z-50 mt-2 w-80 max-w-[90vw] overflow-hidden">
            <div className="border-b border-border px-4 py-3">
              <p className="label-caps text-muted-foreground">Version history</p>
              <p className="mt-0.5 truncate text-sm font-medium" title={kindLabel}>
                {kindLabel}
              </p>
            </div>
            <div className="max-h-72 overflow-y-auto">
              {loading && (
                <p className="flex items-center justify-center gap-2 px-4 py-6 text-center text-sm text-muted-foreground" role="status">
                  <Spinner className="h-4 w-4" /> Loading…
                </p>
              )}
              {menuError && (
                <p className="px-4 py-3 text-sm text-destructive">{menuError}</p>
              )}
              {!loading && versions !== null && versions.length === 0 && (
                <p className="px-4 py-6 text-center text-sm text-muted-foreground">
                  No earlier versions — they appear here each time this doc is
                  regenerated.
                </p>
              )}
              {(versions ?? []).map((v) => (
                <div key={v.id} className="border-b border-border/50 px-4 py-2.5 last:border-0">
                  <div className="flex items-center justify-between gap-2">
                    <button
                      onClick={() => openPreview(v.id)}
                      className="text-left"
                    >
                      <span className="font-mono text-xs font-semibold text-foreground">
                        v{v.version}
                      </span>
                      <span className="ml-2 text-xs text-muted-foreground">
                        {new Date(v.createdAt).toLocaleString()}
                      </span>
                    </button>
                    <button
                      onClick={() => restore(v.id)}
                      disabled={restoring !== null}
                      className="rounded border border-border px-2 py-1 font-mono text-[11px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-50"
                    >
                      {restoring === v.id ? "Restoring…" : "Restore"}
                    </button>
                  </div>
                  {previewId === v.id &&
                    (previewLoadingId === v.id ? (
                      <p className="mt-2 flex items-center justify-center gap-2 py-3 text-center font-mono text-[11px] text-muted-foreground" role="status">
                        <Spinner className="h-3.5 w-3.5" /> Loading preview…
                      </p>
                    ) : (
                      previewContents[v.id] != null && (
                        <pre className="mt-2 max-h-48 overflow-auto whitespace-pre-wrap rounded border border-border bg-background/60 p-3 font-mono text-[11px] leading-relaxed text-foreground/80">
                          {previewContents[v.id]}
                        </pre>
                      )
                    ))}
                </div>
              ))}
            </div>
          </div>
        </>
      )}
    </div>
  );
}

// --- end foundation version-history addition ---

// Index grouping (presentation only): the 19 kinds in three ledger sections,
// matching the numbered panels in the Telemetry OS mock (5 / 5 / 9).
const DOC_GROUPS: { label: string; kinds: string[] }[] = [
  {
    label: "Product Specifications",
    kinds: ["REFINED_BRIEF", "PRD", "BRD", "USER_STORIES", "WORKFLOW"],
  },
  {
    label: "System Architecture",
    kinds: [
      "TECHNICAL_SPEC",
      "ARCHITECTURE",
      "DATABASE_SCHEMA",
      "API_SPEC",
      "SYNC_SPEC",
    ],
  },
  {
    label: "Design & Build Guides",
    kinds: [
      "DESIGN_SYSTEM",
      "UI",
      "FOLDER_STRUCTURE",
      "RULES",
      "MASTER_PROMPT",
      "BUILD_GUIDE",
      "TASKS",
      "DECISIONS",
      "VOICE_SPEC",
    ],
  },
];

export default function DocsPage() {
  const params = useParams<{ ideaId: string }>();
  const ideaId = params.ideaId;

  const [idea, setIdea] = useState<Idea | null>(null);
  usePageTitle(idea ? `Docs — ${idea.title}` : "Docs");
  const [uploads, setUploads] = useState<UploadItem[]>([]);
  const [docs, setDocs] = useState<Record<string, string>>({});
  const [docsMeta, setDocsMeta] = useState<Record<string, string>>({});
  const [activeKind, setActiveKind] = useState<string>(DOC_KINDS[0].kind);
  const [viewMode, setViewMode] = useState<"doc" | "site-map">("doc");
  const [filter, setFilter] = useState("");
  const [loading, setLoading] = useState(true);
  const [genState, setGenState] = useState<{
    running: boolean;
    current: number;
    total: number;
    label: string;
  } | null>(null);
  const [copied, setCopied] = useState(false);
  const [regenerating, setRegenerating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [docIds, setDocIds] = useState<Record<string, string>>({});
  // Canonical tech stack injected into generated docs (StackLockPanel).
  const [stackLock, setStackLock] = useState<string | null>(null);
  // Explicit platform ("mobile" | "web" | null) — when set, the Target
  // label follows it instead of guessing from the stack lock.
  const [platform, setPlatform] = useState<string | null>(null);
  // Locked technical decisions + consistency report (DecisionsPanel).
  const [techDecisions, setTechDecisions] = useState<TechDecisions>({});
  const [detected, setDetected] = useState<DetectedDecision[]>([]);
  const [consistencyIssues, setConsistencyIssues] = useState<
    ConsistencyIssue[]
  >([]);
  const [consistencyOk, setConsistencyOk] = useState<boolean | null>(null);
  // Fix disagreements: regenerate the docs that disagree with the locked
  // decisions (same flow as the Export page's Fix now).
  const [fixing, setFixing] = useState(false);
  const [fixStep, setFixStep] = useState<string | null>(null);
  const [fixError, setFixError] = useState<string | null>(null);
  const [fixResult, setFixResult] = useState<string | null>(null);
  const [applicableKindSet, setApplicableKindSet] = useState<Set<string> | null>(
    null
  );
  // Find-within-doc state (isolated feature: client-side search in the open doc).
  const [findQuery, setFindQuery] = useState("");
  const [findIndex, setFindIndex] = useState(0);
  const [jumpTick, setJumpTick] = useState(0);
  const activeMatchRef = useRef<HTMLElement | null>(null);
  // Generate-all resilience: per-doc failures never abort the batch.
  const [failedDocs, setFailedDocs] = useState<
    { kind: string; label: string; error: string }[]
  >([]);
  const [retryingKind, setRetryingKind] = useState<string | null>(null);
  // Snapshot refs so apiFetch snapshots read current values without
  // re-creating the loadAll callback.
  const stateRef = useRef({ activeKind, filter });
  stateRef.current = { activeKind, filter };
  // Mobile: the document index collapses into a toggleable drawer.
  const [indexOpen, setIndexOpen] = useState(false);
  const [auditOpen, setAuditOpen] = useState(true);
  // Manual doc editor popup: view / edit / save any doc, including a
  // missing one with no AI generation path (e.g. Voice Spec).
  const [editOpen, setEditOpen] = useState(false);
  const [editMode, setEditMode] = useState<"view" | "edit">("view");
  const [editDraft, setEditDraft] = useState("");
  const [editSaving, setEditSaving] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);
  const [editSaved, setEditSaved] = useState(false);
  const editorRef = useRef<HTMLDivElement>(null);
  // Esc closes the editor popup (focus-trapped, same as the other dialogs).
  useFocusTrap(editOpen, editorRef, () => {
    if (!editSaving) setEditOpen(false);
  });

  // Doc kinds required for this idea: core kinds plus conditional kinds that
  // apply (voice/sync). Until the consistency check loads, assume all kinds.
  const applicableDefs = applicableKindSet
    ? DOC_KINDS.filter((d) => applicableKindSet.has(d.kind))
    : DOC_KINDS;

  // Deterministic consistency check (no AI): which docs disagree, which
  // required docs are missing, and what the docs collectively claim.
  const loadConsistency = useCallback(async () => {
    try {
      const res = await apiFetch(
        `/api/docs/consistency?ideaId=${ideaId}`,
        undefined,
        { snapshot: { ...stateRef.current } }
      );
      if (!res.ok) return;
      const data = await res.json();
      setConsistencyIssues(data.issues ?? []);
      setConsistencyOk(data.ok ?? null);
      setDetected(data.detected ?? []);
      if (Array.isArray(data.applicableKinds)) {
        setApplicableKindSet(new Set(data.applicableKinds));
      }
    } catch {
      // Consistency is advisory — a failed check never blocks the page.
    }
  }, [ideaId]);

  const loadAll = useCallback(async () => {
    try {
      // apiFetch redirects to /loginnext=… on 401; stop work after the guard.
      const snap = () => ({ ...stateRef.current });
      const [ideaRes, docsRes] = await Promise.all([
        apiFetch(`/api/ideas/${ideaId}`, undefined, { snapshot: snap() }),
        apiFetch(`/api/docs?ideaId=${ideaId}`, undefined, { snapshot: snap() }),
      ]);
      if (ideaRes.status === 401 || docsRes.status === 401) return;
      const ideaData = await ideaRes.json();
      if (ideaRes.ok) {
        setIdea(ideaData.idea);
        const upRes = await apiFetch(
          `/api/uploads?projectId=${ideaData.idea.projectId}`
        );
        const upData = await upRes.json();
        setUploads(upData.uploads ?? []);
        // StackLockPanel needs the project's canonical stack; the ideas
        // endpoint doesn't return it, so fetch the project directly.
        const projRes = await apiFetch(
          `/api/projects/${ideaData.idea.projectId}`
        );
        if (projRes.ok) {
          const projData = await projRes.json();
          setStackLock(projData.project?.stackLock ?? null);
          setPlatform(projData.project?.platform ?? null);
          setTechDecisions(
            parseTechDecisions(projData.project?.techDecisions)
          );
        }
      }
      const docsData = await docsRes.json();
      if (docsRes.ok) {
        if (Array.isArray(docsData.applicableKinds)) {
          setApplicableKindSet(new Set(docsData.applicableKinds));
        }
        const map: Record<string, string> = {};
        const meta: Record<string, string> = {};
        const ids: Record<string, string> = {};
        for (const d of docsData.docs ?? []) {
          map[d.kind] = d.content;
          if (d.updatedAt) meta[d.kind] = d.updatedAt;
          if (d.id) ids[d.kind] = d.id;
        }
        setDocs(map);
        setDocsMeta(meta);
        setDocIds(ids);
      }
      // Persisted Finish-pack status: failures stay on the cards after a
      // reload and a pack can resume where it stopped (DocGeneration rows).
      apiFetch(`/api/docs/pack?ideaId=${ideaId}`, undefined, { snapshot: snap() })
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => {
          const status = d?.status ?? null;
          const pending = pendingDocsFromPackStatus(status);
          const kinds: PackStatusKind[] = Array.isArray(status?.kinds)
            ? status.kinds
            : [];
          // Show the full missing/remaining list once the pack has started
          // (or some docs already exist) — never just this slice's failures.
          const started =
            (status?.ready ?? 0) > 0 ||
            (status?.failed?.length ?? 0) > 0 ||
            kinds.some((k) => k.status === "failed" || k.status === "generating");
          setFailedDocs(started ? pending : []);
        })
        .catch(() => {
          // Status is advisory — a failed read never blocks the page.
        });
      // Consistency is advisory and cheap — refresh it with the docs.
      void loadConsistency();
    } catch {
      // ignore
    } finally {
      setLoading(false);
    }
  }, [ideaId, loadConsistency]);

  useEffect(() => {
    // Restore doc-page state after a login redirect (session expired mid-work).
    const saved = consumeSavedState(locationKey()) as {
      activeKind?: string;
      filter?: string;
    } | null;
    if (saved?.activeKind && DOC_KINDS.some((d) => d.kind === saved.activeKind)) {
      setActiveKind(saved.activeKind);
    }
    if (typeof saved?.filter === "string") setFilter(saved.filter);
    loadAll();
  }, [loadAll]);

  // Single-doc generation with one automatic retry on timeout.
  // Throws on failure (or on 401 with message "__abort__" after redirect fired).
  async function generateSingle(d: DocKindDef): Promise<void> {
    let lastErr: Error | null = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const res = await apiFetch(
          "/api/docs/generate",
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ ideaId, kind: d.kind }),
          },
          { snapshot: { ...stateRef.current } }
        );
        if (res.status === 401) throw new Error("__abort__"); // redirect already fired
        const text = await res.text();
        let data: {
          doc?: { content?: string; id?: string; updatedAt?: string };
          error?: string;
        };
        try {
          data = JSON.parse(text);
        } catch {
          throw new Error(
            `Failed: ${d.label} — the server didn't respond in time.`
          );
        }
        if (!res.ok) throw new Error(data.error || `Failed: ${d.label}`);
        setDocs((prev) => ({
          ...prev,
          [d.kind]: data.doc?.content ?? prev[d.kind],
        }));
        if (data.doc?.updatedAt)
          setDocsMeta((prev) => ({ ...prev, [d.kind]: data.doc!.updatedAt! }));
        if (data.doc?.id)
          setDocIds((prev) => ({ ...prev, [d.kind]: data.doc!.id! }));
        return;
      } catch (err) {
        lastErr = err instanceof Error ? err : new Error("Generation failed.");
        if (lastErr.message === "__abort__") throw lastErr;
        if (attempt === 0) {
          setGenState((prev) =>
            prev ? { ...prev, label: `${d.label} (retrying…)` } : prev
          );
        }
      }
    }
    throw lastErr!;
  }

  async function generateAll() {
    if (!idea) return;
    if (allDone && failedDocs.length === 0) return;
    setGenState({
      running: true,
      current: generatedCount,
      total: applicableDefs.length,
      label: "",
    });
    setError(null);
    setFailedDocs([]);
    // Kinds that already failed in THIS click — never retried across slices
    // until every other missing doc has been attempted. A new click resets
    // this set, so persisted failures are retried on the next click.
    const skippedFailed = new Set<string>();
    try {
      // Server-side Finish pack (POST /api/docs/pack): persists per-doc status
      // in DocGeneration, runs the recovery ladder, auto-retries failures once
      // and returns the next slice of work. Loop until `done` — a cut request
      // or reload resumes from the saved status on the next call.
      for (let round = 0; round < 36; round++) {
        const res = await apiFetch(
          "/api/docs/pack",
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              ideaId,
              ...(skippedFailed.size > 0
                ? { skipFailedKinds: [...skippedFailed] }
                : {}),
            }),
          },
          { snapshot: { ...stateRef.current } }
        );
        if (res.status === 401) return; // redirect already fired
        const text = await res.text();
        let data: {
          done?: boolean;
          progressed?: boolean;
          generated?: { kind: string; label: string; content: string; id: string }[];
          failed?: { kind: string; label: string; error: string }[];
          remaining?: string[];
          status?: {
            ready?: number;
            total?: number;
            kinds?: PackStatusKind[];
            pending?: string[];
            failed?: { kind: string; label: string; error: string }[];
          };
          error?: string;
        };
        try {
          data = JSON.parse(text);
        } catch {
          throw new Error(
            "The server didn't respond in time — click Finish pack again to resume."
          );
        }
        if (!res.ok) throw new Error(data.error || "Finish pack failed.");

        const gen = data.generated ?? [];
        if (gen.length > 0) {
          setDocs((prev) => {
            const next = { ...prev };
            for (const d of gen) next[d.kind] = d.content;
            return next;
          });
          setDocIds((prev) => {
            const next = { ...prev };
            for (const d of gen) if (d.id) next[d.kind] = d.id;
            return next;
          });
          setDocsMeta((prev) => {
            const next = { ...prev };
            const now = new Date().toISOString();
            for (const d of gen) next[d.kind] = now;
            return next;
          });
        }

        const ready = data.status?.ready ?? 0;
        const total = data.status?.total ?? applicableDefs.length;
        const failedNow = (data.failed ?? []).map((f) => ({
          kind: f.kind,
          label: f.label,
          error: f.error,
        }));
        for (const f of failedNow) skippedFailed.add(f.kind);
        // Banner = EVERY required doc not ready (failed with its exact reason,
        // or not yet attempted) — same count as the audit's missing list.
        const pendingNow = pendingDocsFromPackStatus(data.status ?? null);
        if (pendingNow.length > 0) setFailedDocs(pendingNow);
        else if (failedNow.length > 0) setFailedDocs(failedNow);
        else if ((data.remaining?.length ?? 0) === 0) setFailedDocs([]);
        setGenState({
          running: true,
          current: ready,
          total,
          label:
            gen.length > 0
              ? `Wrote ${gen.length} doc${gen.length === 1 ? "" : "s"}`
              : failedNow.length > 0
                ? `${failedNow.length} failed — continuing the remaining docs…`
                : "Checking remaining docs…",
        });
        if (data.done) break;
        // Keep going while unattempted docs remain, even when this slice
        // produced 0 new docs (e.g. only failures/budget deferral). Stop only
        // when the server says done or reports nothing left.
        if (Array.isArray(data.remaining) && data.remaining.length === 0) break;
        if (gen.length === 0 && failedNow.length === 0 && round > 0) break;
      }
      await loadAll();
    } catch (err) {
      if (err instanceof Error && err.message === "__abort__") return;
      setError(err instanceof Error ? err.message : "Finish pack failed.");
    } finally {
      setGenState(null);
    }
  }

  // Individual retry for a doc that failed during "generate all".
  async function retryDoc(kind: string) {
    const d = DOC_KINDS.find((x) => x.kind === kind);
    if (!d || retryingKind) return;
    setRetryingKind(kind);
    setError(null);
    try {
      await generateSingle(d);
      setFailedDocs((prev) => prev.filter((f) => f.kind !== kind));
      void loadConsistency();
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Generation failed.";
      setFailedDocs((prev) =>
        prev.map((f) => (f.kind === kind ? { ...f, error: msg } : f))
      );
    } finally {
      setRetryingKind(null);
    }
  }

  async function copyDoc() {
    const content = docs[activeKind];
    if (!content) return;
    try {
      await navigator.clipboard.writeText(content);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // ignore
    }
  }

  function downloadDoc() {
    const content = docs[activeKind];
    if (!content) return;
    const blob = new Blob([content], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = activeMeta?.label ?? `${activeKind}.md`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  async function regenerateOne() {
    if (!idea || regenerating) return;
    setRegenerating(true);
    setError(null);
    // Clear the view so the user watches the doc being written live.
    setDocs((prev) => ({ ...prev, [activeKind]: "" }));
    try {
      const res = await apiFetch(
        "/api/docs/generate?stream=1",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ideaId, kind: activeKind }),
        },
        { snapshot: { ...stateRef.current } }
      );
      if (res.status === 401) {
        setRegenerating(false);
        return; // redirect already fired
      }
      if (!res.ok || !res.body) {
        const text = await res.text().catch(() => "");
        let msg = "Regeneration failed.";
        try {
          msg = JSON.parse(text).error || msg;
        } catch {
          // non-JSON error body
        }
        throw new Error(msg);
      }
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = "";
      let settled = false;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        const lines = buf.split("\n");
        buf = lines.pop() ?? "";
        for (const line of lines) {
          const t = line.trim();
          if (!t.startsWith("data:")) continue;
          let evt: { token?: string; done?: boolean; error?: string; reset?: boolean };
          try {
            evt = JSON.parse(t.slice(5).trim());
          } catch {
            continue;
          }
          if (evt.error) throw new Error(evt.error);
          if (evt.reset && typeof evt.token === "string") {
            // The stream came back empty/short — the server ran the recovery
            // ladder and sent the finished document; replace what was shown.
            setDocs((prev) => ({ ...prev, [activeKind]: evt.token as string }));
            continue;
          }
          if (evt.token) {
            const tok = evt.token;
            setDocs((prev) => ({
              ...prev,
              [activeKind]: (prev[activeKind] ?? "") + tok,
            }));
          }
          if (evt.done) settled = true;
        }
      }
      if (!settled) throw new Error("The stream ended unexpectedly. Try again.");
      // Stamp the new generation time so stale detection resets.
      setDocsMeta((prev) => ({
        ...prev,
        [activeKind]: new Date().toISOString(),
      }));
      // The regenerated doc may change the consistency audit — refresh it.
      void loadConsistency();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Regeneration failed.");
      // Restore the previous version on failure.
      loadAll();
    } finally {
      setRegenerating(false);
    }
  }

  const generatedCount = applicableDefs.filter((d) => docs[d.kind]).length;
  const activeContent = docs[activeKind];  const activeMeta = DOC_KINDS.find((d) => d.kind === activeKind);
  const activeUpdatedAt = docsMeta[activeKind];
  const allDone = generatedCount === applicableDefs.length;

  // --- Manual editor popup -----------------------------------------------
  function openEditor(mode: "view" | "edit") {
    setEditDraft(activeContent ?? "");
    // A missing doc has nothing to view — open straight in edit mode.
    setEditMode(activeContent ? mode : "edit");
    setEditError(null);
    setEditSaved(false);
    setEditOpen(true);
  }

  async function saveEdit() {
    if (!idea || editSaving) return;
    const text = editDraft.trim();
    if (!text) {
      setEditError("Write something first — empty documents cannot be saved.");
      return;
    }
    setEditSaving(true);
    setEditError(null);
    setEditSaved(false);
    try {
      const res = await apiFetch("/api/docs", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ideaId, kind: activeKind, content: text }),
      });
      const data = (await readJson(res)) ?? {};
      if (!res.ok) throw new Error(data.error || "Save failed.");
      const doc = data.doc;
      setDocs((prev) => ({ ...prev, [activeKind]: text }));
      setDocsMeta((prev) => ({
        ...prev,
        [activeKind]: doc?.updatedAt ?? new Date().toISOString(),
      }));
      if (doc?.id) setDocIds((prev) => ({ ...prev, [activeKind]: doc.id }));
      setEditSaved(true);
      setEditMode("view");
      // The saved text may change what the audit detects.
      void loadConsistency();
    } catch (err) {
      setEditError(err instanceof Error ? err.message : "Save failed.");
    } finally {
      setEditSaving(false);
    }
  }

  const q = filter.trim().toLowerCase();
  // One counting rule everywhere: only the applicable doc kinds for this idea
  // are listed and counted (header, Finish-pack button, audit, export).
  const visibleKinds = q
    ? applicableDefs.filter((d) =>
        `${d.title} ${d.label} ${d.kind}`.toLowerCase().includes(q)
      )
    : applicableDefs;

  const docStatus = (kind: string): "ready" | "generating" | "queued" => {
    if (regenerating && activeKind === kind) return "generating";
    if (genState?.running && genState.label) {
      const label = DOC_KINDS.find((d) => d.kind === kind)?.label ?? "§";
      if (genState.label.startsWith(label)) return "generating";
    }
    return docs[kind] ? "ready" : "queued";
  };

  const progressPct = genState?.running
    ? Math.round(((genState.current + 1) / genState.total) * 100)
    : Math.round((generatedCount / applicableDefs.length) * 100);

  // The target follows the explicit platform first (set by the Design
  // page switch), then the locked stack, then the idea's source category.
  // The old category-only check called own-idea mobile projects "Web
  // application" (only Play Store scans got the native label), which
  // wrongly suggested the docs would be written for the web.
  const targetLabel =
    platform === "mobile"
      ? "Android + iOS native"
      : platform === "web"
        ? "Web application"
        : /react native|expo|flutter/i.test(stackLock ?? "")
          ? "Android + iOS native"
          : /next\.js/i.test(stackLock ?? "")
            ? "Web application"
            : idea?.project.category === "from-play-store-scan"
              ? "Android + iOS native"
              : "Web application";

  // --- In-doc search -------------------------------------------------------
  const findMatches = useMemo(() => {
    if (!findQuery || !activeContent) return [] as number[];
    const hay = activeContent.toLowerCase();
    const needle = findQuery.toLowerCase();
    const out: number[] = [];
    let pos = 0;
    while (pos <= hay.length) {
      const i = hay.indexOf(needle, pos);
      if (i === -1) break;
      out.push(i);
      pos = i + Math.max(1, needle.length);
    }
    return out;
  }, [activeContent, findQuery]);

  const safeFindIndex = findMatches.length
    ? ((findIndex % findMatches.length) + findMatches.length) %
      findMatches.length
    : 0;

  useEffect(() => {
    setFindIndex(0);
  }, [findQuery, activeKind]);

  useEffect(() => {
    activeMatchRef.current?.scrollIntoView({ block: "center" });
  }, [jumpTick]);

  function jumpFind(dir: 1 | -1) {
    if (findMatches.length === 0) return;
    setFindIndex((i) => i + dir);
    setJumpTick((t) => t + 1);
  }

  function renderHighlightedContent(): ReactNode {
    if (!activeContent || findMatches.length === 0) return activeContent;
    const qlen = findQuery.length;
    const nodes: ReactNode[] = [];
    let last = 0;
    findMatches.forEach((start, i) => {
      if (start > last) nodes.push(activeContent.slice(last, start));
      nodes.push(
        <mark
          key={i}
          ref={
            i === safeFindIndex
              ? (el) => {
                  activeMatchRef.current = el;
                }
              : undefined
          }
          className={
            i === safeFindIndex
              ? "rounded-sm bg-primary px-px text-primary-foreground"
              : "rounded-sm bg-score-medium/60 px-px text-inherit"
          }
        >
          {activeContent.slice(start, start + qlen)}
        </mark>
      );
      last = start + qlen;
    });
    if (last < activeContent.length) nodes.push(activeContent.slice(last));
    return nodes;
  }
  // --- end in-doc search ---------------------------------------------------

  // --- Word count + reading time -------------------------------------------
  const wordCount = activeContent
    ? activeContent.split(/\s+/).filter(Boolean).length
    : 0;
  const readMinutes = Math.max(1, Math.round(wordCount / 200));
  // --- end word count ------------------------------------------------------

  // --- Stale detection -----------------------------------------------------
  const docIsStale = useCallback(
    (kind: string): boolean => {
      const docAt = docsMeta[kind];
      if (!docAt) return false;
      // The PRD must match the brief agreed in Refine — a newer Refined Brief
      // marks the PRD stale even when the idea timestamp hasn't moved.
      if (kind === "PRD") {
        const briefAt = docsMeta["REFINED_BRIEF"];
        if (
          briefAt &&
          new Date(briefAt).getTime() > new Date(docAt).getTime() + 1000
        ) {
          return true;
        }
      }
      if (!idea?.updatedAt) return false;
      // 1s tolerance for clock skew between generate and idea timestamps.
      return new Date(idea.updatedAt).getTime() > new Date(docAt).getTime() + 1000;
    },
    [docsMeta, idea?.updatedAt]
  );
  const activeStale = docIsStale(activeKind);
  // --- end stale detection -------------------------------------------------

  // Per-doc word count + generation stamp for the index (from loaded docs).
  const docWordCount = (kind: string): number => {
    const c = docs[kind];
    return c ? c.split(/\s+/).filter(Boolean).length : 0;
  };
  const docDateLabel = (kind: string): string => {
    const at = docsMeta[kind];
    if (!at) return "";
    const d = new Date(at);
    return `${d.toLocaleDateString("en-CA")} ${d.toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    })}`;
  };
  const docNumber = (kind: string): number =>
    DOC_KINDS.findIndex((d) => d.kind === kind) + 1;

  // StackLockPanel alignment writes the aligned docs back here. The aligned
  // docs were just regenerated, so reset their freshness stamps too.
  const handleDocsAligned = useCallback(
    (updated: Record<string, string>) => {
      setDocs((prev) => ({ ...prev, ...updated }));
      const now = new Date().toISOString();
      setDocsMeta((prev) => {
        const next = { ...prev };
        for (const k of Object.keys(updated)) next[k] = now;
        return next;
      });
      // Aligned/regenerated docs may have resolved (or introduced) issues.
      void loadConsistency();
    },
    [loadConsistency]
  );

  // The fix: regenerate ONLY the docs named by blocking (error) audit issues.
  // Info/gap notes never trigger AI regeneration (2026-12-24: Fix regenerated
  // 9 docs for 5 errors). Stack-sensitive kinds go through /api/docs/align;
  // anything else is regenerated directly. Both routes run the same doc-health
  // recovery ladder with `repair: true` (compact prompt from attempt 1, split
  // long kinds, 16k ceiling). Old versions are snapshotted by docgen first.
  const stackLocked = !!stackLock?.trim();
  const fixSteps = fixKindsFor(consistencyIssues).map((kind) => ({
    kind,
    via: (ALIGN_KINDS.has(kind) && stackLocked ? "align" : "generate") as
      | "align"
      | "generate",
  }));

  async function fixDisagreements() {
    if (fixSteps.length === 0) return;
    setFixing(true);
    setFixError(null);
    setFixResult(null);
    try {
      const results: FixDocResult[] = [];
      for (let i = 0; i < fixSteps.length; i++) {
        const step = fixSteps[i];
        setFixStep(
          `Regenerating ${step.kind} (${i + 1} of ${fixSteps.length})…`
        );
        const url =
          step.via === "align" ? "/api/docs/align" : "/api/docs/generate";
        // One automatic retry per doc. A doc that still fails is recorded and
        // the rest of the list continues — one failure never aborts the fix.
        let lastErr: Error | null = null;
        for (let attempt = 0; attempt < 2; attempt++) {
          if (attempt === 1)
            setFixStep(
              `Regenerating ${step.kind} (retrying…, ${i + 1} of ${fixSteps.length})…`
            );
          let res: Response;
          try {
            res = await apiFetch(url, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ ideaId, kind: step.kind, repair: true }),
            });
          } catch (err) {
            lastErr =
              err instanceof Error
                ? err
                : new Error(`Could not regenerate ${step.kind}.`);
            continue;
          }
          if (!res.ok) {
            const data = await res.json().catch(() => ({}));
            lastErr = new Error(
              data.error || `Could not regenerate ${step.kind}.`
            );
            // A 4xx (e.g. locked stack missing) will not change on a retry.
            if (res.status >= 400 && res.status < 500) break;
            continue;
          }
          lastErr = null;
          break;
        }
        results.push(
          lastErr
            ? { kind: step.kind, ok: false, error: lastErr.message }
            : { kind: step.kind, ok: true }
        );
      }
      setFixStep("Re-checking…");
      await loadAll();
      const summary = formatFixSummary(results);
      setFixResult(summary.text);
      if (summary.error) setFixError(summary.error);
    } catch (err) {
      setFixError(err instanceof Error ? err.message : "Fix failed.");
    } finally {
      setFixing(false);
      setFixStep(null);
    }
  }

  const fixState = {
    steps: fixSteps,
    fixing,
    step: fixStep,
    error: fixError,
    result: fixResult,
    onFix: () => void fixDisagreements(),
  };

  const siteMapResult = useMemo(
    () =>
      buildSiteMap({
        workflow: docs.WORKFLOW,
        ui: docs.UI,
        title: idea?.title || "Project",
        features: parseIdeaFeatures(idea?.features),
      }),
    [docs.WORKFLOW, docs.UI, idea?.title, idea?.features]
  );

  if (loading) {
    return (
      <div className="w-full px-4 py-6 md:px-6 md:py-8">
        <LoadingState label="Loading documents…" />
      </div>
    );
  }

  if (!idea) {
    return (
      <div className="w-full px-4 py-6 md:px-6 md:py-8">
        <EmptyState
          icon="search_off"
          title="Idea not found"
          description="This idea may have been deleted, or the link is wrong."
          action={
            <Link href="/" className="text-primary hover:underline">
              ← Back home
            </Link>
          }
        />
      </div>
    );
  }

  return (
    <div className="w-full px-4 py-6 md:px-6">
      {/* Page header */}
      <section className="print-hide border-b border-border pb-5">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <p className="label-caps text-primary">
            Technical documentation
          </p>
          {/* Daily AI quota pre-429 warning */}
          <QuotaIndicator />
        </div>
        <div className="flex flex-col gap-3 md:flex-row md:items-end md:justify-between">
          <div>
            <h1 className="font-serif text-3xl font-medium tracking-tight text-foreground md:text-4xl">
              Technical Documentation Generator
            </h1>
            <p className="mt-1 text-[0.9375rem] text-muted-foreground">
              {idea.title}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <span
              className={`pill border ${
                allDone
                  ? "border-score-high/30 bg-score-high/10 text-score-high"
                  : "border-primary/30 bg-primary/10 text-primary"
              }`}
            >
              <span className="h-1.5 w-1.5 rounded-full bg-current" />
              {generatedCount} of {applicableDefs.length} docs generated
            </span>
            <span className="pill border border-border bg-muted text-muted-foreground">
              <span className="material-symbols text-[14px]">folder_zip</span>
              Target: {targetLabel}
            </span>
          </div>
        </div>
      </section>

      {error && (
        <div className="print-hide mt-4 flex items-start gap-2 rounded-md border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-destructive">
          <span className="material-symbols mt-0.5 text-[18px]">error</span>
          <span>{error}</span>
        </div>
      )}

      {/* Stitch exports used by doc generation */}
      <div className="print-hide mt-6">
        <UploadPanel
          projectId={idea.projectId}
          uploads={uploads}
          onUploaded={loadAll}
        />
      </div>

      {/* Imported GitHub repo: what actually exists (hides itself for Tool-created projects) */}
      <RepoAnalysisPanel projectId={idea.projectId} />

      {/* 01–02: stack lock, locked decisions — items-stretch so the short
          stack card fills the row height instead of leaving a tall empty
          column under it (the gap in the 28 Nov screenshot). */}
      <div className="print-hide mt-6 grid items-stretch gap-4 xl:grid-cols-2">
        {/* Stack lock: the canonical tech stack injected into generated docs */}
        <StackLockPanel
          projectId={idea.projectId}
          ideaId={ideaId}
          stackLock={stackLock}
          onStackLockChange={setStackLock}
          docs={docs}
          onDocsUpdated={handleDocsAligned}
        />

        {/* Locked decisions: one decision, propagated to every doc */}
        <DecisionsPanel
          projectId={idea.projectId}
          ideaId={ideaId}
          techDecisions={techDecisions}
          detected={detected}
          onTechDecisionsChange={setTechDecisions}
          onDocsUpdated={handleDocsAligned}
          fix={fixState}
        />
      </div>

      {/* 03 // Consistency audit — full width, so the short card no longer
          leaves a tall empty column beside the decisions panel. */}
      <Card className="print-hide mt-4">
        <Expander
          title={<span className="label-caps text-muted-foreground">Consistency audit</span>}
          badge={
            consistencyOk !== null ? (
              <span
                className={`pill border ${
                  consistencyIssues.length === 0
                    ? "border-score-high/30 bg-score-high/10 text-score-high"
                    : "border-score-medium/40 bg-score-medium/10 text-score-medium"
                }`}
              >
                {consistencyIssues.length === 0
                  ? "No conflicts"
                  : `${consistencyIssues.length} issue${consistencyIssues.length === 1 ? "" : "s"}`}
              </span>
            ) : undefined
          }
          open={auditOpen}
          onOpenChange={setAuditOpen}
        >
        <div className="mb-3 flex items-center justify-between gap-2">
          <p className="text-xs text-muted-foreground">
            Checked automatically from the documents themselves — no AI.
          </p>
          <button
            type="button"
            onClick={() => void loadConsistency()}
            className="shrink-0 rounded-md border border-border px-3 py-1 font-mono text-[11px] text-muted-foreground transition-colors hover:border-primary hover:text-primary"
          >
            Re-check
          </button>
        </div>
        {consistencyOk === null ? (
          <p className="text-sm text-muted-foreground">Checking documents…</p>
        ) : consistencyIssues.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            All required documents exist and agree with each other and with
            the locked decisions. The pack is safe to hand to a builder.
          </p>
        ) : (
          <ul className="space-y-2">
            {consistencyIssues.map((issue, i) => (
              <li
                key={i}
                className={`flex items-start gap-2 rounded-md border px-3 py-2 text-sm ${
                  issue.severity === "blocking"
                    ? "border-destructive/30 bg-destructive/5 text-destructive"
                    : "border-border bg-muted/50 text-muted-foreground"
                }`}
              >
                <span className="material-symbols mt-0.5 shrink-0 text-[18px]">
                  {issue.severity === "blocking" ? "error" : "info"}
                </span>
                <span>{issue.message}</span>
              </li>
            ))}
          </ul>
        )}
        {fixSteps.length > 0 && (
          <div className="mt-3 rounded-md border border-border bg-muted/50 p-3">
            <p className="text-xs leading-relaxed text-foreground">
              Fix now regenerates the disagreeing docs from your locked
              decisions, so they all say the same thing. The old versions
              are kept in each doc&apos;s history.
            </p>
            <p className="mt-1 text-xs text-muted-foreground">
              Will regenerate: {fixSteps.map((s) => s.kind).join(", ")}.
            </p>
            {fixError && (
              <p className="mt-2 text-xs font-medium text-destructive">
                {fixError}
              </p>
            )}
            {fixResult && (
              <p className="mt-2 text-xs font-medium text-score-high">
                {fixResult}
              </p>
            )}
            <button
              type="button"
              onClick={() => void fixDisagreements()}
              disabled={fixing}
              className="btn-primary mt-3 min-h-[36px] px-3 text-xs"
            >
              <span className="material-symbols text-[16px]">build</span>
              {fixing ? (fixStep ?? "Fixing…") : "Fix now"}
            </button>
          </div>
        )}
        {fixSteps.length === 0 && (
          <p className="mt-3 text-xs text-muted-foreground">
            Fix by locking the decision above, then regenerating or aligning the
            disagreeing docs.
          </p>
        )}
        </Expander>
      </Card>

      {/* Two-pane workspace */}
      <div className="mt-6 flex flex-col items-start gap-6 min-[900px]:flex-row">
        {/* LEFT: document index — collapsible drawer on mobile */}
        <aside className="print-hide card-elevated flex w-full shrink-0 flex-col self-stretch overflow-hidden min-[900px]:sticky min-[900px]:top-6 min-[900px]:w-[320px]">
          <button
            onClick={() => setIndexOpen((v) => !v)}
            aria-expanded={indexOpen}
            aria-label="Toggle document index"
            className="flex min-h-[48px] w-full items-center justify-between gap-2 border-b border-border p-4 min-[900px]:hidden"
          >
            <span className="flex min-w-0 items-center gap-2">
              <span className="material-symbols text-[18px] text-muted-foreground">
                menu_book
              </span>
              <span className="truncate text-sm font-semibold text-foreground">
                Project Documents
              </span>
              <span className="pill shrink-0 border border-primary/30 bg-primary/10 text-primary">
                {generatedCount}/{applicableDefs.length}
              </span>
            </span>
            <span className="material-symbols shrink-0 text-[20px] text-muted-foreground">
              {indexOpen ? "expand_less" : "expand_more"}
            </span>
          </button>
          <div
            className={
              indexOpen ? "contents" : "hidden min-[900px]:contents"
            }
          >
          <div className="space-y-3 border-b border-border p-4">
            <div className="hidden items-center justify-between min-[900px]:flex">
              <h2 className="label-caps text-muted-foreground">
                Index Repository
              </h2>
              <span className="font-mono text-[11px] text-muted-foreground">
                {visibleKinds.length} / {applicableDefs.length} required
              </span>
            </div>
            <p className="truncate font-serif text-sm text-foreground" title={idea.title}>
              {idea.title}
            </p>
            <div className="relative">
              <span className="material-symbols absolute left-3 top-1/2 -translate-y-1/2 text-[16px] text-muted-foreground">
                search
              </span>
              <input
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
                placeholder="Filter specifications..."
                className="input-paper h-9! py-0! pl-9 text-[0.8125rem]"
              />
            </div>
          </div>

          <div className="max-h-[520px] flex-1 overflow-y-auto">
            {DOC_GROUPS.map((group) => {
              const rows = visibleKinds.filter((d) =>
                group.kinds.includes(d.kind)
              );
              if (rows.length === 0) return null;
              const ready = rows.filter((d) => docs[d.kind]).length;
              return (
                <div key={group.label}>
                  <div className="flex items-center justify-between border-b border-border bg-muted/60 px-4 py-2">
                    <span className="label-caps text-muted-foreground">
                      {group.label} ({rows.length})
                    </span>
                    <span className="font-mono text-[11px] text-muted-foreground">
                      {ready}/{rows.length} ready
                    </span>
                  </div>
                  <div className="divide-y divide-border/60">
                    {rows.map((d) => {
                      const status = docStatus(d.kind);
                      const isActive = d.kind === activeKind;
                      const stale = docIsStale(d.kind) && docs[d.kind];
                      const words = docWordCount(d.kind);
                      const num = String(docNumber(d.kind)).padStart(2, "0");
                      const pill = !docs[d.kind]
                        ? {
                            text: "Missing",
                            cls: "border-score-low/30 bg-score-low/10 text-score-low",
                          }
                        : stale
                          ? {
                              text: "May be outdated",
                              cls: "border-score-medium/40 bg-score-medium/10 text-score-medium",
                            }
                          : isActive
                            ? {
                                text: "Up to date",
                                cls: "border-score-high bg-score-high text-white",
                              }
                            : {
                                text: "Generated",
                                cls: "border-score-high/30 bg-score-high/10 text-score-high",
                              };
                      return (
                        <div
                          key={d.kind}
                          className={`flex min-h-[48px] w-full cursor-pointer items-start justify-between gap-2 p-3 text-left transition-colors ${
                            isActive
                              ? "bg-primary/10"
                              : "hover:bg-muted/50"
                          } ${status === "queued" ? "opacity-70 hover:opacity-100" : ""}`}
                        >
                          <button
                            type="button"
                            onClick={() => {
                              setActiveKind(d.kind);
                              setViewMode("doc");
                              setIndexOpen(false);
                            }}
                            className="flex min-w-0 flex-1 items-start gap-2.5 text-left"
                          >
                            <span className="mt-0.5 shrink-0 font-mono text-[11px] text-muted-foreground/60">
                              {num}
                            </span>
                            <span className="min-w-0">
                              <span
                                className={`block truncate font-serif text-[0.9375rem] ${
                                  isActive
                                    ? "font-semibold text-foreground"
                                    : "text-foreground/90"
                                }`}
                              >
                                {d.title}
                              </span>
                              <span className="mt-0.5 block font-mono text-[11px] text-muted-foreground">
                                {docs[d.kind]
                                  ? `${words.toLocaleString()} words • ${docDateLabel(d.kind)}`
                                  : "Not generated"}
                              </span>
                            </span>
                          </button>
                          <span className="flex shrink-0 flex-col items-end gap-1">
                            {status === "generating" ? (
                              <span className="material-symbols mt-1 shrink-0 animate-spin text-[15px] text-score-medium">
                                sync
                              </span>
                            ) : (
                              <span
                                className={`mt-0.5 shrink-0 rounded-md border px-2 py-0.5 font-mono text-[10px] font-medium ${pill.cls}`}
                              >
                                {pill.text}
                              </span>
                            )}
                            {(!docs[d.kind] || stale) && status !== "generating" && (
                              <button
                                type="button"
                                onClick={() => retryDoc(d.kind)}
                                disabled={retryingKind !== null || !!genState?.running}
                                className="rounded-md border border-primary/40 bg-primary/10 px-2 py-0.5 font-mono text-[10px] font-medium text-primary transition-colors hover:bg-primary/20 disabled:opacity-50"
                              >
                                {retryingKind === d.kind ? "Retrying…" : "Retry"}
                              </button>
                            )}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                </div>
              );
            })}
            {visibleKinds.length === 0 && (
              <p className="p-6 text-center text-sm text-muted-foreground">
                No documents match “{filter}”.
              </p>
            )}
          </div>

          <div className="space-y-3 border-t border-border bg-card/90 p-4">
            <div className="space-y-1.5">
              <div className="flex items-center justify-between font-mono text-[11px]">
                <span className="text-muted-foreground">
                  {genState?.running
                    ? `Generating ${genState.current + 1} of ${genState.total} docs`
                    : `${generatedCount} of ${applicableDefs.length} docs ready`}
                </span>
                <span className="font-bold text-primary">{progressPct}%</span>
              </div>
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-border">
                <div
                  className="h-full rounded-full bg-primary transition-all duration-300"
                  style={{ width: `${progressPct}%` }}
                />
              </div>
              {genState?.running && genState.label && (
                <p className="truncate text-xs text-muted-foreground">
                  {genState.label}
                </p>
              )}
            </div>
            <button
              onClick={generateAll}
              disabled={genState?.running || allDone}
              className="btn-primary w-full min-h-[48px] py-2.5!"
            >
              <span className="material-symbols text-[18px]">
                {allDone ? "check_circle" : "sync"}
              </span>
              <span>
                {allDone
                  ? "All Documents Ready"
                  : genState?.running
                    ? "Generating…"
                    : `Finish pack: generate missing docs${
                        generatedCount > 0
                          ? ` (${applicableDefs.length - generatedCount} left)`
                          : ""
                      }`}
              </span>
            </button>
            {failedDocs.length > 0 && (
              <div className="rounded-md border border-score-medium/40 bg-score-medium/10 p-3">
                <p className="mb-2 flex items-center gap-1.5 text-xs font-semibold text-score-medium">
                  <span className="material-symbols text-[15px]">warning</span>
                  {failedDocs.length} doc{failedDocs.length === 1 ? "" : "s"}{" "}
                  missing or not generated ({applicableDefs.length - failedDocs.length} of{" "}
                  {applicableDefs.length} ready)
                </p>
                <ul className="space-y-1.5">
                  {failedDocs.map((f) => (
                    <li
                      key={f.kind}
                      className="flex items-center justify-between gap-2"
                    >
                      <span
                        className="min-w-0 flex-1 truncate text-xs text-foreground"
                        title={f.error}
                      >
                        {f.label}
                      </span>
                      <button
                        onClick={() => retryDoc(f.kind)}
                        disabled={retryingKind !== null}
                        className="shrink-0 rounded border border-score-medium/40 px-2 py-1 font-mono text-[11px] font-semibold text-score-medium transition-colors hover:bg-score-medium/20 disabled:opacity-50"
                      >
                        {retryingKind === f.kind ? "Retrying…" : "Retry"}
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
          </div>
        </aside>

        {/* RIGHT: document reader */}
        <section className="card-elevated w-full flex-1 overflow-hidden p-4 md:p-6 min-[900px]:p-8">
          <div className="print-hide mb-5 flex flex-wrap items-center gap-2">
            <div
              className="inline-flex items-center gap-1 rounded-[var(--radius)] border border-border bg-muted/60 p-1"
              role="group"
              aria-label="Reader view"
            >
              <button
                type="button"
                aria-pressed={viewMode === "doc"}
                onClick={() => setViewMode("doc")}
                className={`inline-flex min-h-[40px] items-center gap-1.5 rounded-md border px-3 text-xs font-medium transition-colors ${
                  viewMode === "doc"
                    ? "border-border bg-card text-foreground"
                    : "border-transparent text-muted-foreground hover:bg-card/60 hover:text-foreground"
                }`}
              >
                <span className="material-symbols text-[16px]" aria-hidden="true">
                  description
                </span>
                <span>Document</span>
              </button>
              <button
                type="button"
                aria-pressed={viewMode === "site-map"}
                onClick={() => setViewMode("site-map")}
                className={`inline-flex min-h-[40px] items-center gap-1.5 rounded-md border px-3 text-xs font-medium transition-colors ${
                  viewMode === "site-map"
                    ? "border-border bg-card text-foreground"
                    : "border-transparent text-muted-foreground hover:bg-card/60 hover:text-foreground"
                }`}
              >
                <span className="material-symbols text-[16px]" aria-hidden="true">
                  account_tree
                </span>
                <span>Site Map</span>
              </button>
            </div>
          </div>
          {viewMode === "site-map" ? (
            loading ? (
              <LoadingState label="Loading site map…" />
            ) : (
              <>
                <div className="mb-6 border-b border-border pb-5">
                  <div className="mb-1 flex flex-wrap items-center gap-2">
                    <span className="rounded bg-primary/10 px-2 py-0.5 font-mono text-[11px] font-semibold text-primary">
                      SITE MAP
                    </span>
                    <span className="font-mono text-[11px] text-muted-foreground">
                      DETERMINISTIC VIEW
                    </span>
                  </div>
                  <h2 className="font-serif text-[1.75rem] font-medium leading-tight tracking-tight text-foreground">
                    Site Map
                  </h2>
                  <p className="mt-1 font-mono text-xs text-muted-foreground">
                    {idea.title}
                  </p>
                </div>
                <SiteMap result={siteMapResult} />
              </>
            )
          ) : activeContent || regenerating ? (
            <>
              <div className="mb-6 flex flex-col gap-4 border-b border-border pb-5 md:flex-row md:items-center md:justify-between">
                <div className="min-w-0">
                  <div className="mb-1 flex flex-wrap items-center gap-2">
                    <span className="rounded bg-score-high/10 px-2 py-0.5 font-mono text-[11px] font-semibold text-score-high">
                      SPEC COMPLIANT
                    </span>
                    <span className="font-mono text-[11px] text-muted-foreground">
                      DOC_ID: {activeKind}
                    </span>
                    {regenerating && (
                      <span className="flex items-center gap-1.5 font-mono text-[11px] text-score-medium">
                        <span className="h-1.5 w-1.5 rounded-full bg-score-medium" />
                        Writing…
                      </span>
                    )}
                    {activeStale && !regenerating && (
                      <span className="inline-flex items-center gap-1.5 rounded border border-score-medium/40 bg-score-medium/10 px-2 py-0.5 text-[11px] font-medium text-score-medium">
                        <span className="material-symbols text-[14px]">warning</span>
                        <span>May be outdated — idea changed since generation</span>
                        <button
                          onClick={regenerateOne}
                          className="underline underline-offset-2 hover:no-underline"
                        >
                          Re-generate
                        </button>
                      </span>
                    )}
                  </div>
                  <h2 className="font-serif text-[1.75rem] font-medium leading-tight tracking-tight text-foreground">
                    {activeMeta?.title}
                  </h2>
                  <p className="mt-1 font-mono text-xs text-muted-foreground">
                    {activeUpdatedAt
                      ? `Last updated ${timeAgo(activeUpdatedAt)}`
                      : regenerating
                        ? "Generating now…"
                        : "Not saved yet"}
                    {activeContent &&
                      `, ${wordCount} words, ~${readMinutes} min read`}
                  </p>
                </div>
                <div className="print-hide flex flex-wrap items-center gap-2">
                  {activeContent && (
                    <div className="flex min-h-[44px] items-center gap-1 rounded-md border border-border px-2 py-1 md:min-h-0">
                      <span className="material-symbols text-[16px] text-muted-foreground">
                        find_in_page
                      </span>
                      <input
                        value={findQuery}
                        onChange={(e) => setFindQuery(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            e.preventDefault();
                            jumpFind(e.shiftKey ? -1 : 1);
                          }
                        }}
                        placeholder="Find in doc…"
                        className="w-28 bg-transparent text-xs text-foreground placeholder:text-muted-foreground/60"
                      />
                      {findQuery && (
                        <>
                          <span className="whitespace-nowrap font-mono text-[11px] text-muted-foreground">
                            {findMatches.length === 0
                              ? "0 of 0"
                              : `${safeFindIndex + 1} of ${findMatches.length}`}
                          </span>
                          <button
                            onClick={() => jumpFind(-1)}
                            title="Previous match"
                            className="rounded p-0.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                          >
                            <span className="material-symbols text-[16px]">
                              arrow_upward
                            </span>
                          </button>
                          <button
                            onClick={() => jumpFind(1)}
                            title="Next match"
                            className="rounded p-0.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                          >
                            <span className="material-symbols text-[16px]">
                              arrow_downward
                            </span>
                          </button>
                        </>
                      )}
                    </div>
                  )}
                  <button
                    onClick={regenerateOne}
                    disabled={regenerating}
                    className="btn-primary min-h-[44px] !px-3 !py-1.5 !text-xs md:min-h-0"
                  >
                    <span className="material-symbols text-[16px]">refresh</span>
                    <span>{regenerating ? "Regenerating…" : "Regenerate"}</span>
                  </button>
                  <button
                    onClick={() => openEditor("view")}
                    disabled={regenerating}
                    title="View and edit this document"
                    className="btn-ghost min-h-[44px] !px-3 !py-1.5 !text-xs md:min-h-0"
                  >
                    <span className="material-symbols text-[16px]">edit</span>
                    <span>Edit</span>
                  </button>
                  {/* foundation: version history */}
                  {docIds[activeKind] && (
                    <DocHistoryMenu
                      docId={docIds[activeKind]}
                      kindLabel={activeMeta?.label ?? activeKind}
                      onRestored={loadAll}
                    />
                  )}
                  <button
                    onClick={copyDoc}
                    disabled={!activeContent}
                    className="btn-ghost min-h-[44px] !px-3 !py-1.5 !text-xs md:min-h-0"
                  >
                    <span className="material-symbols text-[16px]">
                      {copied ? "check" : "content_copy"}
                    </span>
                    <span>{copied ? "Copied" : "Copy Markdown"}</span>
                  </button>
                  <button
                    onClick={downloadDoc}
                    disabled={!activeContent}
                    className="btn-secondary min-h-[44px] !px-3 !py-1.5 !text-xs md:min-h-0"
                  >
                    <span className="material-symbols text-[16px]">download</span>
                    <span>Download .md</span>
                  </button>
                  <button
                    onClick={() => window.print()}
                    disabled={!activeContent}
                    title="Print this document"
                    className="btn-ghost min-h-[44px] !px-3 !py-1.5 !text-xs md:min-h-0"
                  >
                    <span className="material-symbols text-[16px]">print</span>
                    <span>Print</span>
                  </button>
                </div>
              </div>
              <pre className="print-doc max-h-[36rem] overflow-auto whitespace-pre-wrap rounded-md border border-border bg-background p-5 font-serif text-[0.9375rem] leading-relaxed text-foreground/90">
                {renderHighlightedContent()}
              </pre>
            </>
          ) : (
            <EmptyState
              icon="description"
              title={`${activeMeta?.label} not generated yet`}
              description="Select it in the index and hit “Generate All Documents”, or generate it on its own with Regenerate."
              action={
                <button
                  onClick={() => openEditor("edit")}
                  className="btn-primary mx-auto flex min-h-[44px] items-center gap-2 px-4 py-2 text-sm"
                >
                  <span className="material-symbols text-[18px]">edit</span>
                  <span>Write it yourself</span>
                </button>
              }
            />
          )}
        </section>
      </div>

      {/* Footer navigation — Docs is step 4 of 5: Design (step 3) must exist
          before the pipeline moves on to Export. */}
      <footer className="print-hide mt-6 flex flex-col gap-3 border-t border-border pt-4 sm:flex-row sm:items-center sm:justify-between">
        <Link
          href={uploads.length > 0 ? `/stitch/${idea.projectId}/${ideaId}` : `/refine/${idea.projectId}/${ideaId}`}
          className="btn-ghost min-h-[44px] w-full justify-center px-4! py-2.5! sm:w-auto"
        >
          <span className="material-symbols text-[18px]">arrow_back</span>
          <span>{uploads.length > 0 ? "Back to Design" : "Back to Refine"}</span>
        </Link>
        {uploads.length > 0 ? (
          <Link href={`/export/${ideaId}`} className="btn-primary min-h-[44px] w-full justify-center px-6! py-2.5! sm:w-auto">
            <span>Continue to Export</span>
            <span className="material-symbols text-[18px]">arrow_forward</span>
          </Link>
        ) : (
          <Link
            href={`/stitch/${idea.projectId}/${ideaId}`}
            className="btn-primary min-h-[44px] w-full justify-center px-6! py-2.5! sm:w-auto"
            title="Design (step 3 of 5) comes before Export"
          >
            <span>Continue to Design (step 3 of 5)</span>
            <span className="material-symbols text-[18px]">arrow_forward</span>
          </Link>
        )}
      </footer>

      {/* Manual editor popup: view / edit / save any document */}
      {editOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
          onClick={() => {
            if (!editSaving) setEditOpen(false);
          }}
        >
          <div
            ref={editorRef}
            role="dialog"
            aria-modal="true"
            aria-label={`${activeMeta?.title ?? activeKind} — view and edit`}
            tabIndex={-1}
            className="flex max-h-[85vh] w-full max-w-3xl flex-col overflow-hidden rounded-xl border border-border bg-background shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3 border-b border-border px-5 py-4">
              <div className="min-w-0">
                <h3 className="font-serif text-xl font-medium text-foreground">
                  {activeMeta?.title ?? activeKind}
                </h3>
                <p className="mt-0.5 font-mono text-[11px] text-muted-foreground">
                  {activeMeta?.label ?? activeKind}
                  {activeContent
                    ? ` · ${wordCount} words`
                    : ", not generated yet"}
                </p>
              </div>
              <button
                onClick={() => !editSaving && setEditOpen(false)}
                title="Close"
                aria-label="Close editor"
                className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                <span className="material-symbols text-[20px]">close</span>
              </button>
            </div>
            <div className="min-h-0 flex-1 overflow-auto p-5">
              {editMode === "view" ? (
                editDraft ? (
                  <pre className="whitespace-pre-wrap font-serif text-[0.9375rem] leading-relaxed text-foreground/90">
                    {editDraft}
                  </pre>
                ) : (
                  <p className="text-sm text-muted-foreground">
                    Nothing written yet. Switch to Edit and write this
                    document yourself.
                  </p>
                )
              ) : (
                <textarea
                  value={editDraft}
                  onChange={(e) => setEditDraft(e.target.value)}
                  placeholder={`Write the ${activeMeta?.title ?? activeKind} in Markdown…`}
                  className="h-[50vh] w-full resize-none rounded-md border border-border bg-background p-4 font-mono text-sm leading-relaxed text-foreground focus:border-primary"
                />
              )}
              {editError && (
                <p className="mt-3 text-sm text-score-low">{editError}</p>
              )}
              {editSaved && (
                <p className="mt-3 text-sm text-score-high">Saved.</p>
              )}
            </div>
            <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border px-5 py-4">
              {editMode === "view" ? (
                <>
                  <button
                    onClick={() => setEditOpen(false)}
                    className="btn-ghost min-h-[44px] px-4 py-2 text-sm"
                  >
                    Close
                  </button>
                  <button
                    onClick={() => {
                      setEditSaved(false);
                      setEditMode("edit");
                    }}
                    className="btn-primary min-h-[44px] px-4 py-2 text-sm"
                  >
                    <span className="material-symbols text-[18px]">edit</span>
                    <span>Edit</span>
                  </button>
                </>
              ) : (
                <>
                  <button
                    onClick={() => {
                      if (activeContent) {
                        setEditDraft(activeContent);
                        setEditMode("view");
                      } else {
                        setEditOpen(false);
                      }
                    }}
                    disabled={editSaving}
                    className="btn-ghost min-h-[44px] px-4 py-2 text-sm"
                  >
                    Cancel
                  </button>
                  <button
                    onClick={saveEdit}
                    disabled={editSaving || !editDraft.trim()}
                    className="btn-primary min-h-[44px] px-4 py-2 text-sm"
                  >
                    <span className="material-symbols text-[18px]">save</span>
                    <span>{editSaving ? "Saving…" : "Save"}</span>
                  </button>
                </>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
