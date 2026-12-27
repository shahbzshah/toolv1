"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import {
  apiFetch,
  consumeSavedState,
  locationKey,
  readJson,
} from "@/lib/api";
import { useEscapeClose } from "@/lib/shortcuts";
import { useFocusTrap } from "@/lib/useFocusTrap";
import { usePageTitle } from "@/lib/usePageTitle";
import QuotaIndicator from "@/components/QuotaIndicator";
import ConfirmDialog from "@/components/ConfirmDialog";
import ScoutMarkdown from "@/components/scout/ScoutMarkdown";
import TrendDemandPanel from "@/components/TrendDemandPanel";
import { timeAgo } from "@/lib/hunter/ui";
import { MIN_BRIEF_FEATURES } from "@/lib/scout/review-brief";
import { Card, EmptyState, Expander, Modal, Spinner, toast } from "@/components/ui";
import { PIPELINE_STEPS } from "@/components/ui/stepper";

type ChatMessage = {
  role: "user" | "assistant";
  content: string;
  createdAt?: string | null;
};

type IdeaSnapshot = {
  id: string;
  title: string;
  pitch: string;
  features: string[];
  targetAudience: string;
  monetization: string | null;
  /** ISO timestamp of the last idea change — drives the version badge. */
  updatedAt?: string | null;
};

function fmtTime(iso?: string | null): string {
  if (!iso) return "";
  try {
    return new Date(iso).toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return "";
  }
}

const STARTER_PROMPTS = [
  "Summarize the idea so far",
  "Challenge my assumptions",
  "Suggest 3 monetization models",
  "What would you cut?",
  "Who is this NOT for?",
];

// Stage pill derives from the shared pipeline list so it can never drift
// from the header stepper (AppHeader reads the same constant).
const REFINE_STAGE = PIPELINE_STEPS.indexOf("Refine") + 1;

type Decision = {
  createdAt?: string | null;
  keys: string[];
  /** Human summary of what changed ("Target audience → …"). */
  summary?: string | null;
};

/**
 * Strip leftover ```brief / ```update directive fences from an assistant
 * message before rendering — the server strips them, but older saved
 * messages (or a malformed block) may still carry raw fence markers.
 */
function stripDirectives(text: string): string {
  return String(text ?? "")
    .replace(/```[ \t]*(?:brief|update)\b[\s\S]*?(?:```|$)/gi, "")
    .replace(/~~~[ \t]*(?:brief|update)\b[\s\S]*?(?:~~~|$)/gi, "")
    .trim();
}

/**
 * Normalise the persisted decisions log (Project.decisions, a JSON array
 * string) into Decision rows. Anything malformed is dropped — a corrupt log
 * must never break the page.
 */
function parseDecisions(raw: unknown): Decision[] {
  if (typeof raw !== "string" || !raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((d) => d && typeof d === "object")
      .map((d) => ({
        createdAt: typeof d.createdAt === "string" ? d.createdAt : null,
        keys: Array.isArray(d.keys) ? d.keys.map(String) : [],
        summary: typeof d.summary === "string" ? d.summary : null,
      }));
  } catch {
    return [];
  }
}

// IdeaVersion rows from GET /api/ideas/[id]/versions (list view).
type IdeaVersionRow = {
  id: string;
  title: string;
  note: string | null;
  createdAt: string;
  /** JSON feature list snapshot (used for the original-scope baseline). */
  features?: string | null;
};

// Decisions are built from each chat POST response's `appliedUpdates` —
// the server strips ```update blocks before persisting, so persisted
// messages can no longer be parsed for them.

function conversationMarkdown(msgs: ChatMessage[], ideaTitle?: string): string {
  const header = ideaTitle
    ? `# Refine conversation — ${ideaTitle}\n`
    : `# Refine conversation\n`;
  const turns = msgs
    .map(
      (m) =>
        `## ${m.role === "user" ? "You" : "Editorial Analyst"}\n\n${m.content.trim()}`
    )
    .join("\n\n---\n\n");
  return `${header}\n${turns}\n`;
}

