"use client";

import { useCallback, useEffect, useState, type ReactNode } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { EXPORT_TOOLS, type ExportToolId } from "@/lib/exporters";
import { DOC_KINDS } from "@/lib/constants";
import {
  fixKindsFor,
  formatFixSummary,
  type FixDocResult,
} from "@/lib/audit-fix";
import { apiFetch } from "@/lib/api";
import { Card, LoadingState, MetricChip } from "@/components/ui";
import ConfirmDialog from "@/components/ConfirmDialog";
import { usePageTitle } from "@/lib/usePageTitle";

const TOOL_ICONS: Record<ExportToolId, string> = {
  vscode: "code",
  cursor: "code",
  claude: "terminal",
  copilot: "assistant",
  windsurf: "sailing",
  bolt: "bolt",
  lovable: "favorite",
  v0: "terminal",
  opencode: "terminal",
};

type PreviewDoc = { kind: string; label: string; present: boolean; stale: boolean };
type ConsistencyIssueLike = { type: string; severity: string; message: string; docs: string[] };
type PackPreview = {
  platform: string | null;
  stackLock?: string | null;
  docs: PreviewDoc[];
  applicableKinds?: string[];
  consistency?: { ok: boolean; issues: ConsistencyIssueLike[]; missingKinds: string[] };
  scaffoldFiles?: string[];
  refinedBrief: boolean;
  uploads: { total: number; includable: number };
  skills: { names: string[]; status: "cached" | "will-download"; cachedCount: number };
};

// Doc kinds the align pass can regenerate from the locked stack — kept in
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

function ChecklistRow({
  ok,
  title,
  detail,
  pill,
  children,
}: {
  ok: boolean;
  title: string;
  detail: string;
  pill: string;
  children?: ReactNode;
}) {
  return (
    <li className="flex items-start gap-3 py-3">
      <span
        className={`material-symbols mt-0.5 text-[22px] ${
          ok ? "text-score-high" : "text-score-medium"
        }`}
      >
        {ok ? "check_circle" : "warning"}
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium text-foreground">{title}</p>
        <p className="mt-0.5 text-xs text-muted-foreground">{detail}</p>
        {children}
      </div>
      <span
        className={`pill shrink-0 border ${
          ok
            ? "border-score-high/30 bg-score-high/10 text-score-high"
            : "border-score-medium/30 bg-score-medium/10 text-score-medium"
        }`}
      >
        {pill}
      </span>
    </li>
  );
}

function PackChecklist({
  preview,
  ideaId,
  onRecheck,
}: {
  preview: PackPreview;
  ideaId: string;
  onRecheck: () => Promise<void> | void;
}) {
  const [fixOpen, setFixOpen] = useState(false);
  const [rechecking, setRechecking] = useState(false);
  const [fixing, setFixing] = useState(false);
  const [fixStep, setFixStep] = useState<string | null>(null);
  const [fixError, setFixError] = useState<string | null>(null);
  const [fixResult, setFixResult] = useState<string | null>(null);
  const applicableSet = preview.applicableKinds
    ? new Set(preview.applicableKinds)
    : null;
  const applicableDocs = preview.docs.filter(
    (d) => !applicableSet || applicableSet.has(d.kind)
  );
  const docsPresent = applicableDocs.filter((d) => d.present);
  const docsMissing = applicableDocs.filter((d) => !d.present);
  const docsOk = docsMissing.length === 0;
  const applicableTotal = applicableSet
    ? applicableSet.size
    : DOC_KINDS.length;
  const uploads = preview.uploads;
  const uploadsOk = uploads.includable > 0;
  const skillsOk = preview.skills.status === "cached";
  const consistency = preview.consistency;
  const consistencyOk = consistency ? consistency.ok : true;
  const blockingIssues = consistency
    ? consistency.issues.filter((i) => i.severity === "blocking")
    : [];
  // Honest reporting: gaps (missing docs, minor notes) are audit issues too —
  // the checklist never claims 0 contradictions when the audit has any issue.
  const gapIssues = consistency
    ? consistency.issues.filter((i) => i.severity !== "blocking")
    : [];
  const allIssues = [...blockingIssues, ...gapIssues];

  async function recheck() {
    setRechecking(true);
    try {
      await onRecheck();
    } finally {
      setRechecking(false);
    }
  }

  // The real fix: regenerate the disagreeing docs so they all derive from
  // the same locked stack and features. Stack-sensitive kinds go through
  // /api/docs/align (locked-stack pass); anything else (API_SPEC) is
  // regenerated directly. Old versions are snapshotted by docgen first, so
  // a fix can be undone from a doc's history. After regenerating, the
  // preview is re-loaded in place and the row shows the new count.
  const stackLocked = !!preview.stackLock?.trim();
  const fixSteps = fixKindsFor(consistency?.issues ?? []).map((kind) => ({
    kind,
    via: (ALIGN_KINDS.has(kind) && stackLocked ? "align" : "generate") as
      | "align"
      | "generate",
  }));

  async function fixNow() {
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
        // One automatic retry per doc; a failure is recorded and the rest of
        // the list continues (one doc must never abort the fix).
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
      await onRecheck();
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

  return (
    <ul className="divide-y divide-border">
      <ChecklistRow
        ok={docsOk}
        title={
          docsOk
            ? `All ${applicableTotal} documents in the pack`
            : `${docsPresent.length}/${applicableTotal} documents in the pack`
        }
        detail={
          docsOk
            ? "Every required doc kind is generated."
            : `Missing: ${docsMissing.map((d) => d.label).join(", ")}`
        }
        pill={docsOk ? "Complete" : `${docsMissing.length} missing`}
      />
      <ChecklistRow
        ok={consistencyOk}
        title={
          consistencyOk
            ? "Documents agree with each other"
            : `${blockingIssues.length} contradiction(s) and ${gapIssues.length} other audit issue(s)`
        }
        detail={
          consistencyOk
            ? "No conflicting database, endpoint, table, or locked-decision claims found."
            : allIssues.map((i) => i.message).join(" ")
        }
        pill={
          consistencyOk
            ? "No conflicts"
            : `${blockingIssues.length} conflict${blockingIssues.length === 1 ? "" : "s"}${
                gapIssues.length > 0 ? `, ${gapIssues.length} gap${gapIssues.length === 1 ? "" : "s"}` : ""
              }`
        }
      >
        {blockingIssues.length > 0 && (
          <div className="mt-2">
            <button
              type="button"
              onClick={() => setFixOpen(!fixOpen)}
              className="inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline"
            >
              <span className="material-symbols text-[16px]">
                {fixOpen ? "expand_less" : "build"}
              </span>
              {fixOpen ? "Hide fix" : "Fix inline"}
            </button>
            {fixOpen && (
              <div className="mt-2 rounded-md border border-border bg-muted/50 p-3">
                <p className="text-xs leading-relaxed text-foreground">
                  Fix now regenerates the disagreeing docs from your locked
                  stack, so they all say the same thing. The old versions
                  are kept in each doc&apos;s history.
                </p>
                <p className="mt-1 text-xs text-muted-foreground">
                  Will regenerate:{" "}
                  {fixSteps.map((s) => s.kind).join(", ")}.
                </p>
                {fixError && (
                  <p className="mt-2 text-xs font-medium text-score-medium">
                    {fixError}{" "}
                    {fixError.includes("stack lock") &&
                      "Pick the stack in Locked Decisions on the Docs page first, then come back and fix."}
                  </p>
                )}
                {fixResult && (
                  <p className="mt-2 text-xs font-medium text-score-high">
                    {fixResult}
                  </p>
                )}
                <div className="mt-3 flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={fixNow}
                    disabled={fixing || rechecking}
                    className="btn-primary min-h-[36px] px-3 text-xs"
                  >
                    <span className="material-symbols text-[16px]">
                      build
                    </span>
                    {fixing ? (fixStep ?? "Fixing…") : "Fix now"}
                  </button>
                  <button
                    type="button"
                    onClick={recheck}
                    disabled={rechecking || fixing}
                    className="btn-secondary min-h-[36px] px-3 text-xs"
                  >
                    <span className="material-symbols text-[16px]">
                      refresh
                    </span>
                    {rechecking ? "Re-checking…" : "Re-check now"}
                  </button>
                  <Link
                    href={`/docs/${ideaId}`}
                    className="btn-ghost min-h-[36px] px-3 text-xs"
                  >
                    Open Docs page
                  </Link>
                </div>
              </div>
            )}
          </div>
        )}
      </ChecklistRow>
      <ChecklistRow
        ok
        title="Scaffold files included"
        detail={
          preview.scaffoldFiles
            ? `${preview.scaffoldFiles.join(", ")} are generated from the pack's own documents — no AI call, no download.`
            : ".env.example and .gitignore are generated from the pack's own documents."
        }
        pill="Included"
      />
      <ChecklistRow
        ok={preview.refinedBrief}
        title={
          preview.refinedBrief
            ? "Refined brief present"
            : "No refined brief"
        }
        detail={
          preview.refinedBrief
            ? "The Refine decisions record is included."
            : "Approve one from Refine and generate REFINED_BRIEF.md to include it."
        }
        pill={preview.refinedBrief ? "Included" : "Missing"}
      />
      <ChecklistRow
        ok={uploadsOk}
        title={
          uploads.total === 0
            ? "No design uploads"
            : uploadsOk
              ? `${uploads.includable} design file(s) included`
              : "Design uploads not includable"
        }
        detail={
          uploads.total === 0
            ? "Nothing from Design to include."
            : uploadsOk
              ? uploads.includable < uploads.total
                ? `${uploads.total - uploads.includable} screenshot(s) have no stored content and are skipped.`
                : "From your Stitch design exports."
              : `${uploads.total} upload(s) exist but carry no stored content, so nothing is included.`
        }
        pill={
          uploads.total === 0
            ? "None"
            : uploadsOk
              ? `${uploads.includable} included`
              : "Skipped"
        }
      />
      <ChecklistRow
        ok={skillsOk}
        title={
          skillsOk
            ? `${preview.skills.names.length} agent skills ready`
            : `${preview.skills.names.length} agent skills selected`
        }
        detail={
          skillsOk
            ? "Bundled with the app — included in every export, no download needed."
            : "Will be downloaded from addyosmani/agent-skills when you export. If the download fails, the pack still builds without them."
        }
        pill={skillsOk ? "Bundled" : "Download"}
      />
    </ul>
  );
}

function stepLabel(n: number, text: string) {
  return <span>{n}. {text}</span>;
}

export default function ExportPage() {
  const params = useParams<{ ideaId: string }>();
  const ideaId = params.ideaId;

  const [idea, setIdea] = useState<{
    id: string;
    projectId: string;
    title: string;
    status: string;
  } | null>(null);
  usePageTitle(idea ? `Export — ${idea.title}` : "Export");
  const [docCount, setDocCount] = useState(0);
  const [selected, setSelected] = useState<ExportToolId>("cursor");
  const [loading, setLoading] = useState(true);
  const [downloading, setDownloading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [shippedAt, setShippedAt] = useState<string | null>(null);
  const [shipBusy, setShipBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [writtenCount, setWrittenCount] = useState(0);
  const [preview, setPreview] = useState<PackPreview | null>(null);
  const [shareToken, setShareToken] = useState<string | null>(null);
  const [shareBusy, setShareBusy] = useState(false);
  const [shareError, setShareError] = useState<string | null>(null);
  const [shareCopied, setShareCopied] = useState(false);
  const [revokeConfirm, setRevokeConfirm] = useState(false);
  const [disconnectConfirm, setDisconnectConfirm] = useState(false);
  const [ghCopied, setGhCopied] = useState(false);
  const [ghCloneCopied, setGhCloneCopied] = useState(false);
  // GitHub upload — push the finished pack as a repo (one commit).
  type GhStatus = {
    connected: boolean;
    login: string | null;
    oauthConfigured: boolean;
    tokenInvalid?: boolean;
    isAdmin: boolean;
  };
  const [ghStatus, setGhStatus] = useState<GhStatus | null>(null);
  // No real session (dev-bypass visitor): the status check 401s, but the
  // section must still SHOW — with a sign-in prompt — instead of vanishing.
  const [ghNeedsSignIn, setGhNeedsSignIn] = useState(false);
  const [ghRepo, setGhRepo] = useState("");
  const [ghPrivate, setGhPrivate] = useState(true);
  const [ghPushing, setGhPushing] = useState(false);
  const [ghError, setGhError] = useState<string | null>(null);
  const [ghResult, setGhResult] = useState<{
    repoUrl: string;
    repoFullName?: string;
    commitSha: string;
    filesPushed: number;
    created: boolean;
  } | null>(null);
  const [ghNotice, setGhNotice] = useState<string | null>(null);
  // Imported GitHub repo: export goes out as a PULL REQUEST only (Task 5).
  const [importedRepo, setImportedRepo] = useState(false);
  const [ghPrBusy, setGhPrBusy] = useState(false);
  const [ghPr, setGhPr] = useState<{
    number: number;
    url: string;
    state: string;
    created: boolean;
    branch: string;
    base: string;
    added: number | null;
    updated: number | null;
    newTasks: number;
  } | null>(null);
  // showDirectoryPicker (File System Access) only exists in desktop
  // Chrome/Edge — Firefox, Safari and phone browsers don't have it, so the
  // Save to folder button is hidden there instead of failing on tap.
  const [folderSaveSupported, setFolderSaveSupported] = useState(false);

  useEffect(() => {
    setFolderSaveSupported(
      typeof window !== "undefined" && "showDirectoryPicker" in window
    );
  }, []);

  // Initialize the target tool from the user's saved preference.
  useEffect(() => {
    apiFetch("/api/me/preferences", undefined, { redirectOn401: false })
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { preferences?: { exportTool?: string } } | null) => {
        const saved = d?.preferences?.exportTool;
        if (saved && EXPORT_TOOLS.some((t) => t.id === saved)) {
          setSelected(saved as ExportToolId);
        }
      })
      .catch(() => {});
  }, []);

  function chooseTool(id: ExportToolId) {
    setSelected(id);
    setDone(false);
    setError(null);
    void apiFetch("/api/me/preferences", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ exportTool: id }),
    }).catch(() => {});
  }

  async function toggleShipped() {
    if (!idea || shipBusy) return;
    setShipBusy(true);
    try {
      const next = !shippedAt;
      const res = await apiFetch(`/api/projects/${idea.projectId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ shipped: next }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        project?: { shippedAt?: string | null };
        error?: string;
      };
      if (!res.ok) throw new Error(data.error || "Could not update shipped status.");
      setShippedAt(data.project?.shippedAt ?? (next ? new Date().toISOString() : null));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not update shipped status.");
    } finally {
      setShipBusy(false);
    }
  }

  const load = useCallback(async () => {
    try {
      const [ideaRes, docsRes, previewRes] = await Promise.all([
        apiFetch(`/api/ideas/${ideaId}`),
        apiFetch(`/api/docs?ideaId=${ideaId}`),
        apiFetch(`/api/export/preview?ideaId=${ideaId}`),
      ]);
      const [ideaData, docsData, previewData] = await Promise.all([
        ideaRes.json(),
        docsRes.json(),
        previewRes.json(),
      ]);
      if (ideaRes.ok) setIdea(ideaData.idea);
      if (ideaRes.ok && ideaData.idea?.projectId) {
        apiFetch(`/api/projects/${ideaData.idea.projectId}`, undefined, { redirectOn401: false })
          .then((r) => (r.ok ? r.json() : null))
          .then(
            (d: {
              project?: {
                shippedAt?: string | null;
                repoFullName?: string | null;
                importedAt?: string | null;
              };
            } | null) => {
              if (d?.project) {
                setShippedAt(d.project.shippedAt ?? null);
                setImportedRepo(!!d.project.importedAt);
                const existingRepo = d.project.repoFullName?.split("/").pop();
                if (existingRepo) setGhRepo(existingRepo);
              }
            }
          )
          .catch(() => {});
      }
      if (ideaRes.ok && ideaData.idea?.title) {
        // Default repo name for the GitHub push — same slug rule as the zip.
        setGhRepo(
          String(ideaData.idea.title)
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, "-")
            .replace(/^-+|-+$/g, "")
            .slice(0, 40) || "project"
        );
      }
      if (docsRes.ok) setDocCount((docsData.docs ?? []).length);
      if (previewRes.ok) setPreview(previewData);
    } catch {
      // ignore
    } finally {
      setLoading(false);
    }
  }, [ideaId]);

  useEffect(() => {
    load();
    // GitHub connection state. github/status needs a real session, so a
    // signed-out/bypass visitor gets a 401 here — that must NOT redirect
    // the whole page to /login (hence redirectOn401: false), and it must
    // NOT hide the section either: the section renders with a sign-in
    // prompt instead, so it is visible on every account, including new ones.
    apiFetch("/api/github/status", undefined, { redirectOn401: false })
      .then(async (r) => {
        if (r.status === 401) {
          setGhNeedsSignIn(true);
          return;
        }
        if (!r.ok) return;
        const d = await r.json().catch(() => null);
        if (d) {
          setGhStatus(d);
          if (d.tokenInvalid) {
            setGhError("GitHub rejected the saved token — reconnect and try again.");
          }
        }
      })
      .catch(() => {
        // ignore
      });
    // Result of the OAuth connect flow, which redirects back here.
    if (typeof window !== "undefined") {
      const q = new URLSearchParams(window.location.search);
      if (q.get("github") === "connected") {
        setGhNotice("GitHub connected.");
      } else if (q.get("github") === "error") {
        setGhError(q.get("msg") || "GitHub sign-in did not complete.");
      }
    }
  }, [load]);

  async function disconnectGh() {
    try {
      await apiFetch("/api/github/disconnect", { method: "POST" });
      setGhStatus((s) =>
        s ? { ...s, connected: false, login: null } : s
      );
      setGhResult(null);
    } catch {
      // ignore
    }
  }

  async function pushToGitHub() {
    if (!idea) return;
    setGhPushing(true);
    setGhError(null);
    setGhResult(null);
    try {
      const res = await apiFetch("/api/github/push", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ideaId,
          tool: selected,
          repo: ghRepo.trim(),
          isPrivate: ghPrivate,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "GitHub push failed.");
      setGhResult(data);
    } catch (err) {
      setGhError(err instanceof Error ? err.message : "GitHub push failed.");
    } finally {
      setGhPushing(false);
    }
  }

  async function pushPullRequest() {
    if (!idea) return;
    setGhPrBusy(true);
    setGhError(null);
    setGhPr(null);
    try {
      const res = await apiFetch("/api/github/repos/pr", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ideaId, tool: selected }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        pr?: {
          number: number;
          url: string;
          state: string;
          created: boolean;
          branch: string;
          base: string;
        };
        files?: { added?: number | null; updated?: number | null };
        tasks?: { newTasks?: number };
        error?: string;
      };
      if (!res.ok || !data?.pr) throw new Error(data.error || "Pull request export failed.");
      setGhPr({
        number: data.pr.number,
        url: data.pr.url,
        state: data.pr.state,
        created: data.pr.created,
        branch: data.pr.branch,
        base: data.pr.base,
        added: data.files?.added ?? null,
        updated: data.files?.updated ?? null,
        newTasks: data.tasks?.newTasks ?? 0,
      });
    } catch (err) {
      setGhError(err instanceof Error ? err.message : "Pull request export failed.");
    } finally {
      setGhPrBusy(false);
    }
  }

  async function download() {
    if (!idea) return;
    setDownloading(true);
    setError(null);
    setDone(false);
    try {
      const res = await apiFetch("/api/export/zip", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ideaId, tool: selected }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || "Export failed.");
      }
      const blob = await res.blob();
      const disposition = res.headers.get("Content-Disposition") ?? "";
      const match = disposition.match(/filename="([^"]+)"/);
      const filename = match?.[1] ?? "export-pack.zip";
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      a.click();
      URL.revokeObjectURL(url);
      setDone(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Export failed.");
    } finally {
      setDownloading(false);
    }
  }

  const tool = EXPORT_TOOLS.find((t) => t.id === selected)!;

  const shareUrl =
    shareToken && typeof window !== "undefined"
      ? `${window.location.origin}/share/${shareToken}`
      : null;

  async function createShare() {
    if (!idea) return;
    setShareBusy(true);
    setShareError(null);
    setShareCopied(false);
    try {
      const res = await apiFetch("/api/share", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId: idea.projectId }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Could not create the share link.");
      setShareToken(data.token);
    } catch (err) {
      setShareError(err instanceof Error ? err.message : "Could not create the share link.");
    } finally {
      setShareBusy(false);
    }
  }

  async function revokeShare() {
    if (!shareToken) return;
    setShareBusy(true);
    setShareError(null);
    try {
      const res = await apiFetch("/api/share", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: shareToken }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || "Could not revoke the share link.");
      }
      setShareToken(null);
      setShareCopied(false);
    } catch (err) {
      setShareError(err instanceof Error ? err.message : "Could not revoke the share link.");
    } finally {
      setShareBusy(false);
    }
  }

  async function copyShareLink() {
    if (!shareUrl) return;
    try {
      await navigator.clipboard.writeText(shareUrl);
      setShareCopied(true);
    } catch {
      setShareError("Copy failed — select the link and copy it manually.");
    }
  }

  async function copyGhRepoUrl() {
    if (!ghResult) return;
    try {
      await navigator.clipboard.writeText(ghResult.repoUrl);
      setGhCopied(true);
      setTimeout(() => setGhCopied(false), 2000);
    } catch {
      setGhError("Copy failed — select the link and copy it manually.");
    }
  }

  async function copyGhCloneCommand() {
    if (!ghResult) return;
    try {
      await navigator.clipboard.writeText(`git clone ${ghResult.repoUrl}.git`);
      setGhCloneCopied(true);
      setTimeout(() => setGhCloneCopied(false), 2000);
    } catch {
      setGhError("Copy failed — select the command and copy it manually.");
    }
  }

  const staleDocs = preview ? preview.docs.filter((d) => d.present && d.stale) : [];
  const consistencyBlocking = preview?.consistency
    ? preview.consistency.issues.filter((i) => i.severity === "blocking").length
    : null;
  const applicableSet = preview?.applicableKinds
    ? new Set(preview.applicableKinds)
    : null;
  const applicableTotal = applicableSet
    ? applicableSet.size
    : DOC_KINDS.length;
  const applicablePresent = preview
    ? preview.docs.filter(
        (d) => d.present && (!applicableSet || applicableSet.has(d.kind))
      ).length
    : docCount;
  const docsReady = preview
    ? applicablePresent === applicableTotal
    : docCount === DOC_KINDS.length;

  async function saveToFolder() {
    const picker = (window as unknown as {
      showDirectoryPicker?: (opts?: unknown) => Promise<FileSystemDirectoryHandle>;
    }).showDirectoryPicker;
    if (!picker) {
      setError(
        "Your browser doesn't support saving to a folder. Use Chrome/Edge, or download the ZIP instead."
      );
      return;
    }
    if (!idea) return;
    setDownloading(true);
    setError(null);
    setDone(false);
    try {
      const res = await apiFetch("/api/export/zip", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ideaId, tool: selected }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || "Export failed.");
      }
      const blob = await res.blob();
      const JSZip = (await import("jszip")).default;
      const zip = await JSZip.loadAsync(blob);

      const dir = await picker({ mode: "readwrite" });
      let written = 0;
      for (const path of Object.keys(zip.files)) {
        const entry = zip.files[path];
        if (entry.dir) continue;
        const parts = path.split("/");
        const filename = parts.pop()!;
        let target: FileSystemDirectoryHandle = dir;
        for (const part of parts) {
          target = await target.getDirectoryHandle(part, { create: true });
        }
        const fileHandle = await target.getFileHandle(filename, {
          create: true,
        });
        const writable = await fileHandle.createWritable();
        await writable.write(await entry.async("string"));
        await writable.close();
        written++;
      }
      setDone(true);
      setWrittenCount(written);
    } catch (err) {
      if (
        err instanceof DOMException &&
        (err.name === "AbortError" || err.name === "NotAllowedError")
      ) {
        // user cancelled the folder picker or denied permission
      } else {
        setError(err instanceof Error ? err.message : "Export failed.");
      }
    } finally {
      setDownloading(false);
    }
  }

  if (loading) {
    return (
      <div className="mx-auto w-full max-w-[860px] px-4 py-6 md:px-6 md:py-8">
        <LoadingState label="Loading export…" />
      </div>
    );
  }

  if (!idea) {
    return (
      <div className="mx-auto max-w-[1200px] px-4 py-16 text-center md:px-6">
        <p className="mb-4 text-muted-foreground">Idea not found.</p>
        <Link
          href="/"
          className="inline-flex items-center gap-1.5 text-sm text-primary hover:underline"
        >
          <span className="material-symbols text-[18px]">arrow_back</span>
          Back home
        </Link>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-[1200px] px-4 py-6 md:px-6 md:py-12">
      <div>
        <div className="mb-6 text-sm">
          <Link
            href={`/docs/${idea.id}`}
            className="inline-flex items-center gap-1.5 text-muted-foreground hover:text-foreground"
          >
            <span className="material-symbols text-[18px]">arrow_back</span>
            Back to Docs
          </Link>
        </div>

        <header className="mb-8">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div>
              {/* Stable page title; readiness lives in the pill and the stat row. */}
              <h1 className="font-serif text-3xl tracking-tight text-foreground md:text-4xl">
                Export build pack
              </h1>
              <p className="mt-2 text-muted-foreground">
                Pack for <span className="text-foreground">{idea.title}</span> —{" "}
                <span className="font-mono text-sm">
                  {applicablePresent}/{applicableTotal} docs
                </span>{" "}
                included
              </p>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => void toggleShipped()}
                  disabled={shipBusy}
                  className={`btn-secondary min-h-[34px] px-2.5 text-xs ${shippedAt ? "border-score-high/40 text-score-high" : ""}`}
                >
                  <span className="material-symbols text-[16px]">{shippedAt ? "task_alt" : "rocket_launch"}</span>
                  {shipBusy ? "Saving..." : shippedAt ? "Shipped - mark unshipped" : "Mark shipped"}
                </button>
                {shippedAt && (
                  <span className="font-mono text-[11px] text-muted-foreground">
                    Shipped {new Date(shippedAt).toLocaleDateString()}
                  </span>
                )}
              </div>
            </div>
            {preview && (
              <span
                className={`pill shrink-0 border ${
                  docsReady
                    ? "border-score-high/40 bg-score-high/10 text-score-high"
                    : "border-score-medium/40 bg-score-medium/10 text-score-medium"
                }`}
              >
                <span
                  className={`h-1.5 w-1.5 rounded-full ${
                    docsReady ? "bg-score-high" : "bg-score-medium"
                  }`}
                />
                {applicablePresent} of {applicableTotal} docs ready
              </span>
            )}
          </div>
        </header>

        {docCount === 0 && (
          <div className="card-paper mb-6 flex items-start gap-3 p-4">
            <span className="material-symbols text-[20px] text-score-medium">
              warning
            </span>
            <p className="text-sm text-muted-foreground">
              No documents generated yet.{" "}
              <Link
                href={`/docs/${idea.id}`}
                className="font-medium text-primary hover:underline"
              >
                Generate the docs first
              </Link>{" "}
              — the export pack is built from them.
            </p>
          </div>
        )}

        <Card className="mb-8">
          <div className="grid grid-cols-1 gap-6 sm:grid-cols-3">
            <MetricChip
              label="Documents"
              value={`${applicablePresent}/${applicableTotal}`}
              tooltip="Required documents generated for this idea."
              hint="required docs generated"
            />
            <MetricChip
              label="Target tool"
              value={tool.name}
              tooltip={tool.tagline}
              hint={tool.tagline}
            />
            <MetricChip
              label="Format"
              value=".zip"
              tooltip="The pack downloads as one zip archive."
              hint="build pack archive"
            />
          </div>
        </Card>

        <Card
          label={stepLabel(1, "Pick your AI coding tool")}
          actions={
            <p className="label-caps text-muted-foreground">
              Presets adapt system instructions &amp; scaffolding
            </p>
          }
          className="mb-6"
        >
          {/* A single choice, so it reads as a radio list rather than a grid
              of showcards. */}
          <div aria-label="AI coding tool" className="divide-y divide-border border-y border-border">
            {EXPORT_TOOLS.map((t) => {
              const active = selected === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => chooseTool(t.id)}
                  className={`flex w-full items-center gap-3 px-1 py-3 text-left transition-colors ${
                    active ? "bg-primary/5" : "hover:bg-muted/50"
                  }`}
                >
                  <span
                    className={`material-symbols text-[20px] ${
                      active ? "text-primary" : "text-muted-foreground"
                    }`}
                    aria-hidden
                  >
                    {TOOL_ICONS[t.id]}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-semibold text-foreground">
                      {t.name}
                    </span>
                    <span className="block text-xs text-muted-foreground">
                      {t.tagline}
                    </span>
                  </span>
                  <span
                    className={`material-symbols text-[20px] ${
                      active ? "text-primary" : "text-muted-foreground/40"
                    }`}
                    aria-hidden
                  >
                    {active ? "radio_button_checked" : "radio_button_unchecked"}
                  </span>
                </button>
              );
            })}
          </div>
        </Card>

        <div className="grid gap-6 lg:grid-cols-2">
          {preview && (
            <Card label={stepLabel(2, "Pack checklist")}>
              <p className="mb-2 text-sm text-muted-foreground">
                What the pack will contain. Missing docs and contradictions are
                listed below — downloading is still allowed, but the pack is
                incomplete until they are fixed.
              </p>
              <PackChecklist preview={preview} ideaId={ideaId} onRecheck={load} />
              {staleDocs.length > 0 && (
                <div className="mt-4 rounded-md border border-score-medium/40 bg-score-medium/10 p-3">
                  <p className="mb-2 flex items-center gap-1.5 text-xs font-semibold text-score-medium">
                    <span className="material-symbols text-[15px]">warning</span>
                    {staleDocs.length} doc{staleDocs.length > 1 ? "s" : ""} may
                    be outdated
                  </p>
                  <ul className="space-y-1.5">
                    {staleDocs.map((d) => (
                      <li
                        key={d.kind}
                        className="flex items-start gap-1.5 text-xs text-foreground"
                      >
                        <span className="material-symbols mt-px shrink-0 text-[14px] text-score-medium">
                          warning
                        </span>
                        <span>
                          <span className="font-medium">{d.label}</span> — May
                          be outdated — idea changed since generation
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </Card>
          )}

          <Card
            label={stepLabel(3, "Download the pack")}
            actions={
              <p className="label-caps text-muted-foreground">
                Immediate local handoff
              </p>
            }
          >
            <p className="mb-5 text-sm text-muted-foreground">
              <span className="text-foreground">{tool.name}</span>: {tool.usage}
            </p>
            <div className="flex flex-col gap-3">
              <button
                onClick={download}
                disabled={downloading || docCount === 0}
                className="btn-primary min-h-[48px] w-full"
              >
                <span className="material-symbols text-[20px]">download</span>
                {downloading ? "Building zip…" : `Download ${tool.name} pack`}
              </button>
              {folderSaveSupported && (
                <button
                  onClick={saveToFolder}
                  disabled={downloading || docCount === 0}
                  className="btn-secondary min-h-[48px] w-full"
                >
                  <span className="material-symbols text-[20px]">folder</span>
                  {downloading ? "Writing files…" : "Save to folder"}
                </button>
              )}
              {done && (
                <span className="inline-flex items-center gap-1.5 text-sm text-score-high">
                  <span className="material-symbols text-[20px]">
                    check_circle
                  </span>
                  {writtenCount > 0
                    ? `${writtenCount} files written to your folder.`
                    : "Downloaded! Unzip into your project root."}
                </span>
              )}
            </div>
            {folderSaveSupported && (
              <p className="mt-4 text-xs text-muted-foreground">
                “Save to folder” works in Chrome/Edge — pick a folder and the
                files are written there directly, no unzipping needed.
              </p>
            )}
            {!folderSaveSupported && (
              <p className="mt-4 text-xs text-muted-foreground">
                Your browser doesn&apos;t support saving to a folder. Use
                Chrome/Edge, or download the ZIP instead.
              </p>
            )}
            {error && (
              <p className="mt-3 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">
                {error}
              </p>
            )}
          </Card>
        </div>

        <Card
          label={stepLabel(4, "Share a public link")}
          actions={
            shareToken ? (
              <span className="pill border border-score-high/30 bg-score-high/10 text-score-high">
                <span className="h-1.5 w-1.5 rounded-full bg-score-high" />
                Link active
              </span>
            ) : undefined
          }
          className="mt-6"
        >
          <p className="mb-4 text-sm text-muted-foreground">
            Create a read-only public link showing the approved idea and all
            generated documents. Anyone with the link can view it — no sign-in
            needed. Revoke it any time.
          </p>
          {!shareToken ? (
            <button
              onClick={createShare}
              disabled={shareBusy}
              className="btn-secondary min-h-[48px]"
            >
              <span className="material-symbols text-[20px]">link</span>
              {shareBusy ? "Creating link…" : "Create share link"}
            </button>
          ) : (
            <div className="space-y-3">
              <div className="flex flex-col gap-2 sm:flex-row">
                <input
                  readOnly
                  value={shareUrl ?? ""}
                  onFocus={(e) => e.target.select()}
                  className="input-paper flex-1 font-mono text-xs"
                  aria-label="Public share link"
                />
                <div className="flex gap-2">
                  <button
                    onClick={copyShareLink}
                    className="btn-secondary min-h-[44px] flex-1 px-4 sm:flex-none"
                  >
                    <span className="material-symbols text-[18px]">
                      {shareCopied ? "check" : "content_copy"}
                    </span>
                    {shareCopied ? "Copied" : "Copy"}
                  </button>
                  <button
                    onClick={() => setRevokeConfirm(true)}
                    disabled={shareBusy}
                    className="btn-danger min-h-[44px] flex-1 px-4 sm:flex-none"
                  >
                    <span className="material-symbols text-[18px]">
                      link_off
                    </span>
                    {shareBusy ? "Revoking…" : "Revoke"}
                  </button>
                </div>
              </div>
              <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
                <span className="material-symbols text-[15px]">public</span>
                Public — this link works for anyone, even without an account.
              </p>
            </div>
          )}
          {shareError && (
            <p className="mt-3 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">
              {shareError}
            </p>
          )}
          {revokeConfirm && (
            <ConfirmDialog
              title="Revoke this share link?"
              message="Anyone with the link will lose access immediately. You can create a new link any time."
              confirmLabel="Revoke link"
              onConfirm={() => {
                setRevokeConfirm(false);
                void revokeShare();
              }}
              onCancel={() => setRevokeConfirm(false)}
            />
          )}
        </Card>

        {(ghStatus || ghNeedsSignIn) && (
          <Card
            label={stepLabel(5, "Export to GitHub")}
            actions={
              ghStatus?.connected && ghStatus.login ? (
                <span className="pill border border-score-high/30 bg-score-high/10 text-score-high">
                  <span className="h-1.5 w-1.5 rounded-full bg-score-high" />
                  Connected as {ghStatus.login}
                </span>
              ) : undefined
            }
            className="mt-6"
          >
            <p className="mb-4 text-sm text-muted-foreground">
              Export this pack to your GitHub as a repository — the same files
              as the zip (START_HERE.md, REPORTS.md, TASKS and all docs), in
              one commit. Repo name defaults to the project slug and private;
              toggle Public if you want it visible. Export again later to push
              a new commit to the same repo (never a duplicate).
            </p>
            {!ghStatus ? (
              <div className="space-y-3">
                <p className="rounded-md border border-score-medium/40 bg-score-medium/10 px-3 py-2 text-sm text-foreground">
                  Sign in with GitHub to export this pack to your own repo.
                </p>
                <Link
                  href="/login"
                  onClick={() => {
                    try {
                      sessionStorage.setItem("loginNext", `/export/${ideaId}`);
                    } catch {
                      /* storage blocked */
                    }
                  }}
                  className="btn-primary inline-flex min-h-[48px] items-center"
                >
                  <span className="material-symbols text-[20px]">login</span>
                  Sign in with GitHub
                </Link>
              </div>
            ) : !ghStatus.connected && !ghStatus.oauthConfigured ? (
              <p className="rounded-md border border-score-medium/40 bg-score-medium/10 px-3 py-2 text-sm text-foreground">
                {ghStatus.isAdmin ? (
                  <>
                    GitHub isn&apos;t set up yet — add the OAuth App Client
                    ID and Secret in{" "}
                    <Link href="/settings?tab=admin-system" className="underline">
                      Settings → Admin → System vault
                    </Link>{" "}
                    first, then connect here.
                  </>
                ) : (
                  <>
                    GitHub isn&apos;t set up yet — the admin needs to add
                    the OAuth App Client ID and Secret in Settings first,
                    then anyone can connect here.
                  </>
                )}
              </p>
            ) : !ghStatus.connected ? (
              <button
                onClick={() => {
                  window.location.href = `/api/github/auth?returnTo=${encodeURIComponent(`/export/${ideaId}`)}`;
                }}
                className="btn-primary min-h-[48px]"
              >
                <span className="material-symbols text-[20px]">link</span>
                Reconnect GitHub
              </button>
            ) : importedRepo ? (
              <div className="space-y-3">
                <p className="text-sm leading-relaxed text-muted-foreground">
                  This project was imported from an existing repo, so changes go out as a{" "}
                  <strong className="font-medium text-foreground">pull request</strong> on a branch
                  (<span className="font-mono text-xs">thetool/docs-…</span>). Your default branch is
                  never touched — review the diff and merge on GitHub when you&apos;re happy.
                </p>
                <p className="text-xs leading-relaxed text-muted-foreground">
                  The PR adds <span className="font-mono">docs/</span>,{" "}
                  <span className="font-mono">START_HERE.md</span>, one appended{" "}
                  <span className="font-mono">REPORTS.md</span> entry, and{" "}
                  <span className="font-mono">docs/TASKS.md</span> with your existing checked tasks
                  kept and the new scope appended as the next phase.
                </p>
                <button
                  onClick={() => void pushPullRequest()}
                  disabled={ghPrBusy || docCount === 0}
                  className="btn-primary min-h-[48px]"
                >
                  <span className="material-symbols text-[20px]">merge</span>
                  {ghPrBusy ? "Opening pull request…" : "Export as Pull Request"}
                </button>
                {docCount === 0 && (
                  <p className="text-xs text-muted-foreground">
                    Generate the docs first (Docs page) — the PR carries the pack.
                  </p>
                )}
                {ghPr && (
                  <div className="space-y-2 rounded-md border border-score-high/30 bg-score-high/10 px-3 py-3">
                    <p className="flex flex-wrap items-center gap-1.5 text-sm text-score-high">
                      <span className="material-symbols text-[18px]">check_circle</span>
                      <span>
                        PR #{ghPr.number} {ghPr.created ? "opened" : "updated"} on{" "}
                        <span className="font-mono text-xs">{ghPr.branch}</span>
                        {ghPr.newTasks > 0 ? ` · ${ghPr.newTasks} new task(s) appended` : ""}
                        {ghPr.added != null && ghPr.updated != null
                          ? ` · ${ghPr.added} new / ${ghPr.updated} updated file(s)`
                          : ""}
                      </span>
                    </p>
                    <p className="text-xs text-muted-foreground">
                      Base branch <span className="font-mono">{ghPr.base}</span> is untouched until
                      you merge.
                    </p>
                    <div className="flex flex-wrap items-center gap-2">
                      <a
                        href={ghPr.url}
                        target="_blank"
                        rel="noreferrer"
                        className="btn-secondary inline-flex min-h-[38px] items-center"
                      >
                        <span className="material-symbols text-[18px]">open_in_new</span>
                        Review pull request
                      </a>
                      <span className="truncate font-mono text-[11px] text-muted-foreground">
                        {ghPr.url}
                      </span>
                    </div>
                  </div>
                )}
              </div>
            ) : (
              <div className="space-y-3">
                <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
                  <label className="flex-1">
                    <span className="label-caps text-muted-foreground">
                      Repository name (project slug)
                    </span>
                    <input
                      value={ghRepo}
                      onChange={(e) => setGhRepo(e.target.value)}
                      className="input-paper mt-1 w-full font-mono text-sm"
                      aria-label="Repository name"
                    />
                  </label>
                  <label className="inline-flex min-h-[44px] cursor-pointer items-center gap-2 text-sm text-foreground">
                    <input
                      type="checkbox"
                      checked={ghPrivate}
                      onChange={(e) => setGhPrivate(e.target.checked)}
                      className="h-4 w-4"
                    />
                    Private
                  </label>
                </div>
                <div className="flex flex-wrap gap-2">
                  <button
                    onClick={pushToGitHub}
                    disabled={ghPushing || docCount === 0 || !ghRepo.trim()}
                    className="btn-primary min-h-[48px]"
                  >
                    <span className="material-symbols text-[20px]">upload</span>
                    {ghPushing ? "Exporting to GitHub…" : "Export to GitHub"}
                  </button>
                  {ghStatus.isAdmin && (
                    <button
                      onClick={() => setDisconnectConfirm(true)}
                      disabled={ghPushing}
                      className="btn-danger min-h-[48px] px-4"
                    >
                      Disconnect
                    </button>
                  )}
                </div>
                {ghResult && (
                  <div className="space-y-3 rounded-md border border-score-high/30 bg-score-high/10 px-3 py-3">
                    <p className="flex flex-wrap items-center gap-1.5 text-sm text-score-high">
                      <span className="material-symbols text-[18px]">
                        check_circle
                      </span>
                      <span>
                        {ghResult.created ? "Created repo" : "Updated repo"} —{" "}
                        {ghResult.filesPushed} files pushed — commit{" "}
                        <span className="font-mono text-xs">
                          {ghResult.commitSha.slice(0, 7)}
                        </span>
                      </span>
                    </p>
                    <div className="space-y-1.5">
                      <p className="label-caps text-muted-foreground">
                        Repository URL
                      </p>
                      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                        <p
                          className="flex-1 select-all break-all font-mono text-xs text-foreground"
                          aria-label="GitHub repository URL"
                        >
                          {ghResult.repoUrl}
                        </p>
                        <div className="flex gap-2">
                          <button
                            type="button"
                            onClick={copyGhRepoUrl}
                            className="btn-secondary min-h-[44px] flex-1 px-4 sm:flex-none"
                          >
                            <span className="material-symbols text-[18px]">
                              {ghCopied ? "check" : "content_copy"}
                            </span>
                            {ghCopied ? "Copied" : "Copy repo link"}
                          </button>
                          <a
                            href={ghResult.repoUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="btn-ghost min-h-[44px] flex-1 px-4 sm:flex-none"
                          >
                            Open on GitHub
                          </a>
                        </div>
                      </div>
                    </div>
                    <div className="space-y-1.5">
                      <p className="label-caps text-muted-foreground">
                        Clone command
                      </p>
                      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                        <code className="flex-1 select-all break-all rounded-md border border-border bg-background px-3 py-2 font-mono text-xs text-foreground">
                          {`git clone ${ghResult.repoUrl}.git`}
                        </code>
                        <button
                          type="button"
                          onClick={copyGhCloneCommand}
                          className="btn-secondary min-h-[44px] flex-1 px-4 sm:flex-none"
                        >
                          <span className="material-symbols text-[18px]">
                            {ghCloneCopied ? "check" : "content_copy"}
                          </span>
                          {ghCloneCopied ? "Copied" : "Copy clone command"}
                        </button>
                      </div>
                    </div>
                  </div>
                )}
                {disconnectConfirm && (
                  <ConfirmDialog
                    title="Disconnect GitHub?"
                    message="This disconnects your GitHub account. Pushes will stop working until you reconnect it."
                    confirmLabel="Disconnect"
                    onConfirm={() => {
                      setDisconnectConfirm(false);
                      void disconnectGh();
                    }}
                    onCancel={() => setDisconnectConfirm(false)}
                  />
                )}
              </div>
            )}
            {ghNotice && (
              <p className="mt-3 rounded-md border border-score-high/30 bg-score-high/10 px-3 py-2 text-sm text-score-high">
                {ghNotice}
              </p>
            )}
            {ghError && (
              <p className="mt-3 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">
                {ghError}
              </p>
            )}
          </Card>
        )}

        <div className="mt-10 flex flex-col gap-3 border-t border-border pt-6 sm:flex-row sm:items-center sm:justify-between">
          <Link
            href={`/docs/${ideaId}`}
            className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"
          >
            <span className="material-symbols text-[18px]">arrow_back</span>
            Back to Docs
          </Link>
          <div className="flex flex-col gap-3 sm:flex-row">
            <Link
              href="/history"
              className="btn-secondary min-h-[44px] w-full sm:w-auto"
            >
              <span className="material-symbols text-[18px]">history</span>
              View in Project History
            </Link>
            <Link
              href="/"
              className="btn-primary min-h-[44px] w-full sm:w-auto"
            >
              Restart with New Opportunity
              <span className="material-symbols text-[18px]">arrow_forward</span>
            </Link>
          </div>
        </div>
      </div>
    </div>
  );
}