export default function RefinePage({
  params,
}: {
  params: { projectId: string; ideaId: string };
}) {
  const { projectId, ideaId } = params;

  const [idea, setIdea] = useState<IdeaSnapshot | null>(null);
  usePageTitle(idea ? `Refine — ${idea.title}` : "Refine");
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  // M16: draft failures render inline (above the input) and never wipe the
  // workspace.
  const [draftError, setDraftError] = useState("");
  const [briefUpdatedAt, setBriefUpdatedAt] = useState<string | null>(null);
  const [briefContent, setBriefContent] = useState<string | null>(null);
  // True once the initial docs fetch settled — keeps the header from flashing
  // "Brief not saved yet" before a saved brief has had a chance to load.
  const [briefLoaded, setBriefLoaded] = useState(false);
  const [briefSaving, setBriefSaving] = useState(false);
  const [saveContinueBusy, setSaveContinueBusy] = useState(false);
  const [analysisText, setAnalysisText] = useState<string | null>(null);
  const [ideaJustUpdated, setIdeaJustUpdated] = useState(false);
  const [showFullIdea, setShowFullIdea] = useState(false);
  const [drafting, setDrafting] = useState(false);
  const [modelName, setModelName] = useState("");
  const [editingPitch, setEditingPitch] = useState(false);
  const [pitchDraft, setPitchDraft] = useState("");
  const [pitchSaving, setPitchSaving] = useState(false);
  const [pitchError, setPitchError] = useState("");
  const [decisionsOpen, setDecisionsOpen] = useState(true);
  // M21-client: the decisions log, built from each chat POST response's
  // `appliedUpdates` instead of parsing persisted messages.
  const [decisions, setDecisions] = useState<Decision[]>([]);
  // Item 8: the log is persisted to the project (PATCH /api/projects/[id])
  // and restored on load. decisionsRestored flips true only once a load
  // completed — before that, the persist effect below must not fire.
  const decisionsRestored = useRef(false);
  // Item 8: last decision list written to the project; the persist effect
  // skips writes that would send identical JSON back (e.g. right after a
  // restore).
  const lastPersistedDecisions = useRef("");
  // Item 7: retry for failed AI messages — the index of the failed
  // assistant bubble and the user text to resend.
  const [failedAt, setFailedAt] = useState<number | null>(null);
  const [failedText, setFailedText] = useState<string | null>(null);
  // History (IdeaVersion snapshots): collapsible panel in the Living Idea
  // side panel. Versions load lazily on first open.
  const [versionsOpen, setVersionsOpen] = useState(false);
  const [versions, setVersions] = useState<IdeaVersionRow[] | null>(null);
  const [versionsLoading, setVersionsLoading] = useState(false);
  const [versionsError, setVersionsError] = useState("");
  const [restoringId, setRestoringId] = useState<string | null>(null);
  // Earliest History snapshot's feature list — the scope the idea started
  // with, before any AI update. Offered as a one-click restore when the
  // current list grew past it.
  const [baselineScope, setBaselineScope] = useState<string[] | null>(null);
  const [restoringScope, setRestoringScope] = useState(false);
  // Chat lives in a floating overlay opened from a compact search-style
  // bar; the page column shows a latest-exchange preview instead.
  const [chatOpen, setChatOpen] = useState(false);
  const chatPanelRef = useRef<HTMLElement | null>(null);
  useFocusTrap(chatOpen, chatPanelRef, () => setChatOpen(false));
  // Version id awaiting confirmation (replaces window.confirm).
  const [confirmRestoreId, setConfirmRestoreId] = useState<string | null>(null);
  const versionsLoadedRef = useRef(false);
  // Snapshot count from GET /api/ideas/[id]/versions — each IdeaVersion row
  // is the state BEFORE a change, so the idea is at version count + 1.
  const [versionCount, setVersionCount] = useState<number | null>(null);
  // Item 9: project-wide AI token usage, shown muted in the header.
  const [tokensUsed, setTokensUsed] = useState<string | null>(null);
  const bottomRef = useRef<HTMLDivElement>(null);
  // M8: localStorage key for the autosaved draft input. Scoped per idea so a
  // draft typed on one idea never appears on another in the same project.
  const DRAFT_KEY = `refine-draft:${projectId}:${ideaId}`;
  // State snapshot restored after a login redirect (session expired mid-work).
  const savedStateRef = useRef<{
    messages?: ChatMessage[];
    draft?: string;
  } | null>(null);

  async function copyConversation() {
    const md = conversationMarkdown(messages, idea?.title);
    try {
      await navigator.clipboard.writeText(md);
    } catch {
      // Fallback for clipboard-restricted contexts.
      const ta = document.createElement("textarea");
      ta.value = md;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      document.body.removeChild(ta);
    }
    toast("Conversation copied as markdown", "success");
  }

  const loadIdea = useCallback(async () => {
    if (!ideaId) {
      setError("No idea selected.");
      return;
    }
    // E3: the idea, docs, chat-history, project, and snapshot-count fetches
    // are independent - fire them together instead of sequentially.
    const [ideaRes, docsRes, chatRes, projectRes, versionsRes] =
      await Promise.allSettled([
        apiFetch(`/api/ideas/${ideaId}`),
        apiFetch(`/api/docs?ideaId=${ideaId}`),
        apiFetch(`/api/refine/chat?projectId=${projectId}&ideaId=${ideaId}`),
        apiFetch(`/api/projects/${projectId}`),
        apiFetch(`/api/ideas/${ideaId}/versions`),
      ]);
    if (
      ideaRes.status !== "fulfilled" ||
      docsRes.status !== "fulfilled" ||
      chatRes.status !== "fulfilled"
    ) {
      setError("Could not load the idea.");
      return;
    }
    const ideaResponse = ideaRes.value;
    const docsResponse = docsRes.value;
    const chatResponse = chatRes.value;
    // apiFetch redirects to /loginnext=… on 401; the guards below stop
    // further work.
    if (
      ideaResponse.status === 401 ||
      docsResponse.status === 401 ||
      chatResponse.status === 401
    ) {
      return;
    }
    if (!ideaResponse.ok) {
      setError("Idea not found.");
      return;
    }
    // Item 8: restore the persisted decisions log (Project.decisions is a JSON
    // array string — PATCH /api/projects/[id] validates the same shape).
    // Best-effort: if the project read fails, decisionsRestored stays false
    // so the persist effect below can never overwrite the server log with [].
    if (projectRes.status === "fulfilled" && projectRes.value.ok) {
      const pd = (await readJson(projectRes.value)) ?? {};
      const restored = parseDecisions(pd?.project?.decisions);
      lastPersistedDecisions.current = JSON.stringify(restored);
      setDecisions((prev) => (prev.length > 0 ? prev : restored));
      decisionsRestored.current = true;
    }
    // Version badge: count IdeaVersion snapshots without opening History.
    // Also remember the EARLIEST snapshot's feature list (the scope the idea
    // started with) so drift can be restored.
    if (versionsRes.status === "fulfilled" && versionsRes.value.ok) {
      const vd = (await readJson(versionsRes.value)) ?? {};
      if (Array.isArray(vd.versions)) {
        setVersionCount(vd.versions.length);
        const earliest = vd.versions[vd.versions.length - 1];
        let base: unknown = [];
        try {
          base = JSON.parse(earliest?.features ?? "[]");
        } catch {
          base = [];
        }
        const baseList = Array.isArray(base)
          ? base.map((x) => String(x ?? "").trim()).filter(Boolean)
          : [];
        setBaselineScope(baseList.length > 0 ? baseList : null);
      }
    }
    let data: any;
    try {
      data = await ideaResponse.json();
    } catch {
      setError("Could not load the idea.");
      return;
    }
    let features: string[] = [];
    try {
      features = JSON.parse(data.idea.features ?? "[]");
    } catch {
      // ignore
    }
    setIdea({ ...data.idea, features });
    if (data.idea.project?.preferences) {
      setAnalysisText(data.idea.project.preferences);
    }

    // Check for an existing saved brief.
    try {
      const dd = await docsResponse.json();
      const brief = (dd.docs ?? []).find((x: any) => x.kind === "REFINED_BRIEF");
      if (brief) {
        setBriefUpdatedAt(brief.updatedAt);
        setBriefContent(brief.content);
      }
    } catch {
      // ignore
    }
    setBriefLoaded(true);

    // Restore a conversation snapshot from a login redirect first —
    // it is newer than the DB history.
    const saved = savedStateRef.current;
    if (saved?.messages?.length) {
      setMessages(saved.messages);
      savedStateRef.current = null;
      return;
    }

    // Restore saved conversation; a refresh no longer loses anything.
    try {
      const hd = await chatResponse.json();
      if (Array.isArray(hd.messages) && hd.messages.length > 0) {
        setMessages(hd.messages);
        return;
      }
    } catch {
      // fall through to greeting
    }
    setMessages([
      {
        role: "assistant",
        content: `I've read the full analysis on “${data.idea.title}”. What do you want to dig into first — features, scope, audience, or how to beat the competition?`,
      },
    ]);
  }, [ideaId, projectId]);

  // Item 9 follow-up: the header token counter must move after each exchange,
  // not only on reload — re-read the project total after every AI call.
  const refreshTokens = useCallback(() => {
    // Let the header quota pill know usage changed (it listens for this).
    try {
      window.dispatchEvent(new Event("tt:ai-usage"));
    } catch {
      /* non-browser */
    }
    apiFetch(`/api/usage?projectId=${projectId}`)
      .then(async (r) => {
        if (!r.ok) return;
        const d = await readJson(r);
        // A project with no AI usage logged yet counts 0 — showing "0 tokens
        // used" next to a moving daily quota just reads like a bug.
        const meaningful =
          d &&
          typeof d.display === "string" &&
          (typeof d.tokens !== "number" || d.tokens > 0);
        setTokensUsed(meaningful ? d.display : null);
      })
      .catch(() => {
        // advisory — ignore
      });
  }, [projectId]);

  /**
   * Append the decisions from one chat response to the log. Per-field
   * `decisions` entries (with human summaries of what changed) are preferred;
   * older responses only carried the changed field names in `appliedUpdates`.
   */
  function appendDecisions(data: any) {
    const now = new Date().toISOString();
    if (Array.isArray(data?.decisions) && data.decisions.length > 0) {
      setDecisions((prev) => [
        ...prev,
        ...data.decisions
          .filter((d: any) => d && typeof d.key === "string")
          .map((d: any) => ({
            createdAt: now,
            keys: [String(d.key)],
            summary: typeof d.summary === "string" ? d.summary : null,
          })),
      ]);
      return;
    }
    if (Array.isArray(data?.appliedUpdates) && data.appliedUpdates.length > 0) {
      setDecisions((prev) => [
        ...prev,
        { createdAt: now, keys: data.appliedUpdates.map(String) },
      ]);
    }
  }

  useEffect(() => {
    // Pull any snapshot saved before a login redirect and restore the draft.
    const saved = consumeSavedState(locationKey()) as {
      messages?: ChatMessage[];
      draft?: string;
    } | null;
    if (saved?.draft) setInput(saved.draft);
    if (saved?.messages?.length) savedStateRef.current = saved;
    loadIdea();
    // Item 9: project-wide AI token usage (advisory — the page works without it).
    refreshTokens();
  }, [loadIdea, projectId, refreshTokens]);

  // M8: restore an autosaved draft from before a refresh or navigation.
  // The login-redirect snapshot above is newer and wins if both exist.
  useEffect(() => {
    try {
      let autosaved = localStorage.getItem(DRAFT_KEY);
      // Drafts used to be keyed by project only — adopt the legacy key once
      // so an in-progress draft survives the per-idea key change.
      if (!autosaved) {
        const legacy = localStorage.getItem(`refine-draft:${projectId}`);
        if (legacy) {
          autosaved = legacy;
          localStorage.setItem(DRAFT_KEY, legacy);
          localStorage.removeItem(`refine-draft:${projectId}`);
        }
      }
      if (autosaved) setInput((prev) => prev || autosaved);
    } catch {
      // storage blocked — nothing to restore
    }
    // DRAFT_KEY is derived from the route params; it never changes mid-page.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // M8: autosave the draft input ~1s after the user stops typing.
  useEffect(() => {
    const t = setTimeout(() => {
      try {
        if (input.trim()) localStorage.setItem(DRAFT_KEY, input);
        else localStorage.removeItem(DRAFT_KEY);
      } catch {
        // storage blocked — the draft just won't survive a refresh
      }
    }, 1000);
    return () => clearTimeout(t);
  }, [input, DRAFT_KEY]);

  // M8: warn before leaving with unsaved draft input.
  useEffect(() => {
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (input.trim()) {
        e.preventDefault();
        // Chrome requires returnValue to be set for the dialog.
        e.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [input]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages]);

  // Esc closes the full-idea reader.
  useEscapeClose(() => setShowFullIdea(false));

  // Item 8: persist the decisions log to the project (debounced, best-effort
  // — the panel still works in-memory if the write fails). Never fires
  // before the initial restore completes, and skips identical writes.
  useEffect(() => {
    if (!decisionsRestored.current) return;
    const json = JSON.stringify(decisions);
    if (json === lastPersistedDecisions.current) return;
    lastPersistedDecisions.current = json;
    const t = setTimeout(() => {
      apiFetch(`/api/projects/${projectId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ decisions: json }),
      }).catch(() => {
        // best-effort only
      });
    }, 800);
    return () => clearTimeout(t);
  }, [decisions, projectId]);

  async function send(e?: React.FormEvent, overrideText?: string) {
    if (e) e.preventDefault();
    const text = (overrideText ?? input).trim();
    if (!text || sending || !ideaId) return;
    setInput("");
    // The draft is now a sent message — drop the autosave.
    try {
      localStorage.removeItem(DRAFT_KEY);
    } catch {
      // ignore
    }
    setSending(true);
    const now = new Date().toISOString();
    const next = [...messages, { role: "user" as const, content: text, createdAt: now }];
    setMessages(next);
    try {
      const res = await apiFetch(
        "/api/refine/chat",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ projectId, ideaId, message: text }),
        },
        // If the session expired, apiFetch snapshots this so login restores it.
        { snapshot: { messages: next, draft: "" } }
      );
      if (res.status === 401) return; // redirect already fired
      const data = (await readJson(res)) ?? {};
      if (!res.ok) {
        setMessages([
          ...next,
          { role: "assistant", content: data.error ?? "Something went wrong. Try again.", createdAt: new Date().toISOString() },
        ]);
        // Item 7: mark the failed bubble so it gets a Retry button.
        setFailedAt(next.length);
        setFailedText(text);
        return;
      }
      if (data.model) setModelName(String(data.model).split("/").pop() ?? "");
      setMessages([...next, { role: "assistant", content: data.reply, createdAt: new Date().toISOString() }]);
      // Item 7: the retry target is resolved — clear it.
      setFailedAt(null);
      setFailedText(null);
      if (data.idea) {
        setIdea({
          ...data.idea,
          updatedAt: data.idea.updatedAt ?? new Date().toISOString(),
        });
        // A snapshot was written before the change — count it so the version
        // badge moves without waiting for History to reload.
        if (data.versionCreated) {
          setVersionCount((c) => (c == null ? c : c + 1));
        }
        // Flash the panel so the user sees the edit land live.
        setIdeaJustUpdated(true);
        toast("Idea updated from your chat", "success");
        setTimeout(() => setIdeaJustUpdated(false), 2500);
        // The AI update created a new snapshot — refresh history if open.
        if (versionsLoadedRef.current) loadVersions();
      }
      if (data.briefSaved) {
        // Use the DB timestamp the server returned — the client clock drifted
        // a couple of seconds vs the stored doc.updatedAt on reload.
        setBriefUpdatedAt(
          typeof data.briefUpdatedAt === "string"
            ? data.briefUpdatedAt
            : new Date().toISOString()
        );
        // Keep the brief panel in sync with what the server just saved —
        // previously only the timestamp moved and the text stayed stale.
        if (typeof data.brief === "string") setBriefContent(data.brief);
      }
      // M21-client: build the decisions log from the response (per-field
      // `decisions` with what changed; older responses only had field names).
      appendDecisions(data);
      // Item 9 follow-up: the token counter moves with every exchange.
      refreshTokens();
    } catch {
      setMessages([
        ...next,
        { role: "assistant", content: "Something went wrong. Try again.", createdAt: new Date().toISOString() },
      ]);
      // Item 7: mark the failed bubble so it gets a Retry button.
      setFailedAt(next.length);
      setFailedText(text);
    } finally {
      setSending(false);
    }
  }

  // Item 7: drop the failed bubble and re-send the last user message
  // through the normal send() path.
  async function retryFailed() {
    const text = failedText;
    if (!text || sending) return;
    setMessages((prev) =>
      failedAt == null ? prev : prev.filter((_, idx) => idx !== failedAt)
    );
    setFailedAt(null);
    setFailedText(null);
    await send(undefined, text);
  }

  /** Save the deterministic server-built brief (idea fields → REFINED_BRIEF). */
  async function saveDeterministicBrief() {
    if ((idea?.features.length ?? 0) < MIN_BRIEF_FEATURES) {
      throw new Error(
        `Add at least ${MIN_BRIEF_FEATURES} concrete MVP features before saving the brief — use “Draft idea from analysis” or discuss them in chat.`
      );
    }
    const res = await apiFetch("/api/refine/save-brief", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ projectId, ideaId }),
    });
    if (res.status === 401) return null; // redirect already fired
    const data = (await readJson(res)) as {
      brief?: string;
      updatedAt?: string;
      designUrl?: string;
      error?: string;
    } | null;
    if (!res.ok) throw new Error(data?.error || "Could not save the brief.");
    if (data?.brief) setBriefContent(data.brief);
    if (data?.updatedAt) setBriefUpdatedAt(data.updatedAt);
    setDecisions((prev) => [
      ...prev,
      {
        createdAt: data?.updatedAt ?? new Date().toISOString(),
        keys: ["brief"],
        summary: "Refined brief saved",
      },
    ]);
    return data;
  }

  /**
   * Save / update the Refined Brief. Talks to the chat endpoint directly
   * instead of going through send(): saving must never touch the conversation
   * UI (it used to re-open the closed chat dialog). Falls back to the
   * deterministic brief if the model doesn't return a brief block.
   */
  async function saveBrief() {
    if (!ideaId || briefSaving) return;
    if ((idea?.features.length ?? 0) < MIN_BRIEF_FEATURES) {
      setError(
        `Add at least ${MIN_BRIEF_FEATURES} concrete MVP features before saving the brief — use “Draft idea from analysis” or discuss them in chat.`
      );
      return;
    }
    setBriefSaving(true);
    setError("");
    try {
      const prompt =
        "Save the refined brief now — write the complete file with everything we've decided.";
      const res = await apiFetch("/api/refine/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId, ideaId, message: prompt }),
      });
      if (res.status === 401) return; // redirect already fired
      const data = (await readJson(res)) ?? {};
      if (!res.ok) throw new Error(data.error || "Could not save the brief.");
      // Mirror the persisted exchange in the visible conversation (the
      // server already saved both sides) without opening any dialog.
      if (typeof data.reply === "string") {
        const now = new Date().toISOString();
        setMessages((prev) => [
          ...prev,
          { role: "user", content: prompt, createdAt: now },
          { role: "assistant", content: data.reply, createdAt: now },
        ]);
      }
      if (data.model) setModelName(String(data.model).split("/").pop() ?? "");
      if (data.idea) {
        setIdea({
          ...data.idea,
          updatedAt: data.idea.updatedAt ?? new Date().toISOString(),
        });
        if (data.versionCreated) setVersionCount((c) => (c == null ? c : c + 1));
        if (versionsLoadedRef.current) loadVersions();
      }
      appendDecisions(data);
      refreshTokens();
      if (data.briefSaved) {
        if (typeof data.brief === "string") setBriefContent(data.brief);
        setBriefUpdatedAt(
          typeof data.briefUpdatedAt === "string"
            ? data.briefUpdatedAt
            : new Date().toISOString()
        );
        setDecisions((prev) => [
          ...prev,
          {
            createdAt:
              typeof data.briefUpdatedAt === "string"
                ? data.briefUpdatedAt
                : new Date().toISOString(),
            keys: ["brief"],
            summary: "Refined brief saved",
          },
        ]);
        toast("Refined brief saved", "success");
        return;
      }
      // The model answered without a brief block — save the deterministic
      // brief so the button always saves something.
      await saveDeterministicBrief();
      toast("Refined brief saved", "success");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save the brief.");
    } finally {
      setBriefSaving(false);
    }
  }

  /** Save a deterministic brief, approve the idea, and open Design (which
   * generates the Stitch prompt). No chat round-trip required. */
  async function saveBriefAndContinue() {
    if (!ideaId || saveContinueBusy) return;
    if ((idea?.features.length ?? 0) < MIN_BRIEF_FEATURES) {
      setError(
        `Add at least ${MIN_BRIEF_FEATURES} concrete MVP features before saving the brief — use “Draft idea from analysis” or discuss them in chat.`
      );
      return;
    }
    setSaveContinueBusy(true);
    setError("");
    try {
      const data = await saveDeterministicBrief();
      if (!data) return; // 401 redirect
      toast("Brief saved — opening Design to generate your prompt.", "success");
      window.location.href = data.designUrl || `/stitch/${projectId}/${ideaId}`;
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save the brief.");
      setSaveContinueBusy(false);
    }
  }

  /** Direct pitch edit — the pitch is otherwise only changeable through the
   * AI chat, so a typo is unfixable while the AI is down. Uses the pitch
   * branch of PATCH /api/ideas/[id], which snapshots the old version first. */
  async function savePitch() {
    if (!ideaId || !pitchDraft.trim() || pitchSaving) return;
    setPitchSaving(true);
    setPitchError("");
    try {
      const res = await apiFetch(`/api/ideas/${ideaId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pitch: pitchDraft.trim() }),
      });
      if (res.status === 401) return; // redirect already fired
      const data = (await readJson(res)) ?? {};
      if (!res.ok) throw new Error(data.error || "Could not save the pitch.");
      const pitchChanged = data.idea.pitch !== idea?.pitch;
      setIdea((prev) =>
        prev
          ? {
              ...prev,
              pitch: data.idea.pitch,
              updatedAt: data.idea.updatedAt ?? new Date().toISOString(),
            }
          : prev
      );
      setEditingPitch(false);
      // The pitch branch snapshots a version only when the pitch changed —
      // keep the version badge and History in sync.
      if (pitchChanged) setVersionCount((c) => (c == null ? c : c + 1));
      if (versionsLoadedRef.current) loadVersions();
    } catch (err) {
      setPitchError(err instanceof Error ? err.message : "Could not save the pitch.");
    } finally {
      setPitchSaving(false);
    }
  }

  async function draftFromAnalysis() {
    if (!ideaId || drafting) return;
    setDrafting(true);
    setDraftError("");
    try {
      const res = await apiFetch(
        "/api/refine/draft",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ projectId, ideaId }),
        },
        { snapshot: { messages, draft: input } }
      );
      if (res.status === 401) return; // redirect already fired
      const data = (await readJson(res)) ?? {};
      if (!res.ok) throw new Error(data.error || "Draft failed.");
      setIdea({
        ...data.idea,
        updatedAt: data.idea.updatedAt ?? new Date().toISOString(),
      });
      setMessages((prev) => [
        ...prev,
        { role: "assistant", content: data.summary, createdAt: new Date().toISOString() },
      ]);
      refreshTokens();
    } catch (err) {
      setDraftError(err instanceof Error ? err.message : "Draft failed.");
    } finally {
      setDrafting(false);
    }
  }

  // History: fetch IdeaVersion snapshots (newest first), lazily on first
  // open of the panel.
  async function loadVersions() {
    if (!ideaId || versionsLoading) return;
    setVersionsLoading(true);
    setVersionsError("");
    try {
      const res = await apiFetch(`/api/ideas/${ideaId}/versions`);
      if (res.status === 401) return; // redirect already fired
      const data = (await readJson(res)) ?? {};
      if (!res.ok) throw new Error(data.error || "Could not load history.");
      const rows = Array.isArray(data.versions) ? data.versions : [];
      setVersions(rows);
      setVersionCount(rows.length);
      versionsLoadedRef.current = true;
    } catch (err) {
      setVersionsError(err instanceof Error ? err.message : "Could not load history.");
    } finally {
      setVersionsLoading(false);
    }
  }

  function toggleVersions() {
    const next = !versionsOpen;
    setVersionsOpen(next);
    if (next && !versionsLoadedRef.current) loadVersions();
  }

  // Restore a snapshot onto the idea. The server snapshots the current
  // state first, so a restore is itself undoable.
  async function restoreVersion(versionId: string) {
    if (!ideaId || restoringId) return;
    setRestoringId(versionId);
    setVersionsError("");
    try {
      const res = await apiFetch(
        `/api/ideas/${ideaId}/versions/${versionId}/restore`,
        { method: "POST" }
      );
      if (res.status === 401) return; // redirect already fired
      const data = (await readJson(res)) ?? {};
      if (!res.ok) throw new Error(data.error || "Restore failed.");
      setIdea(data.idea);
      setIdeaJustUpdated(true);
      toast("Idea updated from your chat", "success");
      setTimeout(() => setIdeaJustUpdated(false), 2500);
      // Re-sync the rest of the page to the restored point: decisions made
      // after this snapshot are undone, and the brief panel re-reads the
      // saved brief from the server instead of showing pre-restore text.
      const restoredVersion = versions?.find((v) => v.id === versionId);
      if (restoredVersion) {
        setDecisions((prev) =>
          prev.filter((d) => (d.createdAt ?? "") <= restoredVersion.createdAt)
        );
      }
      try {
        const docsRes = await apiFetch(`/api/docs?ideaId=${ideaId}`);
        const dd = (await readJson(docsRes)) ?? {};
        const brief = ((dd as { docs?: Array<{ kind: string; content: string; updatedAt: string }> }).docs ?? []).find(
          (x) => x.kind === "REFINED_BRIEF"
        );
        setBriefContent(brief?.content ?? null);
        setBriefUpdatedAt(brief?.updatedAt ?? null);
      } catch {
        /* the idea itself already restored; brief panel reconciles on reload */
      }
      // The restore created a new "before restore" snapshot — refresh the list.
      versionsLoadedRef.current = false;
      setVersions(null);
      await loadVersions();
    } catch (err) {
      setVersionsError(err instanceof Error ? err.message : "Restore failed.");
    } finally {
      setRestoringId(null);
    }
  }

  /**
   * One-click repair for a drifted feature scope: put the MVP checklist back
   * to the earliest History snapshot's list (the scope the idea started with)
   * when the current list is a pure expansion of it. Snapshots the current
   * state first, so it stays undoable from History.
   */
  async function restoreOriginalScope() {
    if (!ideaId || restoringScope) return;
    setRestoringScope(true);
    setError("");
    try {
      const res = await apiFetch(`/api/ideas/${ideaId}/restore-scope`, {
        method: "POST",
      });
      if (res.status === 401) return; // redirect already fired
      const data = (await readJson(res)) ?? {};
      if (!res.ok) throw new Error(data.error || "Could not restore the original scope.");
      if (data.idea) {
        setIdea({
          ...data.idea,
          updatedAt: data.idea.updatedAt ?? new Date().toISOString(),
        });
      }
      const restored = Array.isArray(data.features) ? data.features.map(String) : [];
      if (restored.length > 0) setBaselineScope(restored);
      if (data.versionCreated) setVersionCount((c) => (c == null ? c : c + 1));
      setDecisions((prev) => [
        ...prev,
        {
          createdAt: new Date().toISOString(),
          keys: ["features"],
          summary: `MVP scope restored to the original ${restored.length} features`,
        },
      ]);
      toast(`Scope restored to the original ${restored.length} features`, "success");
      versionsLoadedRef.current = false;
      setVersions(null);
      await loadVersions();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not restore the original scope.");
    } finally {
      setRestoringScope(false);
    }
  }

  // "Updated …" in the Living spec header reflects the newest change on the
  // idea, the saved brief, or the decisions log — a brief save alone used to
  // leave it reading "Updated 2h ago".
  const lastChangedAt = (() => {
    const times = [
      idea?.updatedAt ?? null,
      briefUpdatedAt ?? null,
      ...decisions.map((d) => d.createdAt ?? null),
    ].filter((x): x is string => typeof x === "string" && x.length > 0);
    let best: string | null = null;
    let bestMs = -Infinity;
    for (const t of times) {
      const ms = new Date(t).getTime();
      if (Number.isFinite(ms) && ms > bestMs) {
        bestMs = ms;
        best = t;
      }
    }
    return best;
  })();

  return (
    <div className="flex w-full flex-col gap-4 px-4 py-6 md:px-6 md:py-8">
      {/* The "Back to Hunter" link lives in the header's project strip, so
          this page does not repeat it. */}
      {/* M16: page-level load errors render inline — the workspace stays. */}
      {error && (
        <div
          className="flex items-start justify-between gap-3 rounded-md border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm"
          role="alert"
        >
          <span className="flex items-start gap-2">
            <span className="material-symbols text-[18px] text-destructive">error</span>
            <span>{error}</span>
          </span>
          <button
            onClick={() => setError("")}
            aria-label="Dismiss"
            className="flex h-6 w-6 shrink-0 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-background hover:text-foreground"
          >
            <span className="material-symbols text-[16px]">close</span>
          </button>
        </div>
      )}
      {/* Page header — telemetry meta card */}
      <section className="rounded-md border border-border bg-card p-5 md:p-6">
        <div className="flex flex-col gap-4 md:flex-row md:items-start md:justify-between">
          <div className="min-w-0 space-y-2">
            <span className="label-caps text-primary">Spec refinement</span>
            <h1 className="break-words font-serif text-3xl font-medium tracking-tight md:text-4xl">
              Refine Brief: {idea?.title ?? "Loading…"}
            </h1>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[11px] text-muted-foreground">
              <span>
                Project Spec #{projectId.slice(0, 8).toUpperCase()}
              </span>
              <span className="h-1 w-1 rounded-full bg-border" />
              {!briefLoaded ? (
                <span>Loading brief…</span>
              ) : briefUpdatedAt ? (
                <span className="text-score-medium">
                  Brief last modified {timeAgo(briefUpdatedAt)}
                </span>
              ) : (
                <span>Brief not saved yet</span>
              )}
              {/* Item 9: project-wide AI token usage */}
              {tokensUsed && (
                <>
                  <span className="h-1 w-1 rounded-full bg-border" />
                  <span
                    title="Total AI tokens logged for this project"
                  >
                    {tokensUsed} tokens used
                  </span>
                </>
              )}
              {/* Daily AI quota pre-429 warning */}
              <QuotaIndicator />
            </div>
          </div>
          <div className="flex shrink-0 flex-col items-start gap-2 md:items-end">
            <span className="inline-flex items-center gap-2 rounded-md border border-primary/30 bg-primary/10 px-3 py-1.5 font-mono text-[11px] text-primary">
              <span className="h-1.5 w-1.5 rounded-full bg-primary" />
              Stage {REFINE_STAGE} of {PIPELINE_STEPS.length}
            </span>
            {ideaJustUpdated && (
              <span className="inline-flex items-center gap-2 rounded-md border border-score-high/30 bg-score-high/10 px-3 py-1.5 font-mono text-[11px] text-score-high">
                <span className="h-1.5 w-1.5 rounded-full bg-score-high" />
                Idea updated from your chat
              </span>
            )}
          </div>
        </div>
      </section>

      {/* Two-pane workspace */}
      <div className="grid grid-cols-1 items-stretch gap-4 pb-6 min-[900px]:grid-cols-12">
        {/* LEFT — compact chat bar + latest exchange; full chat floats on click */}
        <div className="flex h-full min-h-0 flex-col gap-4 min-[900px]:col-span-7">
          <button
            type="button"
            onClick={() => setChatOpen(true)}
            aria-haspopup="dialog"
            aria-expanded={chatOpen}
            className="card-paper flex w-full items-center gap-3 rounded-xl py-4 pl-5 pr-4 text-left transition-colors hover:border-primary/50"
          >
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-primary text-primary-foreground">
              <span aria-hidden className="material-symbols text-[22px]">search</span>
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[15px] text-muted-foreground">
                Message the AI about this idea…
              </span>
              <span className="block text-xs text-muted-foreground">
                {messages.length} {messages.length === 1 ? "message" : "messages"}
                {modelName ? ` (${modelName})` : ""}
              </span>
            </span>
            <span className="material-symbols shrink-0 text-[20px] text-muted-foreground" aria-hidden>
              {sending ? "hourglass_top" : "open_in_full"}
            </span>
          </button>

          <section className="card-paper flex min-h-[280px] flex-1 flex-col p-5" aria-label="Latest exchange">
            <div className="mb-3 flex items-center justify-between gap-3 border-b border-border pb-3">
              <span className="label-caps text-muted-foreground">Latest exchange</span>
              <button
                type="button"
                onClick={() => setChatOpen(true)}
                className="text-sm font-medium text-primary underline decoration-primary/40 underline-offset-4 transition-colors hover:text-primary-hover hover:decoration-primary"
              >
                Open conversation
              </button>
            </div>
            {messages.length === 0 ? (
              <p className="text-sm leading-relaxed text-muted-foreground">
                No messages yet — open the chat above or pick a starter there. Everything
                you agree in chat is written back into the idea.
              </p>
            ) : (
              <div className="flex-1 space-y-3 overflow-y-auto pr-1">
                {messages.slice(-8).map((m, i) => (
                  <div key={i}>
                    <span className="label-caps text-primary">
                      {m.role === "user" ? "You" : "Editorial Analyst"}
                    </span>
                    {m.role === "user" ? (
                      <p className="mt-0.5 whitespace-pre-wrap text-sm leading-relaxed text-foreground">
                        {m.content}
                      </p>
                    ) : (
                      <ScoutMarkdown
                        text={stripDirectives(m.content)}
                        className="md-token mt-0.5 text-sm leading-relaxed text-foreground"
                      />
                    )}
                  </div>
                ))}
                {sending && <p className="text-sm text-muted-foreground">Thinking…</p>}
              </div>
            )}
            <div className="mt-auto flex flex-wrap gap-2 border-t border-border pt-3">
              <span className="label-caps w-full text-muted-foreground">Quick synthesis inquiries</span>
              {STARTER_PROMPTS.map((p) => (
                <button
                  key={p}
                  type="button"
                  onClick={() => {
                    setChatOpen(true);
                    void send(undefined, p);
                  }}
                  disabled={sending}
                  className="min-h-[40px] shrink-0 whitespace-nowrap rounded-md border border-border bg-background px-3 py-1.5 text-xs text-muted-foreground transition-colors hover:border-primary/40 hover:text-foreground disabled:opacity-50"
                >
                  {p}
                </button>
              ))}
            </div>
          </section>
        </div>

        {chatOpen && (
          <div className="fixed inset-0 z-[70] flex items-center justify-center p-3 sm:p-6">
            <button
              type="button"
              aria-label="Close conversation"
              onClick={() => setChatOpen(false)}
              className="absolute inset-0 bg-background/60 backdrop-blur-md"
            />
        <section
          ref={chatPanelRef}
          role="dialog"
          aria-modal="true"
          aria-label="Conversation with the Editorial Analyst"
          className="card-paper relative flex h-[92dvh] w-full max-w-5xl flex-col overflow-hidden shadow-2xl sm:h-[88dvh]"
        >
          {/* Chat topbar */}
          <div className="flex items-center justify-between gap-3 border-b border-border bg-card px-5 py-3.5">
            <div className="flex min-w-0 items-center gap-3">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md bg-primary text-primary-foreground">
                <span className="material-symbols text-[20px]">neurology</span>
              </span>
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-serif text-base font-semibold leading-tight">Synthesis Co-Pilot</span>
                  <span className="rounded-md border border-score-high/30 bg-score-high/10 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-score-high">
                    READY
                  </span>
                </div>
                {modelName && (
                  <p className="mt-0.5 max-w-[280px] truncate font-mono text-[11px] text-muted-foreground" title={modelName}>
                    {modelName}
                  </p>
                )}
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-1">
            <button
              onClick={copyConversation}
              title="Copy conversation as markdown"
              aria-label="Copy conversation as markdown"
              className="btn-ghost !px-3 !py-1.5"
            >
              <span className="material-symbols text-[16px]">content_copy</span>
              <span className="hidden sm:inline">Copy conversation</span>
            </button>
            <button
              type="button"
              onClick={() => setChatOpen(false)}
              aria-label="Close conversation"
              title="Close conversation"
              className="btn-ghost !px-2 !py-1.5"
            >
              <span className="material-symbols text-[18px]">close</span>
            </button>
            </div>
          </div>

          {/* Message stream */}
          <div
            role="log"
            aria-live="polite"
            aria-relevant="additions"
            aria-label="Conversation with the Editorial Analyst"
            className="flex-1 space-y-5 overflow-y-auto bg-background p-5"
          >
            {analysisText && (
              <div className="my-1 flex items-center justify-center">
                <span className="inline-flex items-center gap-1.5 rounded-full border border-border bg-card px-3 py-1 font-mono text-[10px] uppercase tracking-[0.08em] text-muted-foreground">
                  <span className="material-symbols text-[13px] text-score-high">verified</span>
                  Grounded in the market analysis
                </span>
              </div>
            )}
            {messages.length === 0 && !sending && (
              <EmptyState
                icon="forum"
                title="Start the conversation"
                description="No messages yet — pick a starter below or ask anything. Everything you agree in chat is written back into the idea."
              />
            )}
            {messages.map((m, i) =>
              m.role === "user" ? (
                <div key={i} className="ml-auto flex max-w-[92%] justify-end">
                  <div className="space-y-2 rounded-md border border-border bg-muted p-4">
                    <div className="flex items-center justify-end gap-4">
                      {fmtTime(m.createdAt) && (
                        <span className="font-mono text-[11px] text-muted-foreground">{fmtTime(m.createdAt)}</span>
                      )}
                      <span className="text-[12px] font-semibold">You</span>
                    </div>
                    <p className="whitespace-pre-wrap text-sm leading-relaxed">{m.content}</p>
                  </div>
                </div>
              ) : (
                <div key={i} className="flex max-w-[92%] items-start gap-3">
                  <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-border bg-muted font-mono text-[11px] font-bold text-muted-foreground">
                    Ai
                  </div>
                  <div className="flex-1 space-y-2 rounded-md border border-border bg-card p-4">
                    <div className="flex items-center justify-between gap-4">
                      <span className="label-caps text-primary">Editorial Analyst</span>
                      {fmtTime(m.createdAt) && (
                        <span className="font-mono text-[11px] text-muted-foreground">{fmtTime(m.createdAt)}</span>
                      )}
                    </div>
                    <ScoutMarkdown
                      text={stripDirectives(m.content)}
                      className="md-token text-sm leading-relaxed"
                    />
                    {/* Item 7: retry the failed AI request */}
                    {failedAt === i && failedText && (
                      <button
                        onClick={retryFailed}
                        disabled={sending}
                        className="mt-1 inline-flex items-center gap-1.5 rounded-full border border-border bg-background px-3 py-1.5 text-xs text-muted-foreground transition-colors hover:border-primary/40 hover:text-foreground disabled:opacity-50"
                      >
                        <span className="material-symbols text-[15px]">refresh</span>
                        Retry
                      </button>
                    )}
                  </div>
                </div>
              )
            )}
            {sending && (
              <div className="flex max-w-[92%] items-start gap-3">
                <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-border bg-muted font-mono text-[11px] font-bold text-muted-foreground">
                  Ai
                </div>
                <div className="rounded-md border border-border bg-card px-4 py-2.5 text-sm text-muted-foreground">
                  Thinking…
                </div>
              </div>
            )}
            <div ref={bottomRef} />
          </div>

          {/* Starter prompts + pinned input */}
          <div className="border-t border-border bg-card p-4">
            <span className="label-caps mb-2 block text-muted-foreground">Quick synthesis inquiries</span>
            <div className="mb-3 flex gap-2 overflow-x-auto pb-1 md:flex-wrap md:overflow-visible md:pb-0">
              {STARTER_PROMPTS.map((p) => (
                <button
                  key={p}
                  onClick={() => send(undefined, p)}
                  disabled={sending}
                  className="min-h-[40px] shrink-0 whitespace-nowrap rounded-md border border-border bg-background px-3 py-1.5 text-xs text-muted-foreground transition-colors hover:border-primary/40 hover:text-foreground disabled:opacity-50"
                >
                  {p}
                </button>
              ))}
            </div>
            {/* M16: draft failures render inline here — the workspace stays. */}
            {draftError && (
              <div
                className="mb-3 flex items-start justify-between gap-3 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2.5 text-sm"
                role="alert"
              >
                <span className="flex items-start gap-2">
                  <span className="material-symbols text-[18px] text-destructive">error</span>
                  <span>{draftError}</span>
                </span>
                <button
                  onClick={() => setDraftError("")}
                  aria-label="Dismiss"
                  className="flex h-6 w-6 shrink-0 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-background hover:text-foreground"
                >
                  <span className="material-symbols text-[16px]">close</span>
                </button>
              </div>
            )}
            <form onSubmit={send} className="flex items-end gap-2">
              <textarea
                value={input}
                onChange={(e) => setInput(e.target.value)}
                aria-label="Message the AI about this idea"
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    send();
                  }
                }}
                rows={1}
                placeholder="Ask AI to refine features, pricing, or target audience…"
                autoFocus
                className="input-paper max-h-[160px] min-h-[44px] resize-none !h-auto py-2.5"
              />
              <button
                type="submit"
                disabled={sending || !input.trim()}
                className="btn-primary h-[44px] shrink-0 !px-4 !py-2.5"
              >
                <span>Send</span>
                <span className="material-symbols text-[17px]">send</span>
              </button>
            </form>
            <div className="mt-2 flex items-center justify-between px-1 font-mono text-[11px] text-muted-foreground">
              <span>Shift + Enter for multiline</span>
              <span className="flex items-center gap-1">
                <span className="h-1.5 w-1.5 rounded-full bg-score-high" /> Model responsive
              </span>
            </div>
          </div>
        </section>
          </div>
        )}

        {/* RIGHT — living idea specification */}
        <aside className="space-y-6 self-start min-[900px]:col-span-5 min-[900px]:sticky min-[900px]:top-24">
          {ideaJustUpdated && (
            <div className="flex items-center gap-2 rounded-xl border border-score-high/30 bg-score-high/10 px-4 py-2.5 text-sm font-medium text-score-high">
              <span aria-hidden className="material-symbols text-[18px] leading-none">
                check_circle
              </span>
              Idea updated from your chat
            </div>
          )}
          <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border pb-4">
            <div className="flex min-w-0 items-start gap-2.5">
              <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary">
                <span className="material-symbols text-[18px]">description</span>
              </span>
              <div className="min-w-0 space-y-0.5">
                <h2 className="text-xl font-semibold leading-tight">Living idea specification</h2>
                <p className="font-mono text-[11px] text-muted-foreground">Live synchronized artifact</p>
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              <span
                className="whitespace-nowrap rounded border border-border bg-background px-2 py-1 font-mono text-[11px] text-muted-foreground"
                title="A snapshot is saved to History before every change"
              >
                {versionCount != null ? `v${versionCount + 1}` : "Auto-Synced"}
                {lastChangedAt ? ` · Updated ${timeAgo(lastChangedAt)}` : ""}
              </span>
              <button
                onClick={() => setShowFullIdea(true)}
                title="Read the full idea"
                className="flex h-7 w-7 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-background hover:text-foreground"
              >
                <span className="material-symbols text-[16px]">open_in_full</span>
              </button>
            </div>
          </div>

          {/* Product identity */}
          <Card label="Product Identity">
            <h3 className="font-serif text-2xl font-medium leading-tight">{idea?.title ?? "Loading…"}</h3>
            {idea?.pitch && (
              <div className="mt-2 rounded-md border border-border bg-card p-3.5">
                {editingPitch ? (
                  <div className="space-y-2">
                    <textarea
                      value={pitchDraft}
                      onChange={(e) => setPitchDraft(e.target.value)}
                      rows={4}
                      className="input-paper !h-auto min-h-[90px] text-sm not-italic"
                      aria-label="Edit pitch"
                    />
                    {pitchError && <p className="text-xs text-score-low">{pitchError}</p>}
                    <div className="flex gap-2">
                      <button
                        onClick={savePitch}
                        disabled={pitchSaving || !pitchDraft.trim()}
                        className="btn-primary"
                      >
                        {pitchSaving ? "Saving…" : "Save pitch"}
                      </button>
                      <button
                        onClick={() => {
                          setEditingPitch(false);
                          setPitchError("");
                        }}
                        disabled={pitchSaving}
                        className="btn-secondary"
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                ) : (
                  <>
                    <p className="text-sm italic leading-relaxed text-foreground/90">&ldquo;{idea.pitch}&rdquo;</p>
                    <button
                      onClick={() => {
                        setPitchDraft(idea.pitch);
                        setPitchError("");
                        setEditingPitch(true);
                      }}
                      className="mt-2 inline-flex items-center gap-1 text-xs font-medium text-muted-foreground transition-colors hover:text-primary"
                    >
                      <span className="material-symbols text-[14px]">edit</span>
                      Edit pitch
                    </button>
                  </>
                )}
              </div>
            )}
          </Card>

          {/* Demand proof: Google Trends numbers for the idea title + a keyword check */}
          <TrendDemandPanel query={idea?.title ?? ""} />

          {/* Draft from analysis — also shown when the feature list is empty
              or junk (<4), so a failed intake draft never blocks the user. */}
          {idea && idea.features.length < MIN_BRIEF_FEATURES && analysisText && (
            <div>
              <button
                onClick={draftFromAnalysis}
                disabled={drafting}
                className="btn-primary w-full"
              >
                <span className="material-symbols text-[18px]">description</span>
                <span>{drafting ? "Drafting…" : "Draft idea from analysis"}</span>
              </button>
              <p className="mt-1 text-xs text-muted-foreground">
                The AI reads the Hunter market analysis and drafts features, pitch, audience, and monetization for you.
              </p>
            </div>
          )}

          {/* Core feature scope — 2-column grid of feature cards */}
          <Card>
            <div className="flex items-center justify-between gap-2">
              <span className="flex items-center gap-2 font-serif text-lg font-semibold">
                <span className="material-symbols text-[18px] text-primary">checklist</span>
                Core Feature Scope
              </span>
              {idea && idea.features.length > 0 && (
                <div className="flex shrink-0 items-center gap-2">
                  {baselineScope && baselineScope.length < idea.features.length && (
                    <button
                      type="button"
                      onClick={() => void restoreOriginalScope()}
                      disabled={restoringScope}
                      title="The list grew past the scope the project started with — restore the original features (undoable from History)"
                      className="rounded-md border border-border px-2 py-1 font-mono text-[11px] text-muted-foreground transition-colors hover:border-primary/40 hover:text-foreground disabled:opacity-50"
                    >
                      {restoringScope ? "Restoring…" : `Restore original ${baselineScope.length}`}
                    </button>
                  )}
                  <span className="shrink-0 rounded-md border border-score-high/30 bg-score-high/10 px-2 py-1 font-mono text-[11px] font-semibold text-score-high">
                    {idea.features.length} MVP{" "}
                    {idea.features.length === 1 ? "feature" : "features"}
                  </span>
                </div>
              )}
            </div>
            {!idea ? (
              <p className="flex items-center gap-2 text-sm text-muted-foreground" role="status">
                <Spinner className="h-4 w-4" /> Loading…
              </p>
            ) : idea.features.length > 0 ? (
              <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                {idea.features.map((f, i) => (
                  <li key={i} className="relative rounded-md border border-border bg-background p-3.5">
                    <span className="absolute right-3 top-3.5 h-2 w-2 rounded-full bg-score-high" />
                    <span className="inline-block rounded-sm bg-primary/10 px-1.5 py-0.5 font-mono text-[10px] font-bold uppercase tracking-wider text-primary">
                      Core {String(i + 1).padStart(2, "0")}
                    </span>
                    <p className="mt-2 pr-4 text-sm font-medium leading-snug">{f}</p>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-muted-foreground">
                No features yet — discuss them in chat, or draft them from the analysis above.
              </p>
            )}
          </Card>

          {/* Audience + monetization bento */}
          {idea && (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Card label="Target Audience">
                <p className="text-[13px] leading-snug">{idea.targetAudience}</p>
              </Card>
              <Card label="Monetization">
                <p className="text-[13px] font-medium leading-snug">
                  {idea.monetization ?? "Undecided"}
                </p>
              </Card>
            </div>
          )}

          {/* Refined synthesis note */}
          <Card
            label="Refined Synthesis Note"
            actions={
              <button
                type="button"
                onClick={saveBrief}
                disabled={
                  briefSaving ||
                  (idea?.features.length ?? 0) < MIN_BRIEF_FEATURES
                }
                title={
                  (idea?.features.length ?? 0) < MIN_BRIEF_FEATURES
                    ? `Add at least ${MIN_BRIEF_FEATURES} concrete MVP features first`
                    : undefined
                }
                className="font-mono text-[11px] text-primary hover:underline disabled:opacity-50"
              >
                {briefSaving
                  ? "Saving…"
                  : briefUpdatedAt
                    ? "Update saved brief"
                    : "Save refined brief"}
              </button>
            }
          >
            {briefContent ? (
              <div className="max-h-56 overflow-y-auto rounded-md border border-border bg-background p-3">
                <ScoutMarkdown text={briefContent} className="md-token text-sm leading-relaxed" />
              </div>
            ) : !briefLoaded ? (
              <p className="text-xs text-muted-foreground">Loading…</p>
            ) : (
              <p className="text-xs text-muted-foreground">
                The AI writes the full brief from your discussion — or just say “save the brief” in chat.
              </p>
            )}
            {briefUpdatedAt && (
              <p className="font-mono text-[11px] text-score-high">
                Saved {new Date(briefUpdatedAt).toLocaleString()}
              </p>
            )}
            {(idea?.features.length ?? 0) < MIN_BRIEF_FEATURES && (
              <p
                className="mt-2 rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive"
                role="status"
              >
                Brief save is blocked until there are at least {MIN_BRIEF_FEATURES} concrete MVP features
                (currently {idea?.features.length ?? 0}). Use “Draft idea from analysis” above or discuss
                the features in chat first.
              </p>
            )}
          </Card>

          {/* Decisions log */}
          <Card>
            <Expander
              title="Decisions"
              badge={
                decisions.length > 0 ? (
                  <span className="rounded-md border border-border bg-muted px-2 py-0.5 font-mono text-[11px] text-muted-foreground">
                    {decisions.length}
                  </span>
                ) : undefined
              }
              open={decisionsOpen}
              onOpenChange={setDecisionsOpen}
            >
              {decisions.length > 0 ? (
                <ul className="mt-2 space-y-1.5">
                  {decisions.map((d, i) => (
                    <li
                      key={i}
                      className="flex items-start gap-2 font-mono text-[11.5px] text-muted-foreground"
                    >
                      <span className="material-symbols mt-0.5 text-[13px] text-score-high">
                        done
                      </span>
                      <span>
                        {d.createdAt ? fmtTime(d.createdAt) : ""}
                        {d.createdAt ? " — " : ""}
                        {d.summary
                          ? d.summary
                          : `Updated: ${d.keys.length > 0 ? d.keys.join(", ") : "idea"}`}
                      </span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="mt-2 text-xs text-muted-foreground">
                  No applied updates yet — agreed changes from the chat will appear here.
                </p>
              )}
            </Expander>
          </Card>

          {/* History — idea snapshots before each AI update, with restore */}
          <Card>
            <Expander
              title="History"
              badge={
                versions && versions.length > 0 ? (
                  <span className="rounded-md border border-border bg-muted px-2 py-0.5 font-mono text-[11px] text-muted-foreground">
                    {versions.length}
                  </span>
                ) : undefined
              }
              open={versionsOpen}
              onOpenChange={(next) => {
                if (next) toggleVersions();
                else setVersionsOpen(false);
              }}
            >
              <div className="mt-2">
                {versionsLoading ? (
                  <p className="flex items-center gap-2 text-xs text-muted-foreground" role="status">
                <Spinner className="h-3.5 w-3.5" /> Loading history…
              </p>
                ) : versionsError ? (
                  <div className="flex items-start justify-between gap-2 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs">
                    <span>{versionsError}</span>
                    <button
                      onClick={() => loadVersions()}
                      className="shrink-0 font-medium text-primary hover:underline"
                    >
                      Retry
                    </button>
                  </div>
                ) : versions && versions.length > 0 ? (
                  <ul className="space-y-1.5">
                    {versions.map((v) => (
                      <li
                        key={v.id}
                        className="flex items-center justify-between gap-2 rounded-md border border-border bg-background px-3 py-2"
                      >
                        <div className="min-w-0">
                          <p className="truncate text-[13px] font-medium">{v.title}</p>
                          <p className="truncate font-mono text-[11px] text-muted-foreground">
                            {new Date(v.createdAt).toLocaleString()}
                            {v.note ? ` · ${v.note}` : ""}
                          </p>
                        </div>
                        <button
                          onClick={() => setConfirmRestoreId(v.id)}
                          disabled={restoringId !== null}
                          className="shrink-0 rounded-full border border-border bg-background px-3 py-1.5 text-xs text-muted-foreground transition-colors hover:border-primary/40 hover:text-foreground disabled:opacity-50"
                          aria-label={`Restore version ${v.title}`}
                        >
                          {restoringId === v.id ? "Restoring…" : "Restore"}
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-xs text-muted-foreground">
                    No earlier versions yet — a snapshot is saved here before every AI update.
                  </p>
                )}
              </div>
            </Expander>
          </Card>

          {/* Proceed CTA */}
          {ideaId && (
            <div className="flex flex-col gap-2 pt-2">
              {(idea?.features.length ?? 0) < MIN_BRIEF_FEATURES && (
                <p
                  className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive"
                  role="status"
                >
                  Add at least {MIN_BRIEF_FEATURES} concrete MVP features before saving the brief — use
                  “Draft idea from analysis” above or discuss them in chat.
                </p>
              )}
              <button
                type="button"
                onClick={() => void saveBriefAndContinue()}
                disabled={
                  saveContinueBusy ||
                  sending ||
                  briefSaving ||
                  (idea?.features.length ?? 0) < MIN_BRIEF_FEATURES
                }
                className="btn-primary w-full !flex-col !items-stretch !gap-0.5 !px-5 !py-4 text-left"
              >
                <span className="flex items-center justify-between gap-2 font-serif text-lg font-medium leading-tight">
                  {saveContinueBusy ? "Saving brief..." : "Save brief & continue"}
                  <span className="material-symbols shrink-0 text-[20px]">arrow_forward</span>
                </span>
                <span className="font-mono text-[11px] text-primary-foreground/80">
                  Saves the brief, approves the idea, and opens Design to generate the prompt
                </span>
              </button>
              <Link
                href={`/stitch/${projectId}/${ideaId}`}
                className="text-center text-xs text-muted-foreground underline hover:text-foreground"
              >
                Or open Design without saving
              </Link>
            </div>
          )}
        </aside>
      </div>

      {/* Full idea reader modal */}
      {idea && (
        <Modal
          open={showFullIdea}
          onClose={() => setShowFullIdea(false)}
          title={idea.title}
          wide
        >
          <div className="space-y-6 text-sm">
            <div>
              <h3 className="label-caps text-muted-foreground">Pitch</h3>
              <p className="mt-1 leading-relaxed">{idea.pitch}</p>
            </div>
            {idea.features.length > 0 && (
              <div>
                <h3 className="label-caps text-muted-foreground">
                  Features ({idea.features.length})
                </h3>
                <ul className="mt-1 list-disc space-y-1 pl-5">
                  {idea.features.map((f, i) => (
                    <li key={i}>{f}</li>
                  ))}
                </ul>
              </div>
            )}
            <div>
              <h3 className="label-caps text-muted-foreground">Target audience</h3>
              <p className="mt-1">{idea.targetAudience}</p>
            </div>
            {idea.monetization && (
              <div>
                <h3 className="label-caps text-muted-foreground">Monetization</h3>
                <p className="mt-1">{idea.monetization}</p>
              </div>
            )}
            {briefContent && (
              <div>
                <h3 className="label-caps text-muted-foreground">Refined brief</h3>
                <div className="mt-1 rounded-md border border-border bg-background p-4">
                  <ScoutMarkdown text={briefContent} className="md-token text-sm leading-relaxed" />
                </div>
              </div>
            )}
            {analysisText && (
              <div>
                <h3 className="label-caps text-muted-foreground">Original market analysis</h3>
                <div className="mt-1 whitespace-pre-wrap rounded-md border border-border bg-background p-4 text-sm leading-relaxed">
                  {analysisText}
                </div>
              </div>
            )}
          </div>
        </Modal>
      )}

      {confirmRestoreId && (
        <ConfirmDialog
          title="Restore this version?"
          message="The current idea is snapshotted to history first, so this restore can itself be undone."
          confirmLabel="Restore version"
          onCancel={() => setConfirmRestoreId(null)}
          onConfirm={() => {
            const id = confirmRestoreId;
            setConfirmRestoreId(null);
            void restoreVersion(id);
          }}
        />
      )}
    </div>
  );
}
