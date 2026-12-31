"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { apiFetch } from "@/lib/api";
import { Card, EmptyState, LoadingState, Modal, Spinner, toast } from "@/components/ui";
import ConfirmDialog from "@/components/ConfirmDialog";
import { usePageTitle } from "@/lib/usePageTitle";
import { useFocusTrap } from "@/lib/useFocusTrap";
import type { Palette } from "@/lib/palettes";
import type { DesignTheme, DesignThemeCandidate } from "@/lib/design-themes";
import type { DesignLintReport } from "@/lib/design-lint";
import type { StitchProgress } from "@/lib/stitch-progress";
import { singleScreenCoverageWarning } from "@/lib/coverage-match";
import { parseTechDecisions } from "@/lib/decisions";
import { inlineCss } from "@/lib/preview-html";
import {
  PLATFORM_DECISIONS,
  PLATFORM_LABELS,
  PLATFORM_STACKS,
  platformFromPrompt,
  type AppPlatform,
} from "@/lib/platforms";

type StitchPrompt = {
  id: string;
  projectId: string;
  promptText: string;
  appType: string;
  screens: string;
  colorScheme: string;
  style: string;
  components: string;
  platform: string;
  stitchProjectId?: string | null;
  generatedAt?: string | null;
  /** Claim written when a generation starts; cleared when it finishes. */
  generatingAt?: string | null;
  createdAt?: string | null;
  updatedAt?: string | null;
};

type StitchReview = {
  alignmentScore: number;
  matches: string[];
  gaps: string[];
  recommendations: string[];
};

// The approved idea as Refine stored it — returned by GET /api/stitch-prompt
// alongside the prompt. Shown verbatim in the "From Refine" card; nothing
// here is invented, and missing values (monetisation, score) render nothing.
type RefinedIdea = {
  id: string;
  title: string;
  pitch: string;
  targetAudience: string;
  monetization: string | null;
  opportunityScore: string | null;
  updatedAt?: string | null;
};

type DesignUpload = {
  id: string;
  type: string;
  filename: string;
  batchId: string | null;
  createdAt: string;
};

type DesignVersion = {
  key: string;
  uploads: DesignUpload[];
  firstAt: string; // earliest createdAt in the batch — versions order by this
};

/**
 * Coverage heuristic (deliberately simple, advisory only — every row has a
 * manual override for when it's wrong): a feature counts as "covered" when
 * some uploaded screen filename contains the feature's full text, or any
 * significant word (4+ chars) from the feature — compared case-insensitively.
 * E.g. feature "Push notifications for price drops" matches
 * "notifications/index.html" via the word "notifications".
 */
function heuristicCoverage(
  feature: string,
  screens: DesignUpload[]
): { covered: boolean; matched: string | null } {
  const f = feature.toLowerCase();
  const words = f.split(/[^a-z0-9]+/).filter((w) => w.length >= 4);
  for (const s of screens) {
    const name = s.filename.toLowerCase();
    if (name.includes(f) || words.some((w) => name.includes(w))) {
      return { covered: true, matched: s.filename };
    }
  }
  return { covered: false, matched: null };
}

function fmtDate(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? ""
    : d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

function parseArr(json: string): string[] {
  try {
    const arr = JSON.parse(json);
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

/**
 * Read a JSON API response. When the AI call times out, Vercel answers with
 * plain text ("An error occurred...") instead of JSON — parsing that with
 * res.json() throws the raw "Unexpected token 'A'..." crash. Reading text
 * first turns it into a clean retry message instead.
 */
async function readJson<T>(res: Response, timeoutMessage: string): Promise<T> {
  // Session expiry: send the user back to login instead of parsing the
  // 401 body as data. apiFetch already redirects for its own calls; this
  // covers any plain fetch that reaches this helper.
  if (res.status === 401 && typeof window !== "undefined") {
    try {
      sessionStorage.setItem("loginNext", window.location.pathname);
    } catch {
      /* storage blocked */
    }
    window.location.href = "/login";
    throw new Error("Session expired - please sign in again.");
  }
  const text = await res.text();
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new Error(timeoutMessage);
  }
}

function ElementCard({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <Card label={title}>
      <div className="text-sm leading-relaxed text-foreground">{children}</div>
    </Card>
  );
}

const STITCH_SOURCE_SHORT: Record<"yours" | "shared" | "env", string> = {
  yours: "your key",
  shared: "shared app key",
  env: "STITCH_API_KEY env",
};

export default function StitchPromptPage() {
  const params = useParams<{ projectId: string; ideaId: string }>();
  const projectId = params.projectId;
  const ideaId = params.ideaId;

  const [prompt, setPrompt] = useState<StitchPrompt | null>(null);
  const [loading, setLoading] = useState(true);
  const [generating, setGenerating] = useState(false);
  const [copied, setCopied] = useState(false);
  // Stitch auto hand: connected = a usable Stitch API key exists (own or shared).
  const [stitchConnected, setStitchConnected] = useState<boolean | null>(null);
  const [stitchSource, setStitchSource] = useState<"yours" | "shared" | "env" | null>(null);
  const [stitchKeyUnreadable, setStitchKeyUnreadable] = useState<{ own: boolean; shared: boolean }>({
    own: false,
    shared: false,
  });
  const [unlinkingStitch, setUnlinkingStitch] = useState(false);
  const [autoGenerating, setAutoGenerating] = useState(false);
  const [syncingStitch, setSyncingStitch] = useState(false);
  const lastSyncRef = useRef(0);
  const autoSyncedForRef = useRef<string | null>(null);
  const [connectOpen, setConnectOpen] = useState(false);
  // What to resume after a Stitch key is saved: the design generation or an import-by-link.
  const [connectIntent, setConnectIntent] = useState<"generate" | "import">("generate");
  const [connectKey, setConnectKey] = useState("");
  const [connectBusy, setConnectBusy] = useState(false);
  const [connectError, setConnectError] = useState("");
  const [importUrl, setImportUrl] = useState("");
  const [importError, setImportError] = useState<string | null>(null);
  const [importingLink, setImportingLink] = useState(false);
  // Import dialog: bring an already-generated design in by link or ZIP.
  const [importOpen, setImportOpen] = useState(false);
  const [importMode, setImportMode] = useState<"link" | "zip">("link");
  const connectPanelRef = useRef<HTMLElement | null>(null);
  useFocusTrap(connectOpen, connectPanelRef, () => setConnectOpen(false));
  const [error, setError] = useState<string | null>(null);
  // Non-error outcome of an auto-generation attempt (e.g. the request lost
  // its connection while Stitch kept designing, or the job is already running
  // server-side) — shown next to `error` but without the destructive styling.
  const [genNotice, setGenNotice] = useState<{ kind: "info" | "warn"; text: string } | null>(null);
  // Watcher token: bumping it cancels any in-flight "wait for Stitch to
  // finish, then import" polling loop (new run, manual sync, unlink, unmount).
  const generateWatchRef = useRef(0);
  const [review, setReview] = useState<StitchReview | null>(null);
  // Persisted reviews per design version (Project.designReviewAi) so the
  // Synthesis Scorecard shows the last score after a reload.
  const [reviewByVersion, setReviewByVersion] = useState<
    Record<string, { review: StitchReview; alignmentScore: number; at?: string }>
  >({});
  const [reviewing, setReviewing] = useState(false);
  const [uploads, setUploads] = useState<DesignUpload[]>([]);
  const [uploading, setUploading] = useState(false);
  const [features, setFeatures] = useState<string[]>([]);
  const [idea, setIdea] = useState<RefinedIdea | null>(null);
  usePageTitle(idea ? `Design — ${idea.title}` : "Design prompt");
  // Upload awaiting delete confirmation (U11: no one-click destructive acts).
  const [confirmDeleteUpload, setConfirmDeleteUpload] =
    useState<DesignUpload | null>(null);
  // The active idea comes from the /stitch/[projectId]/[ideaId] path itself,
  // falling back to the approved idea loaded from the project.
  const docsIdeaId = ideaId || idea?.id || null;
  // Stale-prompt check: the idea changed in Refine (features/pitch) after
  // this prompt was generated, so Design is presenting an outdated spec.
  const promptIsStale = Boolean(
    prompt &&
      idea?.updatedAt &&
      new Date(idea.updatedAt).getTime() >
        new Date(prompt.generatedAt ?? prompt.updatedAt ?? 0).getTime() + 60_000
  );
  // A generation claim younger than 2 minutes means a run is still in flight.
  // The job heartbeat keeps active runs fresh; stale jobs can be resumed.
  const generationInFlight = Boolean(
    prompt?.generatingAt &&
      Date.now() - new Date(prompt.generatingAt).getTime() < 2 * 60 * 1000
  );
  // Server-side import progress for the linked Stitch project (prompted vs
  // imported screens + whether Stitch is still developing). Drives the honest
  // waiting state and keeps lint/coverage fix sends paused until import ends.
  const [stitchProgress, setStitchProgress] = useState<StitchProgress | null>(null);
  const stitchDeveloping = Boolean(stitchProgress?.developing) || generationInFlight;
  const stitchDevelopingNote = stitchProgress?.developing
    ? stitchProgress.message
    : generationInFlight
      ? "Stitch is developing screens…"
      : "";
  // Legacy palette picked by the app from the colour library (see
  // src/lib/palettes.ts) — deterministic per project, shown in the
  // "From Refine" card and baked into the prompt only when no pilot
  // designTheme is active.
  const [palette, setPalette] = useState<Palette | null>(null);
  const [paletteCandidates, setPaletteCandidates] = useState<Array<{ palette: Palette; score: number }>>([]);
  const [colorPickerOpen, setColorPickerOpen] = useState(false);
  const [previewPrimary, setPreviewPrimary] = useState<string | null>(null);
  const [paletteSeed, setPaletteSeed] = useState(0);
  const [paletteMode, setPaletteMode] = useState<"all" | "dark" | "light">("all");
  const [generatingColors, setGeneratingColors] = useState(false);
  const [customColors, setCustomColors] = useState<Palette | null>(null);
  const [pasteCode, setPasteCode] = useState("");

  function convertMode(mode: "dark" | "light", base: Palette) {
    // Same colors, flipped mode — never a random new palette.
    const mix = (hex: string, target: string, amt: number) => {
      const c = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
      const [r1, g1, b1] = c(hex); const [r2, g2, b2] = c(target);
      const m = (a: number, b: number) => Math.round(a + (b - a) * amt).toString(16).padStart(2, "0");
      return `#${m(r1, r2)}${m(g1, g2)}${m(b1, b2)}`;
    };
    setPaletteMode(mode);
    setCustomColors({
      ...base,
      id: "custom",
      name: `${base.name.replace(/ \((dark|light)\)$/, "")} (${mode})`,
      mode,
      background: mode === "dark" ? mix(base.primary, "#05070a", 0.88) : mix(base.primary, "#ffffff", 0.92),
      surface: mode === "dark" ? mix(base.primary, "#0d1017", 0.82) : "#ffffff",
      ink: mode === "dark" ? "#f5f7fa" : mix(base.primary, "#101418", 0.85),
    });
  }
  function editCustom(field: keyof Palette, value: string, base: Palette) {
    setCustomColors((prev) => ({ ...(prev ?? base), id: "custom", name: "Custom colors", [field]: value }));
  }
  function applyPastedCode(base: Palette) {
    const code = pasteCode;
    const hex = (re: RegExp) => code.match(re)?.[1];
    const next: Palette = { ...(customColors ?? base), id: "custom", name: "Custom colors" };
    const bg = hex(/--(?:background|bg|page)[^:]*:\s*(#[0-9a-fA-F]{6})/) || hex(/background(?:-color)?\s*:\s*(#[0-9a-fA-F]{6})/) || hex(/\bbg-\[(#[0-9a-fA-F]{6})\]/);
    const surface = hex(/--(?:surface|card|cards|panel)[^:]*:\s*(#[0-9a-fA-F]{6})/) || hex(/\b(?:card|surface)-\[(#[0-9a-fA-F]{6})\]/);
    const ink = hex(/--(?:ink|text|foreground)[^:]*:\s*(#[0-9a-fA-F]{6})/) || hex(/(?:^|[^-])color\s*:\s*(#[0-9a-fA-F]{6})/m) || hex(/\btext-\[(#[0-9a-fA-F]{6})\]/);
    const primary = hex(/--(?:primary|button|buttons|cta)[^:]*:\s*(#[0-9a-fA-F]{6})/) || hex(/\b(?:primary|button)-\[(#[0-9a-fA-F]{6})\]/);
    const accent = hex(/--accent[^:]*:\s*(#[0-9a-fA-F]{6})/) || hex(/\baccent-\[(#[0-9a-fA-F]{6})\]/);
    const secondary = hex(/--secondary[^:]*:\s*(#[0-9a-fA-F]{6})/) || hex(/\bsecondary-\[(#[0-9a-fA-F]{6})\]/);
    if (bg) next.background = bg;
    if (surface) next.surface = surface;
    if (ink) next.ink = ink;
    if (primary) next.primary = primary;
    if (accent) next.accent = accent;
    if (secondary) next.secondary = secondary;
    if (!bg && !surface && !ink && !primary && !accent && !secondary) {
      const all = [...code.matchAll(/#[0-9a-fA-F]{6}\b/g)].map((m) => m[0]);
      if (all.length === 0) { toast("No hex colors found in pasted code.", "error"); return; }
      [next.background, next.surface, next.ink, next.accent, next.primary] = [all[0], all[1] ?? next.surface, all[2] ?? next.ink, all[3] ?? next.accent, all[4] ?? all[3] ?? next.primary];
      next.secondary = next.accent;
    }
    setCustomColors(next);
    toast("Pasted colors loaded into preview.", "success");
  }

  async function generateMoreColors(mode: "all" | "dark" | "light") {
    const nextSeed = paletteSeed + 1;
    setPaletteSeed(nextSeed);
    setPaletteMode(mode);
    setGeneratingColors(true);
    try {
      const params = new URLSearchParams({ projectId, paletteSeed: String(nextSeed) });
      if (mode !== "all") params.set("paletteMode", mode);
      const res = await apiFetch(`/api/stitch-prompt?${params.toString()}`);
      const data = await res.json();
      const fresh: Array<{ palette: Palette; score: number }> = Array.isArray(data.paletteCandidates) ? data.paletteCandidates : [];
      setPaletteCandidates((prev) => {
        const seen = new Set(prev.map((c) => c.palette.primary.toLowerCase()));
        const added = fresh.filter((c) => !seen.has(c.palette.primary.toLowerCase()));
        if (added.length > 0) setPreviewPrimary(added[0].palette.primary);
        return [...prev, ...added];
      });
    } catch {
      toast("Could not generate more colors — try again.", "error");
    } finally {
      setGeneratingColors(false);
    }
  }
  // Pilot design direction (sample-derived material theme, chosen by random
  // deal + AI + user memory). Null when the pilot flag is off/legacy prompt.
  const [designTheme, setDesignTheme] = useState<DesignTheme | null>(null);
  const [designCandidates, setDesignCandidates] = useState<DesignThemeCandidate[]>([]);
  const [designReason, setDesignReason] = useState<string | null>(null);
  const [designSource, setDesignSource] = useState<string | null>(null);
  const [themeFeedback, setThemeFeedback] = useState<"liked" | "disliked" | null>(null);
  const [themeShuffling, setThemeShuffling] = useState(false);
  const [lintReport, setLintReport] = useState<DesignLintReport | null>(null);
  const [lintLoading, setLintLoading] = useState(false);
  const [lintBatchId, setLintBatchId] = useState<string | null>(null);
  const [lintTick, setLintTick] = useState(0);
  const [lintCheckedAt, setLintCheckedAt] = useState<string | null>(null);
  // Platform switch: "mobile" | "web" | null (AI decides). Flipping it
  // swaps the stack lock + the two platform-determined decisions together.
  const [platform, setPlatform] = useState<AppPlatform | null>(null);
  const [techDecisions, setTechDecisions] = useState<Record<string, string>>({});
  const [platformConfirm, setPlatformConfirm] = useState<AppPlatform | null>(null);
  const [platformSwitching, setPlatformSwitching] = useState(false);
  const [platformMessage, setPlatformMessage] = useState<string | null>(null);
  const [platformError, setPlatformError] = useState<string | null>(null);
  const [overrides, setOverrides] = useState<Record<string, boolean>>({});
  const [loadedStorageKey, setLoadedStorageKey] = useState<string | null>(null);
  const [aiResults, setAiResults] = useState<Record<number, { covered: boolean; matchedFile: string | null; reason: string }>>({});
  const [analyzing, setAnalyzing] = useState(false);
  const analyzingRef = useRef(false);
  analyzingRef.current = analyzing;
  // Bumped whenever the uploads list is (re)loaded or refreshed — including an
  // in-place content update from a lint-fix sync whose ids/timestamps did not
  // change — so the coverage freshness check re-runs.
  const [coverageTick, setCoverageTick] = useState(0);
  const autoAnalyzedRef = useRef<string | null>(null);
  const [analyzeError, setAnalyzeError] = useState("");
  const [dragOver, setDragOver] = useState(false);
  const [copiedRec, setCopiedRec] = useState<number | null>(null);
  const [copiedAllRecs, setCopiedAllRecs] = useState(false);
  const [copiedMissing, setCopiedMissing] = useState(false);

  // Preview viewer state.
  const [previewOpen, setPreviewOpen] = useState(false);
  const [previewIndex, setPreviewIndex] = useState(0);
  const [previewMode, setPreviewMode] = useState<"phone" | "desktop">("phone");
  const [previewContents, setPreviewContents] = useState<Record<string, string>>({});
  const [previewItems, setPreviewItems] = useState<(DesignUpload & { isScreenshot: boolean })[]>([]);
  const [previewLoading, setPreviewLoading] = useState(false);

  async function analyzeWithAi(opts: { silent?: boolean } = {}): Promise<boolean> {
    if (analyzing) return false;
    setAnalyzing(true);
    if (!opts.silent) setAnalyzeError("");
    try {
      const r = await apiFetch("/api/design/analyze-coverage", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        // Send the selected version's key so the analysis judges the
        // screens on display, not the latest uploads across all versions.
        body: JSON.stringify({ projectId, versionKey }),
      });
      const d = await readJson<{
        results: { covered: boolean; matchedFile: string | null; reason: string }[];
        sig?: string;
        versionKey?: string;
        error?: string;
      }>(r, "Analysis timed out — try again.");
      if (!r.ok) throw new Error(d.error || "Analysis failed");
      const next: Record<number, { covered: boolean; matchedFile: string | null; reason: string }> = {};
      d.results.forEach((res: { covered: boolean; matchedFile: string | null; reason: string }, i: number) => {
        next[i] = res;
      });
      setAiResults(next);
      // Clear manual overrides so AI results show; user can re-override after.
      setOverrides({});
      // The route persists the verdicts WITH the signature of what it judged
      // (Project.coverageAi[versionKey] = {sig, at, results}) — no client PATCH.
      return true;
    } catch (err) {
      if (opts.silent) {
        console.warn("[coverage] auto-refresh failed:", err);
      } else {
        setAnalyzeError(err instanceof Error ? err.message : "Analysis failed");
      }
      return false;
    } finally {
      setAnalyzing(false);
    }
  }


  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  // Item 9: project-wide AI token usage, shown muted in the header.
  const [tokensUsed, setTokensUsed] = useState<string | null>(null);

  const loadUploads = useCallback(async () => {
    try {
      const res = await apiFetch(`/api/uploads?projectId=${projectId}`);
      const data = await res.json();
      setUploads(data.uploads ?? []);
      setCoverageTick((n) => n + 1);
    } catch {
      // ignore
    }
  }, [projectId]);

  const loadLint = useCallback(async (): Promise<DesignLintReport | null> => {
    setLintLoading(true);
    try {
      const res = await apiFetch(`/api/design/lint?projectId=${projectId}`, undefined, { redirectOn401: false });
      if (res.ok) {
        const data = (await res.json().catch(() => ({}))) as {
          report?: DesignLintReport;
          batchId?: string | null;
        };
        const report = data.report ?? null;
        setLintReport(report);
        setLintBatchId(data.batchId ?? null);
        setLintCheckedAt(
          new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" })
        );
        return report;
      }
      return null;
    } catch {
      /* lint is advisory */
      return null;
    } finally {
      setLintLoading(false);
    }
  }, [projectId]);

  const load = useCallback(async () => {
    try {
      const res = await apiFetch(`/api/stitch-prompt?projectId=${projectId}`);
      const data = await res.json();
      const existing = data.prompt ?? null;
      setPrompt(existing);
      setFeatures(Array.isArray(data.features) ? data.features : []);
      setIdea(data.idea ?? null);
      setPalette(data.palette ?? null);
      setPaletteCandidates(Array.isArray(data.paletteCandidates) ? data.paletteCandidates : []);
      setDesignTheme(data.designTheme ?? null);
      setDesignCandidates(Array.isArray(data.designCandidates) ? data.designCandidates : []);
      setDesignReason(data.designDirectionReason ?? null);
      setDesignSource(data.designDirectionSource ?? null);
      setPlatform(
        data.platform === "mobile" || data.platform === "web" || data.platform === "desktop"
          ? data.platform
          : platformFromPrompt(data.promptPlatform ?? null)
      );
      // Persisted last design review per version (Synthesis Scorecard).
      try {
        const stored: unknown = data.designReviewAi ? JSON.parse(data.designReviewAi) : {};
        if (stored && typeof stored === "object" && !Array.isArray(stored)) {
          setReviewByVersion(
            stored as Record<string, { review: StitchReview; alignmentScore: number; at?: string }>
          );
        }
      } catch {
        // malformed stored reviews — ignore, the scorecard simply starts empty
      }
      setTechDecisions(parseTechDecisions(data.techDecisions ?? null));
      // No prompt yet → generate it automatically; it's a required step.
      if (!existing) {
        setGenerating(true);
        try {
          const gen = await apiFetch("/api/stitch-prompt", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ projectId }),
          });
          const genData = await readJson<{
            prompt: StitchPrompt;
            error?: string;
            designTheme?: DesignTheme | null;
            designCandidates?: DesignThemeCandidate[];
            designDirectionReason?: string | null;
            designDirectionSource?: string | null;
          }>(gen, "Generation timed out — try again.");
          if (!gen.ok) throw new Error(genData.error || "Generation failed.");
          setPrompt(genData.prompt);
          setDesignTheme(genData.designTheme ?? null);
          setDesignCandidates(Array.isArray(genData.designCandidates) ? genData.designCandidates : []);
          setDesignReason(genData.designDirectionReason ?? null);
          setDesignSource(genData.designDirectionSource ?? null);
        } catch (err) {
          setError(err instanceof Error ? err.message : "Something went wrong.");
        } finally {
          setGenerating(false);
        }
      }
    } catch {
      // ignore — treat as no prompt yet
    } finally {
      setLoading(false);
    }
  }, [projectId]);

  useEffect(() => {
    void loadLint();
  }, [loadLint, uploads.length, lintTick]);

  useEffect(() => {
    load();
    loadUploads();
    // Item 9: project-wide AI token usage (advisory — the page works without it).
    apiFetch(`/api/usage?projectId=${projectId}`)
      .then(async (r) => {
        if (!r.ok) return;
        const d = await r.json().catch(() => null);
        // Hide the counter for a project with no logged AI usage yet (it reads
        // "0 tokens used" otherwise).
        const meaningful =
          d &&
          typeof d.display === "string" &&
          (typeof d.tokens !== "number" || d.tokens > 0);
        setTokensUsed(meaningful ? d.display : null);
      })
      .catch(() => {
        // ignore
      });
  }, [load, loadUploads, projectId]);

  async function generate(shuffleTheme = false, themeId?: string, palettePrimary?: string, customPalette?: Palette) {
    setGenerating(true);
    setThemeShuffling(shuffleTheme);
    setError(null);
    try {
      const res = await apiFetch("/api/stitch-prompt", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId, ...(shuffleTheme ? { shuffleTheme: true } : {}), ...(themeId ? { themeId } : {}), ...(palettePrimary ? { palettePrimary } : {}), ...(customPalette ? { customPalette } : {}) }),
      });
      const data = await readJson<{
        prompt: StitchPrompt;
        error?: string;
        designTheme?: DesignTheme | null;
        designCandidates?: DesignThemeCandidate[];
        designDirectionReason?: string | null;
        designDirectionSource?: string | null;
        palette?: Palette | null;
        paletteCandidates?: Array<{ palette: Palette; score: number }>;
      }>(res, "Generation timed out — try again.");
      if (!res.ok) throw new Error(data.error || "Generation failed.");
      setPrompt(data.prompt);
      setDesignTheme(data.designTheme ?? null);
      setDesignCandidates(Array.isArray(data.designCandidates) ? data.designCandidates : []);
      setDesignReason(data.designDirectionReason ?? null);
      setDesignSource(data.designDirectionSource ?? null);
      if (data.palette) setPalette(data.palette);
      if (Array.isArray(data.paletteCandidates)) setPaletteCandidates(data.paletteCandidates);
      if (shuffleTheme) {
        setThemeFeedback(null);
        toast("Design theme shuffled — prompt regenerated.", "success");
      }
      if (themeId || palettePrimary || customPalette) {
        setThemeFeedback(null);
        toast("Colors locked — prompt regenerated with your pick.", "success");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong.");
    } finally {
      setGenerating(false);
      setThemeShuffling(false);
    }
  }

  async function submitThemeFeedback(feedback: "liked" | "disliked") {
    if (!designTheme) return;
    setThemeFeedback(feedback);
    try {
      const res = await apiFetch("/api/design-theme/feedback", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId, themeId: designTheme.id, feedback }),
      });
      if (!res.ok) throw new Error("Could not save theme feedback.");
      toast(feedback === "liked" ? "Theme remembered as liked." : "Theme remembered as disliked.", "success");
    } catch {
      setThemeFeedback(null);
      toast("Could not save theme feedback.", "error");
    }
  }

  // Flip the project between native mobile and web. One PATCH carries the
  // platform + the matching stack lock + the two platform-determined
  // decisions (frontend, hosting); every other decision stays as it is,
  // and the designs + docs are untouched — they just become stale until
  // regenerated for the new platform.
  async function switchPlatform(target: AppPlatform) {
    if (platformSwitching || platform === target) return;
    setPlatformSwitching(true);
    setPlatformError(null);
    setPlatformMessage(null);
    try {
      const merged = {
        ...techDecisions,
        ...PLATFORM_DECISIONS[target],
      };
      const res = await apiFetch(`/api/projects/${projectId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          platform: target,
          stackLock: PLATFORM_STACKS[target],
          techDecisions: JSON.stringify(merged),
        }),
      });
      // Local readJson (defined above): throws a clean message when the
      // response isn't JSON instead of a raw parse crash.
      const data = await readJson<{
        project?: { techDecisions?: string | null };
        error?: string;
      }>(res, "Switch timed out — try again.");
      if (!res.ok) throw new Error(data.error || "Switch failed.");
      setPlatform(target);
      setTechDecisions(parseTechDecisions(data.project?.techDecisions));
      setPlatformConfirm(null);
      setPlatformMessage(
        `Switched to ${PLATFORM_LABELS[target]}. Stack lock and the Frontend + Hosting decisions now follow it. Regenerate the prompt below for ${PLATFORM_LABELS[target]} screens, then re-run Generate All on the Docs page — the docs and designs were made for the old platform. You can switch back the same way.`
      );
    } catch (err) {
      setPlatformError(err instanceof Error ? err.message : "Switch failed.");
    } finally {
      setPlatformSwitching(false);
    }
  }

  async function copyPrompt(): Promise<boolean> {
    if (!prompt) return false;
    try {
      await navigator.clipboard.writeText(prompt.promptText);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
      return true;
    } catch {
      setError("Clipboard blocked — select the text and copy manually.");
      return false;
    }
  }

  async function refreshStitchStatus(): Promise<boolean> {
    try {
      const res = await apiFetch("/api/me/stitch-config");
      if (res.status === 401) return false;
      const json = (await res.json().catch(() => ({}))) as {
        stitch?: {
          connected: boolean;
          source?: "yours" | "shared" | "env" | null;
          ownKeyUnreadable?: boolean;
          sharedKeyUnreadable?: boolean;
        };
      };
      const connected = !!json.stitch?.connected;
      setStitchConnected(connected);
      setStitchSource(json.stitch?.source ?? null);
      setStitchKeyUnreadable({
        own: !!json.stitch?.ownKeyUnreadable,
        shared: !!json.stitch?.sharedKeyUnreadable,
      });
      return connected;
    } catch {
      setStitchConnected(false);
      return false;
    }
  }

  /** Detach the linked Stitch project (bad link / another Stitch account). */
  async function unlinkStitchProject() {
    if (!prompt?.id || unlinkingStitch) return;
    generateWatchRef.current += 1;
    setUnlinkingStitch(true);
    setError(null);
    setGenNotice(null);
    try {
      const res = await apiFetch("/api/stitch/unlink", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId, promptId: prompt.id }),
      });
      const json = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(json.error || "Could not unlink the Stitch project.");
      setPrompt((cur) =>
        cur
          ? { ...cur, stitchProjectId: null, generatedAt: null, generatingAt: null }
          : cur
      );
      toast(
        "Stitch project unlinked — imported screens stay; Send to Stitch (auto) creates a fresh Stitch project.",
        "success"
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not unlink the Stitch project.");
    } finally {
      setUnlinkingStitch(false);
    }
  }

  useEffect(() => {
    void refreshStitchStatus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // A fresh import dialog starts without the previous attempt's error.
  useEffect(() => {
    if (importOpen) setImportError(null);
  }, [importOpen]);

  // Cancel any background "wait for Stitch to finish" watcher on unmount.
  useEffect(() => {
    return () => {
      generateWatchRef.current += 1;
    };
  }, []);

  /** Reload uploads and reset version selection — shared by every
   *  import path (auto-generate, link import, sync, ZIP upload). */
  async function refreshUploads(): Promise<void> {
    const listRes = await apiFetch(`/api/uploads?projectId=${projectId}`);
    const list = await readJson<{ uploads?: DesignUpload[] }>(listRes, "Could not refresh uploads.");
    if (Array.isArray(list.uploads)) {
      setUploads(list.uploads);
      setLintTick((n) => n + 1);
      // New / updated screens (sync, import, lint-fix edits) — re-check whether
      // the coverage verdicts still match what is on screen.
      setCoverageTick((n) => n + 1);
    }
    setSelectedKey(null);
  }

  /**
   * Re-read just the StitchPrompt row (linked Stitch project id, generated
   * batch/date, claim state). A generation persists the fresh project link
   * as soon as Stitch creates it — even when the browser's request is cut
   * before the run finishes — so refreshing this updates the project id and
   * "generated" line in place instead of requiring a page reload.
   */
  async function refreshPrompt(): Promise<StitchPrompt | null> {
    try {
      const res = await apiFetch(`/api/stitch-prompt?projectId=${projectId}`, undefined, {
        redirectOn401: false,
      });
      if (!res.ok) return null;
      const data = (await res.json().catch(() => ({}))) as { prompt?: StitchPrompt | null };
      if (data.prompt) {
        setPrompt(data.prompt);
        return data.prompt;
      }
      return null;
    } catch {
      return null;
    }
  }

  /**
   * Stitch keeps designing server-side when our request loses its connection
   * (serverless/platform cut ~90s; generation takes 2–4 min). Poll the normal
   * sync endpoint every 25s for up to 5 minutes and import the finished
   * screens automatically; a manual Send to Stitch / Sync / Unlink cancels it.
   */
  /** Read the server-side Stitch import progress (prompted vs imported). */
  async function refreshStitchProgress(): Promise<StitchProgress | null> {
    if (!projectId) return null;
    try {
      const res = await apiFetch(`/api/stitch/progress?projectId=${projectId}`, undefined, {
        redirectOn401: false,
      });
      if (!res.ok) return null;
      const json = (await res.json().catch(() => ({}))) as { progress?: StitchProgress };
      if (json.progress) {
        setStitchProgress(json.progress);
        return json.progress;
      }
    } catch {
      /* progress is advisory — retry on the next poll */
    }
    return null;
  }

  /**
   * Stitch keeps designing server-side when our request loses its connection
   * or returns its first screen early (generation takes 2–5 min). Poll every
   * 30s for up to 10 minutes and keep importing until every prompted screen
   * has arrived (or Stitch reports it is no longer developing). A manual Send
   * to Stitch / Sync / Unlink cancels it.
   */
  const STITCH_WATCH_INTERVAL_MS = 30_000;
  const STITCH_WATCH_ATTEMPTS = 20;
  async function watchForGeneratedScreens(token: number) {
    let resumeAttempted = false;
    for (let attempt = 0; attempt < STITCH_WATCH_ATTEMPTS; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, STITCH_WATCH_INTERVAL_MS));
      if (generateWatchRef.current !== token) return;
      try {
        const res = await apiFetch("/api/stitch/sync", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ projectId, ideaId: docsIdeaId }),
        });
        if (generateWatchRef.current !== token) return;
        if (!res.ok) return; // 409 (no link/key) or server error — stop quietly
        const json = (await res.json().catch(() => ({}))) as {
          imported?: number;
          updated?: number;
          developing?: boolean;
          expected?: number;
          importedTotal?: number;
          deadGeneration?: boolean;
          missing?: number;
          progress?: StitchProgress;
        };
        const arrived = (json.imported ?? 0) + (json.updated ?? 0);
        const progress = json.progress ?? (await refreshStitchProgress());
        if (arrived > 0) {
          await refreshUploads();
          await refreshPrompt();
        }
        if (progress?.developing || json.developing) {
          // Screens are still arriving — never stop at the first one; show the
          // honest "X of Y imported" state and keep polling.
          const message =
            progress?.message ??
            `Stitch is developing screens… ${json.importedTotal ?? 0} of ${json.expected ?? 0} imported`;
          setGenNotice({ kind: "info", text: message });
          continue;
        }
        if (progress && progress.linked) {
          await refreshUploads();
          const fresh = await refreshPrompt();
          const incomplete =
            progress.expected > 0 && progress.imported < progress.expected;
          if (incomplete) {
            // Dead/partial generation (Stitch stopped before every prompted
            // screen arrived): auto-resume ONCE in the same linked project,
            // then report the exact missing count + reason honestly if it
            // still didn't finish.
            if (!resumeAttempted) {
              resumeAttempted = true;
              setGenNotice({
                kind: "info",
                text: `Stitch stopped at ${progress.imported} of ${progress.expected} screens — resuming the remaining ${progress.expected - progress.imported} once…`,
              });
              try {
                const retry = await apiFetch("/api/stitch/generate", {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({
                    projectId,
                    ideaId: docsIdeaId,
                    ...(prompt?.id ? { promptId: prompt.id } : {}),
                  }),
                });
                if (retry.ok) {
                  await refreshUploads();
                  await refreshPrompt();
                  const after = await refreshStitchProgress();
                  if (after && after.expected > 0 && after.imported >= after.expected) {
                    setGenNotice(null);
                    setError(null);
                    toast(`Stitch finished — ${after.imported} of ${after.expected} screens imported.`, "success");
                    return;
                  }
                  if (after?.developing) {
                    setGenNotice({ kind: "info", text: after.message });
                    continue;
                  }
                }
              } catch {
                /* fall through to the honest error below */
              }
            }
            const deadText =
              progress.message ||
              `Stitch stopped at ${progress.imported} of ${progress.expected} screens — ${progress.expected - progress.imported} missing and no generation is running.`;
            setGenNotice({ kind: "warn", text: deadText });
            setError(deadText);
            return;
          }
          setGenNotice(null);
          setError(null);
          if (arrived > 0 || progress.imported > 0) {
            toast(
              arrived > 0
                ? `Stitch finished — ${arrived} screen${arrived === 1 ? "" : "s"} imported${
                    fresh?.stitchProjectId ? ` from project ${fresh.stitchProjectId}` : ""
                  }. ${progress.message}`
                : progress.message,
              "success"
            );
          }
          return;
        }
      } catch {
        /* transient network hiccup — keep waiting */
      }
    }
    if (generateWatchRef.current === token) {
      const progress = await refreshStitchProgress();
      const text =
        progress && progress.expected > 0 && progress.imported < progress.expected
          ? progress.message
          : "Stitch hasn't reported all the screens yet. Click Sync from Stitch to pull whatever has arrived — it won't start a new design.";
      setGenNotice({ kind: "warn", text });
      if (progress && progress.expected > 0 && progress.imported < progress.expected) {
        setError(text);
      }
    }
  }

  async function runAutoGenerate(
    addendum?: string
  ): Promise<{ ok: boolean; error?: string; canvasRetained?: boolean; imported?: number }> {
    if (!docsIdeaId || autoGenerating) {
      return { ok: false, error: "A Stitch generation is already running." };
    }
    const watchToken = ++generateWatchRef.current;
    const previousProjectId = prompt?.stitchProjectId ?? null;
    setAutoGenerating(true);
    setError(null);
    setGenNotice(null);
    try {
      const res = await apiFetch("/api/stitch/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId,
          ideaId: docsIdeaId,
          // The prompt this run belongs to. Fixes point at this id, so the
          // revision lands in the same Stitch project instead of a new build.
          ...(prompt?.id ? { promptId: prompt.id } : {}),
          ...(addendum ? { addendum } : {}),
        }),
        // Stitch generation is slow and the SDK retries: a real run took
        // 324s on this project. Wait up to 6 minutes, then stop rather than
        // leaving the button on "Sending…" forever.
        signal: AbortSignal.timeout(360_000),
      });
      const json = (await res.json().catch(() => ({}))) as {
        error?: string;
        needsKey?: boolean;
        needsLink?: boolean;
        staleLink?: boolean;
        generating?: boolean;
        developing?: boolean;
        jobId?: string;
        imported?: number;
        alreadyGenerated?: boolean;
        canvasRetained?: boolean;
      };
      if (res.status === 409 && json.needsKey) {
        setConnectIntent("generate");
        setConnectOpen(true);
        return { ok: false, error: "Stitch is not connected — add your key to send fixes." };
      }
      if (res.status === 409 && json.developing) {
        // Fix send arrived while Stitch is still developing: not an error —
        // keep the user in the waiting state and resume the watcher.
        const progress = await refreshStitchProgress();
        const text =
          progress?.message ??
          json.error ??
          "Stitch is still developing screens — checking automatically.";
        setGenNotice({ kind: "info", text });
        void watchForGeneratedScreens(watchToken);
        return { ok: false, error: text };
      }
      if (res.status === 409 && json.generating) {
        // Already running server-side (e.g. the previous click's request was
        // cut by the platform while Stitch kept designing): not an error.
        const fresh = await refreshPrompt();
        const progress = await refreshStitchProgress();
        const text =
          progress?.message ??
          `Stitch is still designing${
            fresh?.stitchProjectId ? ` in project ${fresh.stitchProjectId}` : ""
          }. Checking automatically — the screens import here as soon as Stitch finishes (you can also click Send to Stitch (auto) again).`;
        setGenNotice({ kind: "info", text });
        void watchForGeneratedScreens(watchToken);
        return { ok: false, error: text };
      }
      if (!res.ok) {
        if (json.needsLink) void refreshStitchStatus();
        throw new Error(json.error || "Stitch generation failed.");
      }
      // Imported screens are live: refresh the uploads list so preview
      // and the coverage audit pick up the new batch immediately.
      await refreshUploads();
      // The route may have cleared a dead link, created a fresh Stitch
      // project or moved generatedBatchId/generatedAt — pull the prompt row
      // so the linked project id and date update without a page reload.
      const fresh = await refreshPrompt();
      const newProjectId =
        fresh?.stitchProjectId && fresh.stitchProjectId !== previousProjectId
          ? fresh.stitchProjectId
          : null;
      // An edit run answers canvasRetained=false when the edits were imported
      // here but Stitch's project canvas still points at the old screens —
      // say so plainly instead of implying Stitch holds the fixes.
      if (json.canvasRetained === false) {
        setGenNotice({
          kind: "warn",
          text: "Fixes were applied to the screens imported here, but Stitch's project canvas still shows the previous screens. The next Check if applied will not overwrite these improved local screens — send the fixes again if Stitch still hasn't taken them.",
        });
      }
      toast(
        json.alreadyGenerated
          ? `Already generated for this prompt — ${json.imported ?? 0} screens imported earlier, no regeneration.`
          : `Design imported from Stitch (${json.imported ?? 0} screens)${
              newProjectId ? ` — Stitch project ${newProjectId}` : ""
            } - preview and coverage updated.`,
        "success"
      );
      // Stitch routinely returns its first screen before the rest: read the
      // progress and keep watching until every prompted screen has arrived.
      const after = await refreshStitchProgress();
      if (after?.developing) {
        setGenNotice({ kind: "info", text: after.message });
        void watchForGeneratedScreens(watchToken);
      }
      return {
        ok: true,
        canvasRetained: json.canvasRetained,
        imported: json.imported,
      };
    } catch (err) {
      const aborted =
        err instanceof DOMException && (err.name === "TimeoutError" || err.name === "AbortError");
      const message = err instanceof Error ? err.message : "";
      // Network-level failure ("Failed to fetch" in Chrome, "Load failed" in
      // Safari, "NetworkError..." in Firefox): the serverless request was cut
      // while Stitch kept working. Refresh the prompt to show the fresh link
      // and watch for the finished screens — never surface the raw fetch error.
      const networkDrop =
        err instanceof TypeError ||
        /failed to fetch|networkerror|load failed|network request failed|network error/i.test(
          message
        );
      if (aborted || networkDrop) {
        const fresh = await refreshPrompt();
        void refreshStitchStatus();
        setGenNotice({
          kind: "warn",
          text: fresh?.stitchProjectId
            ? `The connection dropped before Stitch finished, but the request is saved${
                fresh.stitchProjectId !== previousProjectId
                  ? ` — fresh Stitch project ${fresh.stitchProjectId} is linked`
                  : ` — project ${fresh.stitchProjectId} stays linked`
              }. Stitch keeps designing in the background (2–4 min); checking automatically and importing the finished screens here. You can also click Send to Stitch (auto) again to resume the import.`
            : "The connection dropped before Stitch answered. The job was saved — wait a minute, then click Send to Stitch (auto) again; it imports the finished screens without starting a new design.",
        });
        if (fresh?.stitchProjectId) void watchForGeneratedScreens(watchToken);
        return {
          ok: false,
          error: fresh?.stitchProjectId
            ? `The connection dropped before Stitch finished — project ${fresh.stitchProjectId} stays linked and finished screens import automatically.`
            : "The connection dropped before Stitch answered — click Send to Stitch (auto) again to resume.",
        };
      }
      setError(message || "Stitch generation failed.");
      return { ok: false, error: message || "Stitch generation failed." };
    } finally {
      setAutoGenerating(false);
    }
  }

  /**
   * Pull new screens from the LINKED Stitch project (by stored ID) —
   * no regeneration, no link pasting. Auto runs (page load / tab
   * refocus) stay silent unless something actually arrives; manual
   * clicks always report back.
   */
  async function syncFromStitch(
    manual: boolean,
    quiet = false
  ): Promise<{ imported: number; updated: number; kept: number } | null> {
    if (!docsIdeaId || syncingStitch) return null;
    lastSyncRef.current = Date.now();
    setSyncingStitch(true);
    try {
      const res = await apiFetch("/api/stitch/sync", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId, ideaId: docsIdeaId, force: manual }),
      });
      const json = (await res.json().catch(() => ({}))) as {
        error?: string;
        needsKey?: boolean;
        needsLink?: boolean;
        staleLink?: boolean;
        imported?: number;
        updated?: number;
        kept?: number;
        noScreens?: boolean;
        canvasDedupe?: {
          collapsed: number;
          canvas: number;
          ok: boolean;
          duplicates?: string[];
        };
        developing?: boolean;
        deadGeneration?: boolean;
        incomplete?: boolean;
        missing?: number;
        expected?: number;
        progress?: StitchProgress;
      };
      if (json.progress) setStitchProgress(json.progress);
      if (res.status === 409) {
        if (json.needsKey) {
          if (manual) {
            setConnectIntent("generate");
            setConnectOpen(true);
          }
          return null;
        }
        if (json.needsLink && json.staleLink) {
          // Linked project can't be read with the current key: show the
          // guidance (and the Unlink button next to the project id) instead
          // of silently retrying the same dead link on every refocus.
          if (!quiet || manual) {
            setError(json.error || "The linked Stitch project isn't reachable with the current Stitch key.");
          }
          return null;
        }
        if (manual) {
          if (json.needsLink) setImportOpen(true);
        }
        return null;
      }
      if (!res.ok) {
        if (manual) setError(json.error || "Sync failed.");
        return null;
      }
      const imported = json.imported ?? 0;
      const updated = json.updated ?? 0;
      const kept = json.kept ?? 0;
      const dupTitles = json.canvasDedupe?.duplicates?.length
        ? ` (${json.canvasDedupe.duplicates.slice(0, 5).join(", ")})`
        : "";
      const dedupeNote = json.canvasDedupe?.collapsed
        ? ` Collapsed ${json.canvasDedupe.collapsed} duplicate canvas screen${
            json.canvasDedupe.collapsed === 1 ? "" : "s"
          } in Stitch${dupTitles}.`
        : json.canvasDedupe?.duplicates?.length
          ? ` Stitch canvas still has duplicate cards${dupTitles} — the next sync will collapse them onto the edited revision.`
          : "";
      const keptNote =
        kept > 0
          ? ` Kept ${kept} improved local screen${kept === 1 ? "" : "s"} — Stitch still has the older version${kept === 1 ? "" : "s"}.`
          : "";
      if (imported > 0 || updated > 0) {
        // A manual/auto Sync that landed screens supersedes the watcher.
        generateWatchRef.current += 1;
        setGenNotice(null);
        setError(null);
        await refreshUploads();
        const fresh = await refreshPrompt();
        if (!quiet) {
          toast(
            imported > 0
              ? `${imported} new screen${imported === 1 ? "" : "s"} imported from Stitch${
                  fresh?.stitchProjectId ? ` (project ${fresh.stitchProjectId})` : ""
                }.${keptNote}${dedupeNote}`
              : `${updated} screen${updated === 1 ? "" : "s"} refreshed from Stitch.${keptNote}${dedupeNote}`,
            "success"
          );
        }
      } else if (manual && !quiet) {
        const developing = Boolean(json.developing || json.progress?.developing);
        const expected = json.progress?.expected ?? json.expected ?? 0;
        const importedTotal = json.progress?.imported ?? 0;
        const incomplete =
          !developing && expected > 0 && importedTotal < expected;
        const incompleteText =
          (json.progress?.message ??
            `Stitch has ${importedTotal} of ${expected} screens — ${expected - importedTotal} missing and no generation is running.`) +
          dedupeNote;
        toast(
          developing
            ? json.progress?.message ??
                "Stitch is still developing screens — checking again shortly."
            : incomplete
              ? incompleteText
              : json.noScreens
                ? "Stitch has no screens listed yet and no generation is running — click “Send to Stitch (auto)” to generate the first design."
                : kept > 0
                  ? `Stitch's screens are older than ${kept} improved local screen${kept === 1 ? "" : "s"} — kept the local copies, nothing was overwritten.${dedupeNote}`
                  : `Everything is already up to date.${dedupeNote}`,
          incomplete ? "error" : "success"
        );
        if (incomplete) setError(incompleteText);
      }
      // A linked project that is still developing keeps polling until the
      // remaining screens arrive — a Sync click never ends the wait early.
      if (json.developing || json.progress?.developing) {
        const token = ++generateWatchRef.current;
        setGenNotice({
          kind: "info",
          text:
            json.progress?.message ??
            "Stitch is developing screens — checking again shortly.",
        });
        void watchForGeneratedScreens(token);
      }
      return { imported, updated, kept };
    } catch {
      if (manual) setError("Sync failed. Try again.");
      return null;
    } finally {
      setSyncingStitch(false);
    }
  }

  // Silent auto-sync once per linked project on load, then on refocus
  // (throttled) — the "generated in Stitch, back here, it's pulled" loop.
  useEffect(() => {
    const sid = prompt?.stitchProjectId;
    if (!stitchConnected || !sid) return;
    if (autoSyncedForRef.current !== sid) {
      autoSyncedForRef.current = sid;
      void syncFromStitch(false);
    }
    const onVis = () => {
      if (document.visibilityState !== "visible") return;
      if (Date.now() - lastSyncRef.current < 10_000) return;
      void syncFromStitch(false);
    };
    document.addEventListener("visibilitychange", onVis);
    return () => document.removeEventListener("visibilitychange", onVis);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stitchConnected, prompt?.stitchProjectId]);

  // Persisted Stitch import progress (prompted vs imported screens): keeps the
  // waiting state honest across reloads and after screens arrive.
  useEffect(() => {
    if (!prompt?.stitchProjectId) {
      setStitchProgress(null);
      return;
    }
    void refreshStitchProgress();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [prompt?.stitchProjectId, prompt?.generatingAt, uploads.length]);

  async function saveStitchKeyAndContinue() {
    const key = connectKey.trim();
    if (!key || connectBusy) return;
    setConnectBusy(true);
    setConnectError("");
    try {
      const res = await apiFetch("/api/me/stitch-config", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ apiKey: key }),
      });
      const json = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(json.error || "Could not connect Stitch.");
      setConnectKey("");
      setConnectOpen(false);
      setStitchConnected(true);
      setStitchSource("yours");
      setStitchKeyUnreadable({ own: false, shared: false });
      const intent = connectIntent;
      setConnectIntent("generate");
      if (intent === "import") {
        toast("Stitch connected. Importing the screens…", "success");
        // Continue automatically — retry the import that asked for the key.
        void importFromStitchLink();
      } else {
        toast("Stitch connected. Generating your design…", "success");
        // Continue automatically — the job the user asked for resumes now.
        void runAutoGenerate();
      }
    } catch (err) {
      setConnectError(err instanceof Error ? err.message : "Could not connect Stitch.");
    } finally {
      setConnectBusy(false);
    }
  }

  /** Import screens from an already-generated Stitch project by link —
   *  no regeneration. Missing screens are added; existing ones skipped. */
  async function importFromStitchLink(urlOverride?: string) {
    const url = (urlOverride ?? importUrl).trim();
    if (!url || importingLink || !docsIdeaId) return;
    setImportingLink(true);
    setImportError(null);
    setError(null);
    try {
      const res = await apiFetch("/api/stitch/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId, ideaId: docsIdeaId, stitchUrl: url }),
      });
      const json = (await res.json().catch(() => ({}))) as {
        error?: string;
        needsKey?: boolean;
        needsLink?: boolean;
        imported?: number;
        skipped?: number;
        canvasDedupe?: { collapsed: number; duplicates?: string[] };
      };
      if (res.status === 409 && (json.needsKey || json.needsLink)) {
        // No key, or the current key (e.g. the shared app key) cannot see this
        // project: ask for the Stitch key of the account that owns it and retry
        // the same import as soon as the key is saved.
        setImportError(
          json.error ||
            (json.needsKey
              ? "Stitch is not connected yet. Add your Stitch API key to import by link."
              : "This Stitch project needs the API key of the account that owns it.")
        );
        setConnectIntent("import");
        setConnectOpen(true);
        return;
      }
      if (!res.ok) throw new Error(json.error || "Import failed.");
      await refreshUploads();
      setImportUrl("");
      setImportError(null);
      setImportOpen(false);
      toast(
        json.imported
          ? `Imported ${json.imported} screens from Stitch${json.skipped ? ` (${json.skipped} already here)` : ""}.${
              json.canvasDedupe?.collapsed
                ? ` Collapsed ${json.canvasDedupe.collapsed} duplicate canvas screen${
                    json.canvasDedupe.collapsed === 1 ? "" : "s"
                  } in Stitch.`
                : ""
            }`
          : "Those screens are already imported — nothing new to add.",
        "success"
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : "Import failed.";
      setError(message);
      setImportError(message);
    } finally {
      setImportingLink(false);
    }
  }


  async function copyRecommendation(i: number, text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedRec(i);
      setTimeout(() => setCopiedRec((cur) => (cur === i ? null : cur)), 2000);
    } catch {
      setError("Clipboard blocked — select the text and copy manually.");
    }
  }

  // One tap copies every uncovered feature as a single numbered block, so
  // the whole missing list can be pasted into Stitch at once — same idea
  // as "Copy all fixes" on the review. The AI reason rides along in
  // brackets when there is one, so Stitch sees why each one is missing.
  /** Missing features written as EDITS for the existing Stitch screens. */
  function buildCoverageFixPrompt(): string {
    const missing = coverage.filter((c) => !c.covered);
    if (missing.length === 0) return "";
    return [
      "Edit the existing screens so they cover these missing features (update the screens in place — do not create new screens):",
      ...missing.map(
        (c, i) => `${i + 1}. ${c.feature}${c.aiReason ? ` (${c.aiReason})` : ""}`
      ),
    ].join("\n");
  }

  async function sendCoverageFixesToStitch() {
    const block = buildCoverageFixPrompt();
    if (!block) return;
    await runAutoGenerate(block);
  }

  async function copyMissingFeatures() {
    const block = buildCoverageFixPrompt();
    if (!block) return;
    try {
      await navigator.clipboard.writeText(block);
      setCopiedMissing(true);
      setTimeout(() => setCopiedMissing(false), 2000);
    } catch {
      setError("Clipboard blocked — select the text and copy manually.");
    }
  }

  // One tap copies every recommendation as a single numbered block, so the
  // whole fix list can be pasted into Stitch at once.
  async function copyAllRecommendations() {
    if (!review?.recommendations?.length) return;
    const block = `Please apply these fixes to the design:\n${review.recommendations
      .map((r, i) => `${i + 1}. ${r}`)
      .join("\n")}`;
    try {
      await navigator.clipboard.writeText(block);
      setCopiedAllRecs(true);
      setTimeout(() => setCopiedAllRecs(false), 2000);
    } catch {
      setError("Clipboard blocked — select the text and copy manually.");
    }
  }

  /**
   * The review's gaps turned into instructions. Recommendations are already
   * written as fixes, so prefer them; gaps are the fallback.
   */
  function buildFixPrompt(): string {
    const items = review?.recommendations?.length ? review.recommendations : review?.gaps ?? [];
    if (!items.length) return "";
    return items.map((item, i) => `${i + 1}. ${item}`).join("\n");
  }

  /** Copy the fix list for pasting into the Stitch chat by hand. */
  async function copyFixPrompt() {
    const block = buildFixPrompt();
    if (!block) return;
    try {
      await navigator.clipboard.writeText(
        `Apply these fixes to the existing screens in place (do not create new screens):\n${block}`
      );
      toast("Fix list copied — paste it into the Stitch chat.");
    } catch {
      setError("Clipboard blocked — select the gaps above and copy them manually.");
    }
  }

  /**
   * Send the fixes to Stitch as a revision: the route calls `edit_screens` on
   * this project's existing screens (NOT generate), so the design is fixed in
   * place. The stored prompt is untouched; the addendum changes the
   * generation key, so the import replaces the old batch when it lands.
   */
  async function sendFixesToStitch() {
    const block = buildFixPrompt();
    if (!block) return;
    await runAutoGenerate(block);
  }

  /**
   * Group deterministic lint findings into one instruction per rule+suggestion
   * so the same issue repeated across screens is sent once with every screen
   * it affects.
   */
  /** One line per unnamed button — names the exact screen, section and element. */
  function buttonFixLines(
    findings: { file: string; snippet?: string; message: string; line?: number }[]
  ): string[] {
    return findings.map((f, i) => {
      const name = f.file.split(/[\\/]/).pop()?.replace(/\.html?$/i, "") || f.file;
      const snippet = (f.snippet ?? "").replace(/\s+/g, " ").slice(0, 140);
      const where = f.line ? `, line ${f.line}` : "";
      return `  ${i + 1}. Screen "${name}"${where}: ${f.message} Exact button: \`${snippet}\` — add aria-label="<action>" to that <button>.`;
    });
  }

  function buildLintFixPrompt(): string {
    const findings = lintReport?.findings ?? [];
    if (findings.length === 0) return "";
    const buttonFindings = findings.filter((f) => f.ruleId === "button-without-name");
    const others = findings.filter((f) => f.ruleId !== "button-without-name");
    const groups = new Map<
      string,
      {
        severity: string;
        message: string;
        suggestion: string;
        spots: { name: string; line?: number; snippet: string }[];
      }
    >();
    for (const f of others) {
      const key = `${f.severity}|${f.ruleId}|${f.suggestion}`;
      const name = f.file.split(/[\\/]/).pop()?.replace(/\.html?$/i, "") || f.file;
      let g = groups.get(key);
      if (!g) {
        g = { severity: f.severity, message: f.message, suggestion: f.suggestion, spots: [] };
        groups.set(key, g);
      }
      g.spots.push({
        name,
        line: f.line,
        snippet: (f.snippet ?? "").replace(/\s+/g, " ").trim().slice(0, 160),
      });
    }
    const all = Array.from(groups.values());
    const lines = [
      "Fix these design-quality issues found by local lint on the current screens:",
      "Each item names the screen, line number and the exact code to change — edit that code in place.",
    ];
    let n = 0;
    if (buttonFindings.length > 0) {
      lines.push(
        "",
        `Unnamed icon buttons (${buttonFindings.length}) — fix EACH button listed below. Every one MUST get aria-label="<the action it performs>" (or visible text) on the exact <button> element:`
      );
      for (const line of buttonFixLines(buttonFindings.slice(0, 20))) lines.push(line);
      n += Math.min(buttonFindings.length, 20);
      if (buttonFindings.length > 20) {
        lines.push(`  (${buttonFindings.length - 20} more unnamed buttons — fix these listed ones first.)`);
      }
    }
    for (const g of all.slice(0, Math.max(0, 20 - n))) {
      n += 1;
      lines.push(`${n}. [${g.severity}] ${g.message} ${g.suggestion}`);
      for (const spot of g.spots.slice(0, 8)) {
        const where = `Screen "${spot.name}"${spot.line ? `, line ${spot.line}` : ""}`;
        lines.push(
          spot.snippet
            ? `   - ${where}: \`${spot.snippet}\``
            : `   - ${where}: apply the fix to every match of this issue on that screen.`
        );
      }
      if (g.spots.length > 8) {
        lines.push(`   - (${g.spots.length - 8} more screen(s) with the same issue)`);
      }
    }
    if (buttonFindings.length + all.length > 20) {
      const more = buttonFindings.length + all.length - 20;
      lines.push(`(${more} more lint issue${more === 1 ? "" : "s"} below this cutoff — fix these first.)`);
    }
    lines.push(
      "Edit the existing screens in place — do not create new screens. Keep the existing design direction, layout, and working functionality; apply only these fixes."
    );
    return lines.join("\n");
  }

  async function copyLintFixPrompt() {
    const block = buildLintFixPrompt();
    if (!block) return;
    try {
      await navigator.clipboard.writeText(
        `Apply these fixes to the existing screens in place (do not create new screens):\n${block}`
      );
      toast("Lint fixes copied — paste them into the Stitch chat.");
    } catch {
      setError("Clipboard blocked — select the findings above and copy them manually.");
    }
  }

  /** Retry prompt listing ONLY the buttons still missing an accessible name. */
  function buildButtonRetryPrompt(
    remaining: { file: string; snippet?: string; message: string; line?: number }[]
  ): string {
    if (remaining.length === 0) return "";
    return [
      "The previous fix did not add accessible names to these icon buttons. Fix ONLY these buttons (same screens, edit in place):",
      ...buttonFixLines(remaining.slice(0, 20)),
      'Each listed <button> MUST contain aria-label="<the action it performs>" directly on the button element.',
    ].join("\n");
  }

  async function sendLintFixesToStitch() {
    const initialReport = lintReport;
    const before = (initialReport?.findings ?? []).filter(
      (f) => f.ruleId === "button-without-name"
    );
    const block = buildLintFixPrompt();
    if (!block) return;
    const first = await runAutoGenerate(block);
    if (!first.ok) {
      const msg = `Lint fixes were not applied — ${first.error || "Stitch did not accept the edit."}`;
      setError(msg);
      toast(msg, "error");
      return;
    }
    if (first.canvasRetained === false) {
      toast(
        "Lint fixes were applied to the imported screens, but Stitch's canvas kept the previous card — the next sync collapses the duplicate onto the edited screen.",
        "info"
      );
    }
    // Verify applied by re-linting the imported screens; if unnamed buttons
    // are still there, retry ONCE naming only the remaining buttons.
    let finalReport = await loadLint();
    if (!finalReport) return;
    const remaining = finalReport.findings.filter(
      (f) => f.ruleId === "button-without-name"
    );
    if (before.length > 0 && remaining.length >= before.length) {
      const retry = buildButtonRetryPrompt(remaining);
      if (retry) {
        toast(
          `Lint still found ${remaining.length} unnamed button${remaining.length === 1 ? "" : "s"} — retrying once with those exact buttons.`,
          "info"
        );
        const second = await runAutoGenerate(retry);
        if (!second.ok) {
          const msg = `Lint fix retry was not applied — ${second.error || "Stitch did not accept the edit."}`;
          setError(msg);
          toast(msg, "error");
        }
        const afterRetry = await loadLint();
        if (afterRetry) finalReport = afterRetry;
      }
    }
    if (finalReport) {
      const stillUnnamed = finalReport.findings.filter(
        (f) => f.ruleId === "button-without-name"
      ).length;
      const beforeTotal = initialReport?.findings.length ?? 0;
      const afterTotal = finalReport.findings.length;
      const unchanged = beforeTotal > 0 && afterTotal >= beforeTotal;
      if (stillUnnamed > 0 || unchanged) {
        const msg = `Lint fix did not apply — ${finalReport.score}/100 with ${afterTotal} finding${
          afterTotal === 1 ? "" : "s"
        } remaining${
          stillUnnamed > 0
            ? ` (${stillUnnamed} unnamed button${stillUnnamed === 1 ? "" : "s"} still missing aria-label)`
            : ""
        }. Stitch returned screens that still fail the same lint checks; the canvas/retarget result is reported above.`;
        setError(msg);
        toast(msg, "error");
      } else {
        toast(
          `Lint fixes applied — re-lint verified ${finalReport.score}/100, ${
            beforeTotal - afterTotal
          } finding${beforeTotal - afterTotal === 1 ? "" : "s"} resolved.`,
          "success"
        );
      }
    }
  }

  async function checkLintApplied() {
    // Force sync re-downloads every screen from Stitch, then merges per file:
    // a screen that lints worse than the local copy is KEPT, never written
    // back over it — so this re-check can't revert an improved design.
    const sync = await syncFromStitch(true, true);
    const report = await loadLint();
    if (report) {
      const kept = sync?.kept ?? 0;
      const keptNote =
        kept > 0
          ? ` Kept ${kept} improved local screen${kept === 1 ? "" : "s"} — Stitch still has the older version${kept === 1 ? "" : "s"}, so nothing was overwritten.`
          : "";
      toast(
        `${
          report.findings.length === 0
            ? `Lint re-checked — no findings remain (${report.score}/100).`
            : `Lint re-checked — ${report.score}/100, ${report.findings.length} finding${report.findings.length === 1 ? "" : "s"} remaining (${report.counts.floor} floor).`
        }${keptNote}`,
        report.findings.length === 0 ? "success" : "info"
      );
    }
  }

  async function deleteUpload(id: string) {
    try {
      const res = await apiFetch(`/api/uploads?id=${id}`, { method: "DELETE" });
      if (res.ok) {
        setUploads((prev) => prev.filter((u) => u.id !== id));
        setLintTick((n) => n + 1);
        toast("Upload deleted.", "success");
      } else {
        toast("Couldn't delete the upload — try again.", "error");
      }
    } catch {
      toast("Couldn't delete the upload — try again.", "error");
    }
  }

  // Single upload flow, shared by the file picker and the drop zone.
  async function uploadFile(file: File): Promise<boolean> {
    setUploading(true);
    setError(null);
    try {
      const form = new FormData();
      form.append("file", file);
      form.append("projectId", projectId);
      const res = await apiFetch("/api/uploads", {
        method: "POST",
        body: form,
      });
      const data = await readJson<{
        uploads?: DesignUpload[];
        upload?: DesignUpload;
        error?: string;
      }>(res, "Upload timed out — try again.");
      if (!res.ok) throw new Error(data.error || "Upload failed.");
      const list = data.uploads ?? (data.upload ? [data.upload] : []);
      setUploads((prev) => [...list, ...prev]);
      setLintTick((n) => n + 1);
      // New screens by ZIP upload — re-check coverage freshness.
      setCoverageTick((n) => n + 1);
      // A fresh upload is always the newest → show the "current" version.
      setSelectedKey(null);
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : "Upload failed.");
      return false;
    } finally {
      setUploading(false);
    }
  }

  async function runReview() {
    setReviewing(true);
    setError(null);
    try {
      const res = await apiFetch("/api/stitch-review", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId }),
      });
      const text = await res.text();
      let data: { review?: StitchReview; error?: string };
      try {
        data = JSON.parse(text);
      } catch {
        throw new Error("Review timed out — try again.");
      }
      if (!res.ok) throw new Error(data.error || "Review failed.");
      setReview(data.review ?? null);
      if (data.review) {
        const fresh = data.review;
        setReviewByVersion((prev) => ({
          ...prev,
          [versionKey]: {
            review: fresh,
            alignmentScore: fresh.alignmentScore,
            at: new Date().toISOString(),
          },
        }));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong.");
    } finally {
      setReviewing(false);
    }
  }

  // Group uploads into design versions: every zip import shares one batchId.
  // Older uploads with no batchId are grouped together as "Version 1".
  // Versions order oldest → newest; the newest is the "current" one.
  const versions: DesignVersion[] = useMemo(() => {
    const byKey = new Map<string, DesignUpload[]>();
    for (const u of uploads) {
      const key = u.batchId ?? "legacy";
      const list = byKey.get(key) ?? [];
      list.push(u);
      byKey.set(key, list);
    }
    return [...byKey.entries()]
      .map(([key, list]) => {
        const sorted = [...list].sort((a, b) =>
          a.createdAt.localeCompare(b.createdAt)
        );
        return {
          key,
          uploads: sorted,
          firstAt: sorted.reduce(
            (m, u) => (u.createdAt < m ? u.createdAt : m),
            sorted[0].createdAt
          ),
        };
      })
      .sort((a, b) => a.firstAt.localeCompare(b.firstAt));
  }, [uploads]);

  const currentVersion: DesignVersion | null =
    versions.find((v) => v.key === selectedKey) ??
    versions[versions.length - 1] ??
    null;
  const visibleUploads = currentVersion?.uploads ?? [];

  // Manual coverage overrides are persisted on the project (shared, not
  // per browser), grouped per design version. localStorage stays as a
  // fast local cache and offline fallback.
  const versionKey = currentVersion?.key ?? "unversioned";
  const storageKey = `stitch-coverage-overrides:${projectId}:${versionKey}`;

  // Show the persisted review for the selected version (Synthesis Scorecard
  // keeps the last score across reloads and version switches).
  useEffect(() => {
    setReview(reviewByVersion[versionKey]?.review ?? null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [versionKey, reviewByVersion]);

  // Load persisted overrides whenever the project or version changes.
  useEffect(() => {
    let parsed: Record<string, boolean> = {};
    try {
      const raw = window.localStorage.getItem(storageKey);
      if (raw) {
        const value: unknown = JSON.parse(raw);
        if (value && typeof value === "object" && !Array.isArray(value)) {
          parsed = value as Record<string, boolean>;
        }
      }
    } catch {
      parsed = {};
    }
    setOverrides(parsed);
    setLoadedStorageKey(storageKey);

    // Server copy wins over the local cache when it exists.
    let cancelled = false;
    (async () => {
      try {
        const res = await apiFetch(`/api/projects/${projectId}`);
        if (!res.ok) return;
        const json = (await res.json().catch(() => ({}))) as {
          project?: { coverageOverrides?: string | null };
        };
        const raw = json.project?.coverageOverrides;
        if (raw && !cancelled) {
          const all = JSON.parse(raw) as Record<string, Record<string, boolean>>;
          const mine = all?.[versionKey];
          if (mine && typeof mine === "object" && !Array.isArray(mine)) {
            setOverrides(mine);
          }
        }
        // AI coverage verdicts saved by the last analysis for this version —
        // current shape { sig, at, results }, legacy shape = the index map.
        try {
          const aiAll = JSON.parse(
            (json.project as { coverageAi?: string | null })?.coverageAi || "{}"
          ) as Record<
            string,
            | { sig?: string; at?: string; results?: Record<number, { covered: boolean; matchedFile: string | null; reason: string }> }
            | Record<number, { covered: boolean; matchedFile: string | null; reason: string }>
          >;
          const aiMine = aiAll?.[versionKey];
          if (aiMine && typeof aiMine === "object" && !Array.isArray(aiMine) && !cancelled) {
            const wrapped = aiMine as { results?: Record<number, { covered: boolean; matchedFile: string | null; reason: string }> };
            if (wrapped.results && typeof wrapped.results === "object") {
              setAiResults(wrapped.results);
            } else {
              setAiResults(aiMine as Record<number, { covered: boolean; matchedFile: string | null; reason: string }>);
            }
          }
        } catch {
          /* keep empty */
        }
      } catch {
        /* keep the local cache */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [projectId, versionKey, storageKey]);

  // Save overrides (debounced) to the project after the matching key loaded.
  useEffect(() => {
    if (loadedStorageKey !== storageKey) return;
    try {
      window.localStorage.setItem(storageKey, JSON.stringify(overrides));
    } catch {
      // ignore storage failures (private mode, quota, etc.)
    }
    const t = setTimeout(async () => {
      try {
        const res = await apiFetch(`/api/projects/${projectId}`);
        if (!res.ok) return;
        const json = (await res.json().catch(() => ({}))) as {
          project?: { coverageOverrides?: string | null };
        };
        let all: Record<string, Record<string, boolean>> = {};
        try {
          all = JSON.parse(json.project?.coverageOverrides || "{}");
        } catch {
          all = {};
        }
        all[versionKey] = overrides;
        await apiFetch(`/api/projects/${projectId}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ coverageOverrides: JSON.stringify(all) }),
        });
      } catch {
        /* best-effort — the local cache still holds the ticks */
      }
    }, 800);
    return () => clearTimeout(t);
  }, [overrides, loadedStorageKey, storageKey, projectId, versionKey]);

  // Feature coverage against the currently shown version's screens.
  // Advisory only — Docs stays accessible regardless.
  const coverage = useMemo(
    () =>
      features.map((feature, i) => {
        const ai = aiResults[i];
        const auto = ai
          ? { covered: ai.covered, matched: ai.matchedFile }
          : heuristicCoverage(feature, visibleUploads);
        const manual = overrides[feature];
        return {
          feature,
          covered: manual ?? auto.covered,
          auto: auto.covered,
          overridden: manual !== undefined,
          matched: auto.matched,
          aiReason: ai?.reason || null,
          fromAi: !!ai,
        };
      }),
    [features, visibleUploads, overrides, aiResults]
  );

  // Auto-refresh coverage: when the persisted verdicts were computed for other
  // screens or features (fresh import / sync / lint-fix edits, new features)
  // the page re-runs the analysis itself — no Analyze click needed. The server
  // compares the saved signature with the current screens, so a fresh verdict
  // costs one cheap GET and no AI call.
  const featuresKey = useMemo(() => features.join("\u0001"), [features]);
  const htmlScreenCount = useMemo(
    () => visibleUploads.filter((u) => u.type === "html").length,
    [visibleUploads]
  );
  useEffect(() => {
    if (features.length === 0 || htmlScreenCount === 0) return;
    let cancelled = false;
    (async () => {
      try {
        const res = await apiFetch(
          `/api/design/coverage-status?projectId=${projectId}&versionKey=${encodeURIComponent(versionKey)}`,
          undefined,
          { redirectOn401: false }
        );
        if (!res.ok || cancelled) return;
        const data = (await res.json().catch(() => null)) as {
          fresh?: boolean;
          sig?: string | null;
        } | null;
        if (!data || cancelled || data.fresh) return;
        if (analyzingRef.current) return;
        const attemptKey = `${versionKey}:${data.sig ?? `${featuresKey.length}:${coverageTick}`}`;
        if (autoAnalyzedRef.current === attemptKey) return;
        autoAnalyzedRef.current = attemptKey;
        await analyzeWithAi({ silent: true });
      } catch {
        /* freshness is advisory — the Analyze button still works */
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, versionKey, featuresKey, htmlScreenCount, coverageTick]);

  // Thumbnails: load HTML content for the visible version once per
  // version so each artifact row can render a scaled live preview.
  useEffect(() => {
    const htmlIds = visibleUploads
      .filter((u) => u.type === "html" && !previewContents[u.id])
      .slice(0, 8)
      .map((u) => u.id);
    if (htmlIds.length === 0) return;
    let cancelled = false;
    (async () => {
      const contents: Record<string, string> = {};
      await Promise.all(
        htmlIds.map(async (id) => {
          try {
            const r = await apiFetch(`/api/uploads/${id}`);
            if (!r.ok) return;
            const d = await r.json();
            if (typeof d.upload?.content === "string") contents[id] = d.upload.content;
          } catch {
            /* thumbnail stays empty */
          }
        })
      );
      if (!cancelled && Object.keys(contents).length > 0) {
        setPreviewContents((prev) => ({ ...prev, ...contents }));
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentVersion?.key, visibleUploads.length]);

  // Preview: fetch HTML content for the visible uploads and open the viewer.
  async function openPreview(startIndex: number) {
    setPreviewIndex(0);
    setPreviewOpen(true);
    setPreviewLoading(true);
    try {
      const screenshotUploads = visibleUploads.filter((u) => u.type === "screenshot");
      const htmlUploads = visibleUploads.filter((u) => u.type === "html");
      // Prefer screenshots — they're pixel-perfect. Fall back to HTML.
      const useScreenshots = screenshotUploads.length > 0;
      const items = useScreenshots ? screenshotUploads : htmlUploads;

      const contents: Record<string, string> = {};
      await Promise.all(
        items.map(async (u) => {
          if (previewContents[u.id]) {
            contents[u.id] = previewContents[u.id];
            return;
          }
          const r = await apiFetch(`/api/uploads/${u.id}`);
          const d = await r.json();
          if (d.upload?.content) {
            contents[u.id] = useScreenshots
              ? d.upload.content
              : inlineCss(d.upload.content, await fetchCssMap());
          }
        })
      );
      setPreviewContents((prev) => ({ ...prev, ...contents }));
      setPreviewItems(items.map((u) => ({ ...u, isScreenshot: useScreenshots })));
      // Auto-detect phone vs desktop (screenshots are usually phone-sized).
      if (useScreenshots) {
        setPreviewMode("phone");
      } else {
        const first = htmlUploads[startIndex] || htmlUploads[0];
        const html = contents[first?.id] || "";
        const looksMobile =
          /viewport[^>]*width\s*=\s*device-width/i.test(html) ||
          /max-width\s*:\s*(3\d\d|4\d\d)px/i.test(html) ||
          /iPhone|Android|mobile/i.test(html);
        setPreviewMode(looksMobile ? "phone" : "desktop");
      }
    } catch {
      // Leave viewer open; missing screens show a fallback.
    } finally {
      setPreviewLoading(false);
    }
  }

  async function fetchCssMap(): Promise<Record<string, string>> {
    const cssUploads = visibleUploads.filter((u) => u.type === "css");
    const cssByName: Record<string, string> = {};
    await Promise.all(
      cssUploads.map(async (u) => {
        const r = await apiFetch(`/api/uploads/${u.id}`);
        const d = await r.json();
        if (d.upload?.content) {
          const base = u.filename.split("/").pop() || u.filename;
          cssByName[base.toLowerCase()] = d.upload.content;
          cssByName[u.filename.toLowerCase()] = d.upload.content;
        }
      })
    );
    return cssByName;
  }

  function closePreview() {
    setPreviewOpen(false);
  }

  // Keyboard navigation for the preview viewer.
  useEffect(() => {
    if (!previewOpen) return;
    function onKey(e: KeyboardEvent) {
      const htmlScreens = visibleUploads.filter((u) => u.type === "html");
      if (e.key === "Escape") closePreview();
      if (e.key === "ArrowRight")
        setPreviewIndex((i) => Math.min(i + 1, htmlScreens.length - 1));
      if (e.key === "ArrowLeft") setPreviewIndex((i) => Math.max(i - 1, 0));
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [previewOpen, visibleUploads]);
  const coveredCount = coverage.filter((c) => c.covered).length;
  // One screen matched to many features is not proof the rest are covered:
  // warn and do not mark coverage as ready for docs while every verdict points
  // at the same single screen.
  const coverageWarning = useMemo(
    () =>
      singleScreenCoverageWarning({
        results: coverage.map((c) => ({ covered: c.covered, matchedFile: c.matched })),
        screenCount: htmlScreenCount,
      }),
    [coverage, htmlScreenCount]
  );
  const readyForDocs =
    features.length > 0 && coveredCount === features.length && !coverageWarning;

  function toggleOverride(i: number) {
    const feature = features[i];
    setOverrides((prev) => ({
      ...prev,
      [feature]: !(prev[feature] ?? coverage[i].covered),
    }));
  }

  function clearOverride(i: number) {
    const feature = features[i];
    setOverrides((prev) => {
      const next = { ...prev };
      delete next[feature];
      return next;
    });
  }

  if (loading) {
    return (
      <div className="w-full px-4 py-6 md:px-6 md:py-8">
        <LoadingState label="Loading design…" />
      </div>
    );
  }

  return (
    <div className="w-full px-4 py-6 md:px-6">
      <div>
        {/* Strict pipeline: Refine → Design → Docs */}
        <Link
          href={docsIdeaId ? `/refine/${projectId}/${docsIdeaId}` : "/"}
          className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"
        >
          <span className="material-symbols text-[18px]">arrow_back</span>
          Back to Refine
        </Link>

        <header className="mb-6 mt-3">
          <div className="mb-2 flex items-center justify-between gap-3">
            <p className="label-caps text-primary">Stage 3 of 5</p>
            {/* Item 9: project-wide AI token usage */}
            {tokensUsed && (
              <span
                className="inline-flex items-center gap-1.5 rounded-md border border-border bg-card px-2.5 py-1 font-mono text-[11px] text-muted-foreground"
                title="Total AI tokens logged for this project"
              >
                {tokensUsed} tokens used
              </span>
            )}
          </div>
          <h1 className="mb-2 font-serif text-3xl tracking-tight text-foreground md:text-4xl">
            Design Architecture &amp; Stitch Synthesis
          </h1>
          <p className="text-muted-foreground">
            Copy the prompt below into Google Stitch to design your app&apos;s UI.
          </p>
        </header>

        {!prompt && !generating && error && (
          <section className="card-elevated mx-auto max-w-xl p-8 text-center">
            <p className="mb-6 text-muted-foreground">
              The prompt couldn&apos;t be generated.
            </p>
            <button onClick={() => void generate()} className="btn-primary">
              <span className="material-symbols text-[20px]">refresh</span>
              Try again
            </button>
            <p className="mt-4 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">
              {error}
            </p>
          </section>
        )}

        {generating && (
          <LoadingState label="Designing your prompt… (this can take up to a minute)" />
        )}

        {prompt && (
          <div className="space-y-4">
            <Card
              label="Your Stitch Design Prompt"
              actions={
                <div className="flex flex-wrap items-center gap-2">
                  {promptIsStale && (
                    <span
                      className="rounded-md border border-score-medium/40 bg-score-medium/10 px-2 py-1 font-mono text-[11px] text-score-medium"
                      title="The idea changed in Refine after this prompt was generated."
                    >
                      Prompt is out of date — Regenerate
                    </span>
                  )}
                  {generationInFlight && (
                    <span
                      className="rounded-md border border-primary/40 bg-primary/10 px-2 py-1 font-mono text-[11px] text-primary"
                      title="A generation is running in Stitch. Screens arrive when it finishes; the button re-enables after 6 minutes."
                    >
                      Generating since{" "}
                      {new Date(prompt!.generatingAt!).toLocaleTimeString()}
                    </span>
                  )}
                  {features.length > 0 && (
                    <span className="rounded-md border border-border bg-muted px-2 py-1 font-mono text-[11px] text-muted-foreground">
                      Generated from Refined Spec ({features.length} features locked)
                    </span>
                  )}
                  <button onClick={copyPrompt} className="btn-secondary !px-4 !py-1.5 !text-sm">
                    <span className="material-symbols text-[18px]">
                      {copied ? "check" : "content_copy"}
                    </span>
                    {copied ? "Copied!" : "Copy prompt"}
                  </button>
                </div>
              }
            >
              {designTheme ? (
                <div className="mb-3 rounded-md border border-border bg-background p-3">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="label-caps text-[10px] text-primary">Design direction</p>
                      <p className="font-serif text-lg font-medium text-foreground">
                        {designTheme.name}{" "}
                        <span className="font-mono text-xs font-normal text-muted-foreground">({designTheme.mode})</span>
                      </p>
                      <p className="mt-0.5 text-xs text-muted-foreground">{designTheme.tagline}</p>
                    </div>
                    <span className="flex items-center gap-1" aria-label="Theme colors">
                      {[
                        designTheme.tokens.bg,
                        designTheme.tokens.surface,
                        designTheme.tokens.primary,
                        designTheme.tokens.secondary,
                        designTheme.tokens.accent,
                      ].map((hex) => (
                        <span
                          key={hex}
                          title={hex}
                          className="inline-block h-5 w-5 rounded-full border border-border"
                          style={{ backgroundColor: hex }}
                        />
                      ))}
                    </span>
                  </div>
                  {designReason && (
                    <p className="mt-2 text-xs text-muted-foreground">
                      Why this direction: <span className="text-foreground">{designReason}</span>
                    </p>
                  )}
                  {designCandidates.length > 0 && (
                    <div className="mt-3">
                      <p className="label-caps text-[10px] text-muted-foreground">Pick your colors — engine candidates</p>
                      <div className="mt-2 grid gap-2 sm:grid-cols-3">
                        {designCandidates.map((c) => {
                          const selected = designTheme.id === c.id;
                          const swatches = c.tokens
                            ? [c.tokens.bg, c.tokens.surface, c.tokens.primary, c.tokens.secondary, c.tokens.accent]
                            : [];
                          return (
                            <button
                              key={c.id}
                              type="button"
                              disabled={generating || selected}
                              onClick={() => void generate(false, c.id)}
                              className={`rounded-lg border p-3 text-left transition-colors ${selected ? "border-primary bg-primary/10" : "border-border bg-background hover:border-primary/60"}`}
                              title={selected ? "Current theme" : `Use ${c.name}`}
                            >
                              <span className="flex items-center gap-1" aria-hidden="true">
                                {swatches.map((hex) => (
                                  <span key={hex} className="inline-block h-5 w-5 rounded-full border border-border" style={{ backgroundColor: hex }} />
                                ))}
                              </span>
                              <span className="mt-2 block text-sm font-medium text-foreground">
                                {c.name}{c.mode ? ` (${c.mode})` : ""}{selected ? " — in use" : ""}
                              </span>
                              {c.tagline && <span className="mt-0.5 block text-xs text-muted-foreground">{c.tagline}</span>}
                            </button>
                          );
                        })}
                      </div>
                      {designSource === "random-fallback" && (
                        <p className="mt-1 font-mono text-[10px] text-muted-foreground">AI unavailable, random pick kept — tap a card to choose yourself.</p>
                      )}
                    </div>
                  )}
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void generate(true)}
                      disabled={generating}
                      className="btn-secondary min-h-[34px] px-2.5 text-xs"
                      title="Deal new random candidate themes and let AI choose again"
                    >
                      <span className="material-symbols text-[16px]">casino</span>
                      {themeShuffling ? "Shuffling theme..." : "Shuffle theme"}
                    </button>
                    <button
                      type="button"
                      onClick={() => void submitThemeFeedback("liked")}
                      aria-pressed={themeFeedback === "liked"}
                      className={`btn-ghost min-h-[34px] px-2.5 text-xs ${themeFeedback === "liked" ? "text-score-high" : ""}`}
                    >
                      <span className="material-symbols text-[16px]">thumb_up</span>
                      Like theme
                    </button>
                    <button
                      type="button"
                      onClick={() => void submitThemeFeedback("disliked")}
                      aria-pressed={themeFeedback === "disliked"}
                      className={`btn-ghost min-h-[34px] px-2.5 text-xs ${themeFeedback === "disliked" ? "text-score-low" : ""}`}
                    >
                      <span className="material-symbols text-[16px]">thumb_down</span>
                      Dislike theme
                    </button>
                  </div>
                </div>
              ) : palette && (
                <div className="mb-3 flex flex-wrap items-center gap-3 rounded-md border border-border bg-background p-3">
                  <span className="flex items-center gap-1" aria-hidden="true">
                    {[palette.background, palette.surface, palette.primary, palette.secondary, palette.accent].map((hex) => (
                      <span key={hex} title={hex} className="inline-block h-5 w-5 rounded-full border border-border" style={{ backgroundColor: hex }} />
                    ))}
                  </span>
                  <span className="text-sm text-muted-foreground">In use: <span className="text-foreground">{palette.name} ({palette.mode})</span></span>
                  <button
                    type="button"
                    className="btn-secondary min-h-[34px] px-3 text-xs"
                    onClick={() => { setPreviewPrimary(palette.primary); setColorPickerOpen(true); }}
                  >
                    <span className="material-symbols text-[16px]">palette</span>
                    Pick colors
                  </button>
                </div>
              )}
              {colorPickerOpen && palette && (() => {
                const enginePreview = paletteCandidates.find((c) => c.palette.primary.toLowerCase() === (previewPrimary ?? palette.primary).toLowerCase())?.palette ?? palette;
                const preview = customColors ?? enginePreview;
                return (
                  <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-3" role="dialog" aria-modal="true" aria-label="Pick your colors">
                    <div className="grid h-[92vh] w-full max-w-5xl overflow-hidden rounded-2xl border border-border bg-background md:grid-cols-[340px_1fr]">
                      <div className="min-h-0 overflow-y-auto overscroll-contain border-b border-border p-4 md:border-b-0 md:border-r">
                        <div className="flex items-start justify-between gap-3">
                          <div>
                            <p className="label-caps text-[10px] text-primary">Engine candidates</p>
                            <h3 className="font-serif text-xl text-foreground">Pick your colors</h3>
                            <p className="mt-1 text-xs text-muted-foreground">Colors come from the engine. Preview right, apply when it suits.</p>
                          </div>
                          <button type="button" className="btn-ghost min-h-[34px] px-2 text-xs" onClick={() => setColorPickerOpen(false)}>Close</button>
                        </div>
                        <div className="mt-4 space-y-2">
                          {paletteCandidates.map((c) => {
                            const selected = c.palette.primary.toLowerCase() === preview.primary.toLowerCase();
                            const inUse = c.palette.primary.toLowerCase() === palette.primary.toLowerCase();
                            return (
                              <button
                                key={c.palette.primary + c.palette.name}
                                type="button"
                                onClick={() => { setCustomColors(null); setPreviewPrimary(c.palette.primary); }}
                                className={`w-full rounded-xl border p-3 text-left transition-colors ${selected ? "border-primary bg-primary/10" : "border-border hover:border-primary/60"}`}
                              >
                                <span className="flex items-center gap-1" aria-hidden="true">
                                  {[c.palette.background, c.palette.surface, c.palette.primary, c.palette.secondary, c.palette.accent].map((hex) => (
                                    <span key={hex} className="inline-block h-5 w-5 rounded-full border border-border" style={{ backgroundColor: hex }} />
                                  ))}
                                </span>
                                <span className="mt-2 block text-sm font-medium text-foreground">{c.palette.name} ({c.palette.mode}){inUse ? " — in use" : ""}</span>
                                <span className="mt-0.5 block font-mono text-[11px] text-muted-foreground">primary {c.palette.primary} · score {Math.round(c.score)}</span>
                              </button>
                            );
                          })}
                        </div>
                        <div className="mt-5">
                          <p className="label-caps text-[10px] text-muted-foreground">Edit colors — make your own</p>
                          <div className="mt-2 space-y-2">
                            {([
                              ["background", "Background", "The page behind everything"],
                              ["surface", "Cards", "Card and panel surfaces"],
                              ["ink", "Text / deep", "Headlines, body text, dark blocks"],
                              ["accent", "Accent", "The loud third color"],
                              ["primary", "Buttons", "Main call-to-action buttons"],
                            ] as Array<[keyof Palette, string, string]>).map(([field, label, hint]) => (
                              <div key={field} className="flex items-center gap-3 rounded-xl border border-border p-2.5">
                                <input
                                  type="color"
                                  aria-label={`${label} color`}
                                  value={String(preview[field]).slice(0, 7)}
                                  onChange={(e) => editCustom(field, e.target.value, enginePreview)}
                                  className="h-10 w-12 shrink-0 cursor-pointer rounded-lg border border-border bg-transparent"
                                />
                                <span className="min-w-0 flex-1">
                                  <span className="block text-sm font-medium text-foreground">{label}</span>
                                  <span className="block truncate text-xs text-muted-foreground">{hint}</span>
                                </span>
                                <input
                                  aria-label={`${label} hex`}
                                  value={String(preview[field]).toUpperCase()}
                                  onChange={(e) => { const v = e.target.value.trim(); if (/^#[0-9a-fA-F]{6}$/.test(v)) editCustom(field, v, enginePreview); }}
                                  className="w-24 rounded-lg border border-border bg-background px-2 py-1.5 font-mono text-xs text-foreground"
                                />
                              </div>
                            ))}
                          </div>
                          <p className="label-caps mt-4 text-[10px] text-muted-foreground">Paste CSS / Tailwind</p>
                          <textarea
                            value={pasteCode}
                            onChange={(e) => setPasteCode(e.target.value)}
                            rows={4}
                            placeholder={":root { --background: #DDE8DA; --accent: #FF2E8A; }  or  bg-[#DDE8DA] text-[#12332A]"}
                            className="mt-2 w-full rounded-xl border border-border bg-background p-3 font-mono text-xs text-foreground"
                          />
                          <button type="button" onClick={() => applyPastedCode(enginePreview)} className="btn-secondary mt-2 min-h-[40px] w-full px-3 text-xs">
                            Load pasted colors into preview
                          </button>
                        </div>
                        <button
                          type="button"
                          disabled={generating || (!customColors && preview.primary.toLowerCase() === palette.primary.toLowerCase())}
                          className="btn-primary mt-4 w-full min-h-[44px] text-sm disabled:opacity-50"
                          onClick={() => { setColorPickerOpen(false); if (customColors) void generate(false, undefined, undefined, customColors); else void generate(false, undefined, preview.primary); }}
                        >
                          {!customColors && preview.primary.toLowerCase() === palette.primary.toLowerCase() ? "These colors are in use" : `Apply ${preview.name}`}
                        </button>
                      </div>
                      <div className="min-h-0 overflow-y-auto overscroll-contain p-4" style={{ backgroundColor: preview.background, color: preview.ink }}>
                        <div className="mx-auto max-w-xl">
                        <div className="mb-4 flex flex-wrap items-center justify-end gap-2">
                          <button type="button" disabled={generatingColors} onClick={() => void generateMoreColors(paletteMode)} className="min-h-[40px] rounded-lg px-3 text-xs font-medium disabled:opacity-50" style={{ backgroundColor: preview.surface, color: preview.ink }}>
                            <span className="material-symbols text-[16px]">casino</span>
                            {generatingColors ? "Generating…" : "Generate more colors"}
                          </button>
                          {(["all", "dark", "light"] as const).map((m) => (
                            <button
                              key={m}
                              type="button"
                              disabled={generatingColors}
                              onClick={() => (m === "all" ? void generateMoreColors(m) : convertMode(m, preview))}
                              aria-pressed={paletteMode === m}
                              className="min-h-[40px] rounded-lg border px-3 text-xs capitalize" style={paletteMode === m ? { backgroundColor: preview.primary, color: preview.background, borderColor: preview.primary } : { backgroundColor: preview.surface, color: preview.ink, borderColor: preview.surface }}
                            >
                              {m === "all" ? "All" : m === "dark" ? "Dark mode" : "Light mode"}
                            </button>
                          ))}
                        </div>
                          <div className="flex items-center justify-between rounded-full px-4 py-3" style={{ backgroundColor: preview.surface }}>
                            <strong>Your app</strong>
                            <span className="rounded-full px-3 py-1 text-xs font-semibold" style={{ backgroundColor: preview.primary, color: preview.background }}>Get started</span>
                          </div>
                          <h4 className="mt-10 text-4xl font-bold leading-tight">A homepage in <span style={{ color: preview.primary }}>{preview.name}</span></h4>
                          <p className="mt-3 text-sm opacity-80">Live preview like Color Test — background, cards, text, accent and buttons update as you choose on the left.</p>
                          <div className="mt-6 grid gap-3 sm:grid-cols-3">
                            {["Primary", "Secondary", "Accent"].map((label, i) => (
                              <div key={label} className="rounded-2xl p-4" style={{ backgroundColor: preview.surface }}>
                                <span className="block h-8 w-8 rounded-full" style={{ backgroundColor: [preview.primary, preview.secondary, preview.accent][i] }} />
                                <strong className="mt-3 block">{label}</strong>
                                <span className="font-mono text-xs opacity-70">{[preview.primary, preview.secondary, preview.accent][i]}</span>
                              </div>
                            ))}
                          </div>
                          <div className="mt-4 rounded-2xl p-5" style={{ backgroundColor: preview.surface }}>
                            <p className="text-xs uppercase tracking-widest opacity-60">Balance</p>
                            <p className="mt-1 text-4xl font-bold">12,480</p>
                            <div className="mt-4 h-2 rounded-full" style={{ backgroundColor: preview.background }}>
                              <div className="h-2 w-2/3 rounded-full" style={{ backgroundColor: preview.accent }} />
                            </div>
                            <button type="button" className="mt-5 rounded-full px-5 py-2.5 text-sm font-semibold" style={{ backgroundColor: preview.primary, color: preview.background }}>Primary action</button>
                            <button type="button" className="ml-2 rounded-full px-5 py-2.5 text-sm font-semibold" style={{ backgroundColor: preview.secondary, color: preview.background }}>Secondary</button>
                          </div>
                          <div className="mt-4 grid gap-3 sm:grid-cols-2">
                            {([
                              { label: "Dark mode", bg: "#0b0e14", surface: "#161b26", ink: "#f5f7fa" },
                              { label: "Light mode", bg: "#ffffff", surface: "#f2f5f9", ink: "#101418" },
                            ]).map((m) => (
                              <div key={m.label} className="rounded-2xl p-4" style={{ backgroundColor: m.bg, color: m.ink }}>
                                <p className="text-xs font-semibold uppercase tracking-widest opacity-70">{m.label}</p>
                                <p className="mt-2 text-lg font-bold">Same colors, {m.label.toLowerCase()}</p>
                                <div className="mt-3 rounded-xl p-3" style={{ backgroundColor: m.surface }}>
                                  <span className="block h-2 w-2/3 rounded-full" style={{ backgroundColor: preview.accent }} />
                                  <button type="button" className="mt-3 rounded-full px-4 py-2 text-xs font-semibold" style={{ backgroundColor: preview.primary, color: m.bg }}>Primary action</button>
                                </div>
                              </div>
                            ))}
                          </div>
                        </div>
                      </div>
                    </div>
                  </div>
                );
              })()}
              {prompt.stitchProjectId && (
                <div className="mb-3 flex flex-wrap items-center gap-x-2 gap-y-1 font-mono text-[11px] text-muted-foreground">
                  <span>
                    Stitch project {prompt.stitchProjectId}
                    {prompt.generatedAt ? `, generated ${new Date(prompt.generatedAt).toLocaleDateString()}` : ""}
                    {" · prompt key "}
                    <span title={prompt.id}>{prompt.id.slice(-8)}</span>
                    {stitchSource ? ` · key: ${STITCH_SOURCE_SHORT[stitchSource]}` : ""}
                  </span>
                  <button
                    type="button"
                    onClick={() => void unlinkStitchProject()}
                    disabled={unlinkingStitch}
                    title="Forget this Stitch project link (imported screens stay). The next Send to Stitch (auto) creates a fresh Stitch project."
                    className="rounded border border-border px-2 py-0.5 font-sans text-[11px] font-medium text-muted-foreground transition-colors hover:border-destructive/50 hover:text-destructive disabled:opacity-50"
                  >
                    {unlinkingStitch ? "Unlinking…" : "Unlink"}
                  </button>
                </div>
              )}
              {(stitchKeyUnreadable.own || stitchKeyUnreadable.shared) && (
                <p className="mb-3 rounded-md border border-score-medium/40 bg-score-medium/10 px-3 py-2 text-xs text-foreground">
                  {stitchKeyUnreadable.own
                    ? "Your saved Stitch key can't be decrypted on this deployment — reconnect it in Settings → AI → Stitch."
                    : ""}
                  {stitchKeyUnreadable.own && stitchKeyUnreadable.shared ? " " : ""}
                  {stitchKeyUnreadable.shared
                    ? "The shared STITCH_API_KEY setting can't be decrypted here — align AUTH_SECRET across deployments or re-save it in Settings → System."
                    : ""}
                </p>
              )}
              <p className="max-h-[420px] min-h-[180px] overflow-y-auto whitespace-pre-wrap rounded-md border border-border bg-background p-4 font-mono text-sm leading-relaxed text-foreground/90">
                {prompt.promptText}
              </p>
              <div className="mt-4 flex items-center gap-2">
                <button onClick={async () => { const connected = stitchConnected ?? (await refreshStitchStatus()); if (!connected) { setConnectOpen(true); return; } void runAutoGenerate(); }} disabled={autoGenerating || generationInFlight} className="btn-primary min-h-[48px] flex-1 justify-center sm:flex-none" title="Generate, resume missing screens, or sync automatically">
                  {autoGenerating ? <Spinner className="h-4 w-4" /> : <span className="material-symbols text-[20px]">sync</span>}
                  {autoGenerating ? "Generating in Stitch…" : "Send to Stitch (auto)"}
                </button>
                <details className="relative">
                  <summary className="btn-secondary flex min-h-[48px] cursor-pointer list-none items-center px-3" aria-label="More design options">•••</summary>
                  <div className="absolute right-0 z-20 mt-2 flex w-56 flex-col gap-1 rounded-md border border-border bg-background p-2 shadow-lg">
                    <button type="button" onClick={() => void syncFromStitch(true)} disabled={syncingStitch} className="btn-ghost justify-start">{syncingStitch ? "Syncing…" : "Sync / Resume"}</button>
                    <button type="button" onClick={() => void generate()} disabled={generating} className="btn-ghost justify-start">Regenerate prompt</button>
                    <button type="button" onClick={() => setImportOpen(true)} className="btn-ghost justify-start">Import link / ZIP</button>
                    <button type="button" onClick={async () => { await copyPrompt(); window.open("https://stitch.withgoogle.com/", "_blank", "noopener"); }} className="btn-ghost justify-start">Copy prompt & Open Stitch</button>
                    {prompt.stitchProjectId && <button type="button" onClick={() => void unlinkStitchProject()} disabled={unlinkingStitch} className="btn-ghost justify-start text-destructive">Unlink dead project</button>}
                  </div>
                </details>
              </div>
              {error && (
                <p className="mt-3 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">
                  {error}
                </p>
              )}
              {genNotice && (
                <p
                  role="status"
                  className={`mt-3 rounded-md border px-3 py-2 text-sm ${
                    genNotice.kind === "warn"
                      ? "border-score-medium/40 bg-score-medium/10 text-foreground"
                      : "border-border bg-muted text-muted-foreground"
                  }`}
                >
                  {genNotice.text}
                </p>
              )}
            </Card>

            <div>
              <div className="mb-3 flex items-center justify-between">
                <h2 className="label-caps text-muted-foreground">
                  Architectural Blueprint Badges
                </h2>
                <span className="font-mono text-[11px] text-muted-foreground">
                  6 parameters defined
                </span>
              </div>
              <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6">
              <ElementCard title="App type">{prompt.appType}</ElementCard>
              <ElementCard title="Platform">{prompt.platform}</ElementCard>
              <ElementCard title="Color scheme">{prompt.colorScheme}</ElementCard>
              <ElementCard title="Style">{prompt.style}</ElementCard>
              <ElementCard title="Screens">
                <ul className="space-y-1">
                  {parseArr(prompt.screens).map((s, i) => (
                    <li key={i} className="text-sm text-foreground/80">
                      <span className="mr-1.5 font-mono text-primary">{i + 1}.</span>
                      {s}
                    </li>
                  ))}
                </ul>
              </ElementCard>
              <ElementCard title="Components">
                <ul className="space-y-1">
                  {parseArr(prompt.components).map((c, i) => (
                    <li key={i} className="text-sm text-foreground/80">
                      <span className="mr-1.5 text-primary">•</span>
                      {c}
                    </li>
                  ))}
                </ul>
              </ElementCard>
            </div>
            </div>

          <div className="grid items-start gap-4 lg:grid-cols-12">
            <div className="space-y-4 lg:col-span-7">
            {/* Platform switch — flip the app between native mobile and web.
                Switching swaps the stack lock + the Frontend/Hosting
                decisions; designs and docs stay until regenerated. */}
            <Card label="Platform">
              <div className="flex flex-wrap gap-2">
                {(["mobile", "web", "desktop"] as AppPlatform[]).map((p) => (
                  <button
                    key={p}
                    type="button"
                    disabled={platformSwitching}
                    onClick={() => {
                      if (p !== platform) {
                        setPlatformConfirm(p);
                        setPlatformMessage(null);
                        setPlatformError(null);
                      }
                    }}
                    className={`inline-flex min-h-[44px] items-center gap-2 rounded-md border px-3 py-2 text-sm transition-colors disabled:opacity-50 ${
                      platform === p
                        ? "border-2 border-primary bg-primary/10 text-foreground"
                        : "border-border text-muted-foreground hover:border-primary hover:text-primary"
                    }`}
                  >
                    <span className="material-symbols text-[18px]">
                      {p === "mobile" ? "smartphone" : p === "desktop" ? "desktop_windows" : "language"}
                    </span>
                    {PLATFORM_LABELS[p]}
                    {platform === p && (
                      <span className="font-mono text-[11px] text-primary">
                        current
                      </span>
                    )}
                  </button>
                ))}
              </div>
              <p className="mt-3 text-sm text-muted-foreground">
                {platform
                  ? `Current: ${PLATFORM_LABELS[platform]}.`
                  : "No platform set yet — the AI decides from the idea."}{" "}
                Switching swaps the stack lock and the Frontend + Hosting
                decisions. Your designs and docs stay as they are, but they
                were made for the old platform — regenerate them after
                switching.
              </p>
              {platformConfirm && (
                <div className="mt-4 rounded-md border border-primary/40 bg-primary/5 p-4">
                  <p className="text-sm text-foreground">
                    Switch to {PLATFORM_LABELS[platformConfirm]}? Stack lock
                    becomes{" "}
                    {platformConfirm === "web"
                      ? "Next.js + Supabase on Vercel"
                      : platformConfirm === "desktop"
                        ? "PC desktop, local-first, self-hosted"
                        : "React Native + Expo on EAS"}
                    , Frontend → {PLATFORM_DECISIONS[platformConfirm].frontend},
                    Hosting → {PLATFORM_DECISIONS[platformConfirm].hosting}.
                    Your other decisions stay as they are.
                  </p>
                  <div className="mt-3 flex flex-wrap gap-2">
                    <button
                      onClick={() => switchPlatform(platformConfirm)}
                      disabled={platformSwitching}
                      className="btn-primary min-h-[44px] px-4 py-2 text-sm"
                    >
                      {platformSwitching
                        ? "Switching…"
                        : `Switch to ${PLATFORM_LABELS[platformConfirm]}`}
                    </button>
                    <button
                      onClick={() => setPlatformConfirm(null)}
                      disabled={platformSwitching}
                      className="btn-ghost min-h-[44px] px-4 py-2 text-sm"
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              )}
              {platformMessage && (
                <p className="mt-3 rounded-md border border-secondary/40 bg-secondary/10 px-3 py-2 text-sm text-secondary-foreground">
                  {platformMessage}
                </p>
              )}
              {platformError && (
                <p className="mt-3 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">
                  {platformError}
                </p>
              )}
            </Card>
            {idea && (
              <Card label="From Refine">
                <dl className="space-y-2 text-sm leading-relaxed">
                  {idea.title && (
                    <div>
                      <dt className="label-caps text-muted-foreground">Idea</dt>
                      <dd className="text-foreground">{idea.title}</dd>
                    </div>
                  )}
                  {idea.pitch && (
                    <div>
                      <dt className="label-caps text-muted-foreground">Pitch</dt>
                      <dd className="text-foreground/90">{idea.pitch}</dd>
                    </div>
                  )}
                  {idea.targetAudience && (
                    <div>
                      <dt className="label-caps text-muted-foreground">Target audience</dt>
                      <dd className="text-foreground/90">{idea.targetAudience}</dd>
                    </div>
                  )}
                  {idea.monetization && (
                    <div>
                      <dt className="label-caps text-muted-foreground">Monetisation</dt>
                      <dd className="text-foreground/90">{idea.monetization}</dd>
                    </div>
                  )}
                  {idea.opportunityScore && (
                    <div>
                      <dt className="label-caps text-muted-foreground">Opportunity score</dt>
                      <dd className="text-foreground">{idea.opportunityScore}/100</dd>
                    </div>
                  )}
                  {designTheme ? (
                    <div>
                      <dt className="label-caps text-muted-foreground">Colour palette</dt>
                      <dd className="flex flex-wrap items-center gap-2 text-foreground">
                        <span className="flex items-center gap-1">
                          {[
                            designTheme.tokens.bg,
                            designTheme.tokens.surface,
                            designTheme.tokens.primary,
                            designTheme.tokens.secondary,
                            designTheme.tokens.accent,
                          ].map((hex) => (
                            <span
                              key={hex}
                              title={hex}
                              className="inline-block h-4 w-4 rounded-full border border-border"
                              style={{ backgroundColor: hex }}
                            />
                          ))}
                        </span>
                        {designTheme.name} ({designTheme.mode})
                      </dd>
                    </div>
                  ) : palette && (
                    <div>
                      <dt className="label-caps text-muted-foreground">Colour palette</dt>
                      <dd className="flex flex-wrap items-center gap-2 text-foreground">
                        <span className="flex items-center gap-1">
                          {[palette.background, palette.surface, palette.primary, palette.secondary, palette.accent].map((hex) => (
                            <span
                              key={hex}
                              title={hex}
                              className="inline-block h-4 w-4 rounded-full border border-border"
                              style={{ backgroundColor: hex }}
                            />
                          ))}
                        </span>
                        {palette.name} ({palette.mode})
                      </dd>
                    </div>
                  )}
                </dl>
              </Card>
            )}
            {/* Stitch exports — close the loop: bring designs back in */}
            <Card>
              <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
                <h2 className="label-caps inline-flex items-center gap-2 text-foreground">
                  <span className="material-symbols text-[18px] text-primary">upload_file</span>
                  Artifact Archive &amp; Upload
                </h2>
                <div className="flex w-full flex-col gap-3 sm:w-auto sm:flex-row sm:items-center sm:flex-wrap">
                  {versions.length > 0 && (
                    <label className="inline-flex w-full items-center gap-2 text-sm text-muted-foreground sm:w-auto">
                      <span className="material-symbols shrink-0 text-[18px]">history</span>
                      <select
                        value={currentVersion?.key ?? ""}
                        onChange={(e) => setSelectedKey(e.target.value)}
                        className="input-paper !w-full !py-1.5 text-sm sm:!w-auto"
                        aria-label="Design version"
                      >
                        {versions.map((v, i) => (
                          <option key={v.key} value={v.key}>
                            Version {i + 1} — {fmtDate(v.firstAt)}
                            {i === versions.length - 1 ? " (current)" : ""}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                  <button
                    onClick={() => fileRef.current?.click()}
                    disabled={uploading}
                    className="btn-secondary min-h-[44px] w-full !px-4 !py-1.5 !text-sm sm:w-auto"
                  >
                    <span className="material-symbols text-[18px]">upload</span>
                    {uploading ? "Uploading…" : "Upload export"}
                  </button>
                </div>
                <input
                  ref={fileRef}
                  type="file"
                  accept=".md,.markdown,.txt,.html,.htm,.png,.jpg,.jpeg,.webp,.gif,.zip"
                  className="hidden"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    e.target.value = "";
                    if (file)
                      void (async () => {
                        const ok = await uploadFile(file);
                        if (ok && importOpen) {
                          setImportOpen(false);
                          toast("Design imported — preview and coverage updated.", "success");
                        }
                      })();
                  }}
                />
              </div>
              <p className="mb-4 text-sm text-muted-foreground">
                Zip your Stitch export folder and upload the zip — the app unpacks
                it screen by screen (each screen&apos;s HTML and images become
                separate entries). Single files work too. The design review and
                your Docs are then built from what was actually designed.
              </p>
              <div className="mb-4 flex flex-col gap-2 sm:flex-row sm:items-center">
                <input
                  value={importUrl}
                  onChange={(e) => setImportUrl(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") void importFromStitchLink();
                  }}
                  placeholder="Paste a Stitch project link to import its screens…"
                  aria-label="Stitch project link to import"
                  className="input-paper flex-1"
                />
                <button
                  type="button"
                  onClick={() => void importFromStitchLink()}
                  disabled={importingLink || !importUrl.trim()}
                  className="btn-secondary min-h-[44px] shrink-0"
                >
                  {importingLink ? "Importing…" : "Import from Stitch"}
                </button>
              </div>
              <div
                role="button"
                tabIndex={0}
                onClick={() => fileRef.current?.click()}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    fileRef.current?.click();
                  }
                }}
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragOver(true);
                }}
                onDragLeave={() => setDragOver(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setDragOver(false);
                  const file = e.dataTransfer.files?.[0];
                  if (file) void uploadFile(file);
                }}
                className={`mb-4 flex cursor-pointer flex-col items-center gap-1 rounded-md border border-dashed px-4 py-8 text-center transition-colors ${
                  dragOver
                    ? "border-primary bg-primary/5"
                    : "border-border bg-background hover:border-muted-foreground/50"
                }`}
              >
                <span className="material-symbols text-[28px] text-muted-foreground">
                  cloud_upload
                </span>
                <p className="text-sm font-medium text-foreground">
                  {uploading ? "Uploading…" : "Drop a Stitch export here, or click to browse"}
                </p>
                <p className="font-mono text-[11px] text-muted-foreground">
                  Zip, HTML, Markdown, or image files
                </p>
              </div>
              {visibleUploads.length === 0 ? (
                <EmptyState
                  icon="upload_file"
                  title="No exports yet"
                  description="Drop a Stitch export zip above — the app unpacks it screen by screen."
                />
              ) : (
                <>
                  <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                    <span className="label-caps text-muted-foreground">
                      Synthesized Artifact
                    </span>
                    <div className="flex items-center gap-2">
                      <a
                        href={`/api/uploads/zip?projectId=${projectId}${currentVersion?.key ? `&batchId=${encodeURIComponent(currentVersion.key)}` : ""}`}
                        download
                        className="inline-flex items-center gap-1.5 rounded-md border border-border bg-card px-2.5 py-1 text-xs font-medium text-muted-foreground transition-colors hover:border-primary/50 hover:text-foreground"
                        title="Download this design's files as a ZIP"
                      >
                        <span aria-hidden className="material-symbols text-[16px]">download</span>
                        Download ZIP
                      </a>
                      <span className="label-caps text-muted-foreground">
                        Viewport &amp; Actions
                      </span>
                    </div>
                  </div>
                  <ul className="space-y-2">
                  {visibleUploads.map((u) => (
                    <li
                      key={u.id}
                      className="flex items-center justify-between rounded-md border border-border bg-background px-3 py-2.5 text-sm"
                    >
                      <span className="flex min-w-0 items-center gap-2.5">
                        {/* Thumbnail: live scaled-down render of the screen. */}
                        <span className="relative block h-10 w-10 shrink-0 overflow-hidden rounded border border-border bg-card">
                          {u.type === "html" ? (
                            <iframe
                              title=""
                              aria-hidden
                              tabIndex={-1}
                              loading="lazy"
                              src={`/api/preview/${u.id}`}
                              sandbox="allow-scripts"
                              className="pointer-events-none absolute left-0 top-0 h-[400px] w-[400px] origin-top-left border-0"
                              style={{ transform: "scale(0.1)" }}
                            />
                          ) : (
                            <span className="flex h-full w-full items-center justify-center text-muted-foreground">
                              <span aria-hidden className="material-symbols text-[18px]">
                                {u.type === "screenshot" ? "image" : "description"}
                              </span>
                            </span>
                          )}
                        </span>
                        <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] uppercase text-primary">
                          {u.type}
                        </span>
                        <span className="truncate font-medium">{u.filename}</span>
                      </span>
                      <button
                        onClick={() => openPreview(0)}
                        title="Preview design"
                        className="ml-2 shrink-0 rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                      >
                        <span className="material-symbols text-[18px]">visibility</span>
                      </button>
                      <button
                        onClick={() => setConfirmDeleteUpload(u)}
                        title="Delete upload"
                        aria-label={`Delete upload ${u.filename}`}
                        className="ml-1 shrink-0 rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-destructive"
                      >
                        <span className="material-symbols text-[18px]">delete</span>
                      </button>
                    </li>
                  ))}
                  </ul>
                </>
              )}
              {error && (
                <p className="mt-3 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">
                  {error}
                </p>
              )}
            </Card>
            </div>

            <div className="space-y-4 self-start lg:col-span-5 lg:sticky lg:top-24">
            {/* Design Lint — deterministic, local checks on the latest Stitch HTML batch */}
            <Card>
              <div className="mb-2 flex flex-wrap items-start justify-between gap-2">
                <h2 className="label-caps inline-flex items-center gap-2 text-foreground">
                  <span className="material-symbols text-[18px] text-primary">fact_check</span>
                  Design Lint
                </h2>
                <div className="flex shrink-0 items-center gap-2">
                  {lintReport && lintReport.files > 0 && (
                    <span
                      className={`pill border text-xs ${
                        lintReport.counts.floor > 0
                          ? "border-score-low/40 bg-score-low/10 text-score-low"
                          : lintReport.counts.reflex > 0
                            ? "border-score-medium/40 bg-score-medium/10 text-score-medium"
                            : "border-score-high/40 bg-score-high/10 text-score-high"
                      }`}
                      title="Deterministic score: 100 minus weighted lint findings"
                    >
                      {lintReport.score}/100
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={() => void checkLintApplied()}
                    disabled={lintLoading || syncingStitch}
                    title="Pull the latest screens from Stitch and re-run lint to confirm whether fixes were applied"
                    className="btn-secondary !px-2.5 !py-1.5 !text-xs disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {lintLoading || syncingStitch ? "Checking…" : "Check if applied"}
                  </button>
                </div>
              </div>
              <p className="text-xs text-muted-foreground">
                Local checks on the latest imported Stitch screens: contrast, labels, focus, motion, and AI-design tells. Advisory only.
                {lintBatchId ? <span className="ml-1 font-mono text-[10px]">Batch {lintBatchId.slice(-8)}</span> : null}
                {lintCheckedAt ? <span className="ml-1 font-mono text-[10px]">· Checked {lintCheckedAt}</span> : null}
              </p>
              {lintLoading ? (
                <p className="mt-3 flex items-center gap-2 text-sm text-muted-foreground" role="status">
                  <Spinner className="h-4 w-4" /> Checking design files...
                </p>
              ) : uploads.length === 0 ? (
                <>
                  <p className="mt-3 text-sm text-muted-foreground">
                    Generate or import Stitch screens to run Design Lint — the actions below unlock as soon as screens are imported.
                  </p>
                  <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-md border border-dashed border-border bg-background p-3">
                    <p className="min-w-0 text-xs text-muted-foreground">
                      No screens imported yet — run Send to Stitch (auto) or Import generated UI first.
                    </p>
                    <div className="flex shrink-0 items-center gap-2">
                      <button
                        type="button"
                        disabled
                        title="Import or generate Stitch screens first"
                        className="btn-secondary !px-3 !py-1.5 !text-xs disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        Copy lint fixes
                      </button>
                      <button
                        type="button"
                        disabled
                        title="Import or generate Stitch screens first"
                        className="btn-primary !px-3 !py-1.5 !text-xs disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        Send lint fixes to Stitch
                      </button>
                    </div>
                  </div>
                </>
              ) : !lintReport || lintReport.files === 0 ? (
                <p className="mt-3 text-sm text-muted-foreground">
                  No HTML screens with stored content to lint yet.
                </p>
              ) : lintReport.findings.length === 0 ? (
                <p className="mt-3 rounded-md border border-score-high/30 bg-score-high/10 px-3 py-2 text-sm text-score-high">
                  No lint findings across {lintReport.files} screen{lintReport.files === 1 ? "" : "s"}.
                </p>
              ) : (
                <>
                  <div className="mt-3 flex flex-wrap gap-2 text-xs">
                    <span className="rounded border border-score-low/30 bg-score-low/10 px-2 py-0.5 text-score-low">
                      {lintReport.counts.floor} floor
                    </span>
                    <span className="rounded border border-score-medium/30 bg-score-medium/10 px-2 py-0.5 text-score-medium">
                      {lintReport.counts.reflex} reflex
                    </span>
                    <span className="rounded border border-border bg-muted px-2 py-0.5 text-muted-foreground">
                      {lintReport.counts.finish} finish
                    </span>
                  </div>
                  <ul className="mt-3 max-h-[340px] space-y-2 overflow-y-auto pr-1">
                    {lintReport.findings.slice(0, 12).map((f, i) => (
                      <li key={i} className="rounded-md border border-border bg-background px-3 py-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <span
                            className={`rounded border px-1.5 py-0.5 font-mono text-[10px] uppercase ${
                              f.severity === "floor"
                                ? "border-score-low/30 bg-score-low/10 text-score-low"
                                : f.severity === "reflex"
                                  ? "border-score-medium/30 bg-score-medium/10 text-score-medium"
                                  : "border-border bg-muted text-muted-foreground"
                            }`}
                          >
                            {f.severity}
                          </span>
                          <span className="font-mono text-[10px] text-muted-foreground">{f.ruleId}</span>
                          <span className="ml-auto truncate font-mono text-[10px] text-muted-foreground">
                            {f.file}{f.line ? `:${f.line}` : ""}
                          </span>
                        </div>
                        <p className="mt-1 text-xs text-foreground">{f.message}</p>
                        <p className="mt-0.5 text-[11px] text-muted-foreground">{f.suggestion}</p>
                      </li>
                    ))}
                  </ul>
                  {lintReport.findings.length > 12 && (
                    <p className="mt-2 font-mono text-[10px] text-muted-foreground">
                      + {lintReport.findings.length - 12} more finding{lintReport.findings.length - 12 === 1 ? "" : "s"}
                    </p>
                  )}
                  <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-md border border-border bg-background p-3">
                    <p className="min-w-0 text-xs text-muted-foreground">
                      These findings are written as instructions Stitch can apply in the existing project.
                    </p>
                    <div className="flex shrink-0 items-center gap-2">
                      <button
                        type="button"
                        onClick={() => void copyLintFixPrompt()}
                        className="btn-secondary !px-3 !py-1.5 !text-xs"
                      >
                        Copy lint fixes
                      </button>
                      <button
                        type="button"
                        onClick={() => void sendLintFixesToStitch()}
                        disabled={
                          autoGenerating ||
                          !docsIdeaId ||
                          generationInFlight ||
                          stitchDeveloping
                        }
                        title={
                          stitchDeveloping
                            ? stitchDevelopingNote ||
                              "Stitch is developing screens — fixes apply once the screens arrive"
                            : !docsIdeaId
                              ? "Open this page from Refine so the idea is known"
                              : "Apply these lint fixes to the existing Stitch screens in place (edits them — no new screens)"
                        }
                        className="btn-primary !px-3 !py-1.5 !text-xs disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        {autoGenerating ? "Sending…" : "Send lint fixes to Stitch"}
                      </button>
                    </div>
                  </div>
                </>
              )}
            </Card>

            {/* Feature coverage — advisory checklist against the current version */}
            <Card>
              <div className="mb-3 flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h2 className="label-caps inline-flex items-center gap-2 text-foreground">
                    <span className="material-symbols text-[18px] text-primary">checklist</span>
                    Feature Coverage Audit
                  </h2>
                  {features.length > 0 && uploads.length > 0 && (
                    <p className="mt-1 font-mono text-[11px] text-muted-foreground">
                      {coveredCount} of {features.length} architectural spec requirements mapped
                    </p>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {features.length > 0 && uploads.length > 0 && (
                    <span
                      className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium ${
                        readyForDocs
                          ? "border-score-high/40 bg-score-high/10 text-score-high"
                          : "border-score-medium/40 bg-score-medium/10 text-score-medium"
                      }`}
                    >
                      <span className="material-symbols text-[16px]">
                        {readyForDocs ? "check_circle" : "pending"}
                      </span>
                      {readyForDocs
                        ? "Ready for docs"
                        : coverageWarning && coveredCount === features.length
                          ? "Check coverage — one screen for all"
                          : `${features.length - coveredCount} feature${features.length - coveredCount === 1 ? "" : "s"} not yet covered`}
                    </span>
                  )}
                  {features.length > 0 && uploads.length > 0 && (
                    <button
                      onClick={() => void analyzeWithAi()}
                      disabled={analyzing}
                      className="btn-secondary min-h-[40px] !px-4 !py-1.5 !text-sm"
                    >
                      {analyzing ? "Analyzing with AI…" : "Analyze with AI"}
                    </button>
                  )}
                  {features.length > 0 &&
                    uploads.length > 0 &&
                    coveredCount < features.length && (
                      <button
                        onClick={() => void copyMissingFeatures()}
                        className="shrink-0 font-mono text-[11px] text-primary hover:underline"
                        aria-label="Copy all missing features at once"
                      >
                        {copiedMissing ? "Copied" : "Copy missing features"}
                      </button>
                    )}
                  {features.length > 0 &&
                    uploads.length > 0 &&
                    coveredCount < features.length && (
                      <button
                        type="button"
                        onClick={() => void sendCoverageFixesToStitch()}
                        disabled={
                          autoGenerating ||
                          !docsIdeaId ||
                          generationInFlight ||
                          stitchDeveloping
                        }
                        title={
                          stitchDeveloping
                            ? stitchDevelopingNote ||
                              "Stitch is developing screens — fixes apply once the screens arrive"
                            : !docsIdeaId
                              ? "Open this page from Refine so the idea is known"
                              : "Apply these missing-feature fixes to the existing Stitch screens in place (edits them — no new screens)"
                        }
                        className="btn-primary !px-3 !py-1.5 !text-xs disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        {autoGenerating ? "Sending…" : "Send fixes to Stitch"}
                      </button>
                    )}
                </div>
              </div>
              <p className="mb-4 text-sm text-muted-foreground">
                Each feature from your approved idea, checked against the
                screens in the selected version above. Advisory only — the
                toggle on each row lets you correct the automatic guess, and
                Docs stays open either way.
              </p>
              {coverageWarning && features.length > 0 && uploads.length > 0 && (
                <p className="mb-4 rounded-md border border-score-medium/40 bg-score-medium/10 px-3 py-2 text-xs text-foreground">
                  {coverageWarning}
                </p>
              )}
              {features.length > 0 && uploads.length > 0 && (
                <div className="mb-4">
                  {analyzeError && (
                    <p className="mt-2 text-sm text-destructive">{analyzeError}</p>
                  )}
                  {Object.keys(aiResults).length > 0 && !analyzing && (
                    <p className="mt-2 text-xs text-muted-foreground">
                      AI analysis complete — review the results below. Toggle any row to correct it.
                    </p>
                  )}
                  <p className="mt-2 text-xs text-muted-foreground">
                    AI results don&apos;t persist across navigation. Manual toggles do.
                  </p>
                </div>
              )}
              {features.length === 0 ? (
                <EmptyState
                  icon="checklist"
                  title="No features to check yet"
                  description="Draft them in Refine with “Draft idea from analysis”, then upload your Stitch export here to check coverage."
                />
              ) : uploads.length === 0 ? (
                <div className="space-y-3">
                  <EmptyState
                    icon="upload_file"
                    title="No exports uploaded yet"
                    description="Your features are already in the Stitch prompt above — Stitch was told to design screens for every one of them. Upload your Stitch export and this checklist will verify each feature made it into the design."
                  />
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-dashed border-border bg-background p-3">
                    <p className="min-w-0 text-xs text-muted-foreground">
                      Send fixes to Stitch unlocks once screens are imported — it edits those screens in place.
                    </p>
                    <button
                      type="button"
                      disabled
                      title="Import or generate Stitch screens first"
                      className="btn-primary !px-3 !py-1.5 !text-xs disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      Send fixes to Stitch
                    </button>
                  </div>
                </div>
              ) : (
                <>
                  <ul className="space-y-2">
                    {coverage.map((c, i) => (
                      <li
                        key={i}
                        className="flex items-center justify-between gap-3 rounded-md border border-border bg-background px-3 py-2.5"
                      >
                        <span className="min-w-0">
                          <span className="block text-sm font-medium text-foreground">
                            {c.feature}
                          </span>
                          {c.matched && !c.overridden && (
                            <span className="mt-0.5 block truncate font-mono text-xs text-score-high">
                              Auto-matched: {c.matched}
                            </span>
                          )}
                          {c.aiReason && c.fromAi && !c.overridden && (
                            <span className="mt-0.5 block text-xs text-muted-foreground">
                              AI: {c.aiReason}
                            </span>
                          )}
                          {c.overridden && (
                            <span className="mt-0.5 block text-xs text-muted-foreground">
                              set manually · was{" "}
                              <button
                                onClick={() => clearOverride(i)}
                                className="underline hover:text-foreground"
                              >
                                auto ({c.auto ? "covered" : "uncovered"})
                              </button>
                            </span>
                          )}
                        </span>
                        <button
                          onClick={() => toggleOverride(i)}
                          role="switch"
                          aria-checked={c.covered}
                          aria-label={`Mark feature "${c.feature}" as ${c.covered ? "uncovered" : "covered"}`}
                          title={c.covered ? "Mark as uncovered" : "Mark as covered"}
                          className="switch-telemetry"
                          data-on={c.covered}
                        >
                          <span />
                        </button>
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </Card>

            {/* Design review — AI checks the design/prompt covers the idea */}
            <Card>
              <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
                <h2 className="label-caps inline-flex items-center gap-2 text-foreground">
                  <span className="material-symbols text-[18px] text-primary">search</span>
                  Synthesis Scorecard
                </h2>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    onClick={runReview}
                    disabled={reviewing || uploads.length === 0}
                    title={uploads.length === 0 ? "Upload a Stitch export first" : undefined}
                    className="btn-secondary !px-4 !py-1.5 !text-sm disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {reviewing
                      ? "Reviewing…"
                      : review
                        ? "Re-run review"
                        : "Review my design"}
                  </button>
                  {uploads.length === 0 && (
                    <button
                      type="button"
                      disabled
                      title="Import or generate Stitch screens first"
                      className="btn-primary !px-3 !py-1.5 !text-xs disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      Send fixes to Stitch
                    </button>
                  )}
                </div>
              </div>
              <p className="mb-4 text-sm text-muted-foreground">
                Compares your idea&apos;s features against your uploaded Stitch
                design exports — flags gaps and suggests fixes. This review and
                the coverage audit above are two separate checks, so they can
                disagree — the audit reads the screens, the review reads the
                prompt and design together.
                {uploads.length === 0 && (
                  <span className="mt-1 block font-medium text-foreground">
                    Upload a Stitch export above to enable the review.
                  </span>
                )}
              </p>

              {review && (
                <div className="space-y-4">
                  <div className="rounded-md border border-border bg-background p-4">
                    <div className="flex items-end justify-between gap-3">
                      <span className="label-caps text-muted-foreground">
                        Alignment index
                      </span>
                      <span className="font-serif text-4xl leading-none text-primary">
                        {review.alignmentScore}
                        <span className="text-2xl text-muted-foreground">/10</span>
                      </span>
                    </div>
                    <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-muted">
                      <div
                        className="h-full rounded-full bg-score-high transition-all"
                        style={{
                          width: `${Math.min(100, Math.max(0, (review.alignmentScore / 10) * 100))}%`,
                        }}
                      />
                    </div>
                  </div>
                  <div className="grid gap-4 sm:grid-cols-2">
                    <div>
                      <h3 className="label-caps mb-2 inline-flex items-center gap-1.5 text-foreground">
                        <span className="material-symbols text-[16px] text-score-high">
                          check_circle
                        </span>
                        Covered strengths
                      </h3>
                      <ul className="space-y-1 text-sm">
                        {review.matches?.map((m, i) => (
                          <li key={i} className="text-foreground/80">
                            {m}
                          </li>
                        ))}
                      </ul>
                    </div>
                    <div>
                      <h3 className="label-caps mb-2 inline-flex items-center gap-1.5 text-foreground">
                        <span className="material-symbols text-[16px] text-score-medium">
                          warning
                        </span>
                        Identified gaps
                      </h3>
                      <ul className="space-y-1 text-sm">
                        {review.gaps?.map((g, i) => (
                          <li key={i} className="text-foreground/80">
                            {g}
                          </li>
                        ))}
                      </ul>
                    </div>
                  </div>

                  {/* Close the loop: the review's gaps are already written as
                      instructions, so they can go straight back to Stitch
                      instead of being read and retyped. */}
                  {(review.gaps?.length > 0 || review.recommendations?.length > 0) && (
                    <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-border bg-background p-3">
                      <p className="min-w-0 text-xs text-muted-foreground">
                        These gaps are written as instructions Stitch can apply.
                      </p>
                      <div className="flex shrink-0 items-center gap-2">
                        <button
                          onClick={() => void copyFixPrompt()}
                          className="btn-secondary !px-3 !py-1.5 !text-xs"
                        >
                          Copy fixes
                        </button>
                        <button
                          onClick={() => void sendFixesToStitch()}
                          disabled={
                            autoGenerating ||
                            !docsIdeaId ||
                            generationInFlight ||
                            stitchDeveloping
                          }
                          title={
                            stitchDeveloping
                              ? stitchDevelopingNote ||
                                "Stitch is developing screens — fixes apply once the screens arrive"
                              : !docsIdeaId
                                ? "Open this page from Refine so the idea is known"
                                : "Apply these fixes to the existing Stitch screens in place (edits them — no new screens)"
                          }
                          className="btn-primary !px-3 !py-1.5 !text-xs disabled:cursor-not-allowed disabled:opacity-50"
                        >
                          {autoGenerating ? "Sending…" : "Send fixes to Stitch"}
                        </button>
                      </div>
                    </div>
                  )}

                  {review.recommendations?.length > 0 && (
                    <div>
                      <div className="mb-2 flex items-center justify-between gap-2">
                        <h3 className="label-caps inline-flex items-center gap-1.5 text-foreground">
                          Recommended fix (paste into Stitch)
                        </h3>
                        <button
                          onClick={() => void copyAllRecommendations()}
                          className="shrink-0 font-mono text-[11px] text-primary hover:underline"
                          aria-label="Copy all recommendations at once"
                        >
                          {copiedAllRecs ? "Copied all" : "Copy all fixes"}
                        </button>
                      </div>
                      <ul className="space-y-2 text-sm">
                        {review.recommendations.map((r, i) => (
                          <li
                            key={i}
                            className="rounded-md border border-border bg-background p-2.5 text-foreground/80"
                          >
                            <div className="flex items-start justify-between gap-2">
                              <span>{r}</span>
                              <button
                                onClick={() => void copyRecommendation(i, r)}
                                className="shrink-0 font-mono text-[11px] text-primary hover:underline"
                                aria-label="Copy this recommendation"
                              >
                                {copiedRec === i ? "Copied" : "Copy snippet"}
                              </button>
                            </div>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>
              )}
            </Card>
            </div>
          </div>
          </div>
        )}

        {/* Strict pipeline: Design → Docs (no skipping, no back) */}
        {docsIdeaId && (
          <div className="mt-8 border-t border-border pt-6 md:mt-10">
            <Link href={`/docs/${docsIdeaId}`} className="btn-primary min-h-[56px] w-full justify-center !py-4 text-base">
              Continue to Docs
              <span className="material-symbols text-[20px]">arrow_forward</span>
            </Link>
          </div>
        )}
      </div>

      {/* Connect-Stitch popup: shown when no API key is connected yet;
          saving a working key resumes the auto-generation immediately. */}
      {connectOpen && (
        <div className="fixed inset-0 z-[70] flex items-center justify-center p-3 sm:p-6">
          <button
            type="button"
            aria-label="Close connect dialog"
            onClick={() => setConnectOpen(false)}
            className="absolute inset-0 bg-background/60 backdrop-blur-md"
          />
          <section
            ref={connectPanelRef}
            role="dialog"
            aria-modal="true"
            aria-label="Connect Stitch"
            className="card-paper relative w-full max-w-md p-5 shadow-2xl"
          >
            <div className="mb-1 flex items-start justify-between gap-3">
              <h2 className="font-serif text-xl font-medium text-foreground">Connect Stitch</h2>
              <button
                type="button"
                onClick={() => setConnectOpen(false)}
                aria-label="Close"
                className="btn-ghost !px-2 !py-1.5 shrink-0"
              >
                <span aria-hidden className="material-symbols text-[18px]">close</span>
              </button>
            </div>
            <p className="text-sm leading-relaxed text-muted-foreground">
              {connectIntent === "import"
                ? `Project ${importUrl.match(/(?:projects?|screens)\/(\d{6,})/)?.[1] ?? "in the link"} cannot be read with the current Stitch key. Paste the API key from the Stitch account that owns the project — the import starts again as soon as the key is saved.`
                : "Auto-generation runs through Google's Stitch API with your own key — your design is created in your Stitch account, then imported here."}
            </p>
            <ol className="mt-3 list-decimal space-y-1 pl-5 text-sm text-muted-foreground">
              <li>
                Open{" "}
                <a
                  href="https://stitch.google.com/settings"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="font-medium text-primary hover:text-primary-hover"
                >
                  Stitch Settings
                </a>{" "}
                (sign in to the Stitch account that owns the project) and create an API key.
              </li>
              <li>Paste it below — it&apos;s stored encrypted and never shown again.</li>
            </ol>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void saveStitchKeyAndContinue();
              }}
            >
              <label className="mt-4 flex flex-col gap-1.5">
                <span className="label-caps text-muted-foreground">Stitch API key</span>
                <input
                  type="password"
                  name="stitch-api-key"
                  autoComplete="off"
                  value={connectKey}
                  onChange={(e) => setConnectKey(e.target.value)}
                  placeholder="AIza…"
                  aria-label="Stitch API key"
                  className="input-paper"
                />
              </label>
              {connectError && (
                <p role="alert" className="mt-3 rounded-md border border-score-low/30 bg-score-low/10 px-3 py-2 text-sm text-score-low">
                  {connectError}
                </p>
              )}
              <div className="mt-4 flex flex-wrap justify-end gap-2">
                <button type="button" onClick={() => setConnectOpen(false)} className="btn-ghost">
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={connectBusy || !connectKey.trim()}
                  className="btn-primary"
                >
                  {connectBusy
                    ? "Connecting…"
                    : connectIntent === "import"
                      ? "Connect & import"
                      : "Connect & generate"}
                </button>
              </div>
            </form>
          </section>
        </div>
      )}

      {/* Import dialog: bring an already-generated design in by link or ZIP */}
      <Modal open={importOpen} onClose={() => setImportOpen(false)} title="Import generated UI">
        <p className="text-sm leading-relaxed text-muted-foreground">
          Already generated your design in Stitch? Bring it in — by project
          link, or with the downloaded ZIP.
        </p>
        <div className="mt-4 grid grid-cols-2 rounded-full border border-border bg-muted p-1" role="group" aria-label="Import method">
          <button
            type="button"
            aria-pressed={importMode === "link"}
            onClick={() => setImportMode("link")}
            className={`rounded-full px-3 py-1.5 text-xs font-medium transition-colors ${
              importMode === "link" ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground"
            }`}
          >
            Stitch link
          </button>
          <button
            type="button"
            aria-pressed={importMode === "zip"}
            onClick={() => setImportMode("zip")}
            className={`rounded-full px-3 py-1.5 text-xs font-medium transition-colors ${
              importMode === "zip" ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground"
            }`}
          >
            ZIP / file upload
          </button>
        </div>

        {importMode === "link" ? (
          <div className="mt-4 flex flex-col gap-3">
            <label className="flex flex-col gap-1.5">
              <span className="label-caps text-muted-foreground">Stitch project link</span>
              <input
                value={importUrl}
                onChange={(e) => setImportUrl(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void importFromStitchLink();
                }}
                placeholder="https://stitch.withgoogle.com/projects/…"
                aria-label="Stitch project link"
                className="input-paper"
                autoFocus
              />
            </label>
            <p className="text-xs leading-relaxed text-muted-foreground">
              Screens already in this project are skipped — importing the same
              link twice never duplicates.
            </p>
            {importError && (
              <p
                role="alert"
                className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs leading-relaxed text-destructive"
              >
                {importError}
              </p>
            )}
            <div className="flex flex-wrap justify-end gap-2">
              <button type="button" onClick={() => setImportOpen(false)} className="btn-ghost">
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void importFromStitchLink()}
                disabled={importingLink || !importUrl.trim()}
                className="btn-primary"
              >
                {importingLink ? "Importing…" : "Import screens"}
              </button>
            </div>
          </div>
        ) : (
          <div className="mt-4 flex flex-col gap-3">
            <div
              role="button"
              tabIndex={0}
              aria-label="Drop your Stitch export here, or click to browse"
              onClick={() => fileRef.current?.click()}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  fileRef.current?.click();
                }
              }}
              onDragOver={(e) => {
                e.preventDefault();
                setDragOver(true);
              }}
              onDragLeave={() => setDragOver(false)}
              onDrop={async (e) => {
                e.preventDefault();
                setDragOver(false);
                const file = e.dataTransfer.files?.[0];
                if (file && (await uploadFile(file))) {
                  setImportOpen(false);
                  toast("Design imported — preview and coverage updated.", "success");
                }
              }}
              className={`rounded-xl border-2 border-dashed px-5 py-8 text-center transition-colors ${
                dragOver ? "border-primary bg-primary/5" : "border-border"
              }`}
            >
              {uploading ? (
                <span className="flex flex-col items-center gap-2 text-sm text-muted-foreground" role="status">
                  <Spinner className="h-6 w-6" /> Importing your design…
                </span>
              ) : (
                <>
                  <span aria-hidden className="material-symbols text-[32px] text-primary">upload_file</span>
                  <span className="mt-1 block text-sm font-medium text-foreground">
                    Drop your Stitch export here, or click to browse
                  </span>
                  <span className="mt-0.5 block text-xs text-muted-foreground">
                    ZIP, HTML, Markdown, or image files
                  </span>
                </>
              )}
            </div>
            <div className="flex justify-end">
              <button type="button" onClick={() => setImportOpen(false)} className="btn-ghost">
                Cancel
              </button>
            </div>
          </div>
        )}
      </Modal>

      {/* Stitch UI preview viewer */}
      {previewOpen && (
        <PreviewViewer
          uploads={previewItems}
          contents={previewContents}
          index={previewIndex}
          setIndex={setPreviewIndex}
          mode={previewMode}
          setMode={setPreviewMode}
          loading={previewLoading}
          onClose={closePreview}
        />
      )}

      {confirmDeleteUpload && (
        <ConfirmDialog
          title="Delete this upload?"
          message={`“${confirmDeleteUpload.filename}” will be permanently removed from this project's design references.`}
          confirmLabel="Delete upload"
          onCancel={() => setConfirmDeleteUpload(null)}
          onConfirm={() => {
            const id = confirmDeleteUpload.id;
            setConfirmDeleteUpload(null);
            void deleteUpload(id);
          }}
        />
      )}
    </div>
  );
}

/**
 * Full-screen viewer for Stitch HTML exports. Phone frame or desktop
 * browser frame, swipe/arrow/keyboard navigation, thumbnail strip.
 * HTML renders in a sandboxed iframe — export scripts can't touch the app.
 */
function PreviewViewer({
  uploads,
  contents,
  index,
  setIndex,
  mode,
  setMode,
  loading,
  onClose,
}: {
  uploads: (DesignUpload & { isScreenshot: boolean })[];
  contents: Record<string, string>;
  index: number;
  setIndex: (i: number) => void;
  mode: "phone" | "desktop";
  setMode: (m: "phone" | "desktop") => void;
  loading: boolean;
  onClose: () => void;
}) {
  const current = uploads[index];
  const isScreenshot = current?.isScreenshot;
  const html = current ? contents[current.id] : null;
  const count = uploads.length;

  // Touch swipe support.
  const touchX = useRef<number | null>(null);
  function onTouchStart(e: React.TouchEvent) {
    touchX.current = e.touches[0].clientX;
  }
  function onTouchEnd(e: React.TouchEvent) {
    if (touchX.current === null) return;
    const dx = e.changedTouches[0].clientX - touchX.current;
    if (dx < -40) setIndex(Math.min(index + 1, count - 1));
    if (dx > 40) setIndex(Math.max(index - 1, 0));
    touchX.current = null;
  }

  return (
    <div
      className="fixed inset-0 z-[70] flex flex-col bg-background"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="Design preview"
    >
      {/* Top bar */}
      <div
        className="flex shrink-0 items-center justify-between gap-3 border-b border-border px-4 py-3"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex min-w-0 items-center gap-3">
          <button
            onClick={onClose}
            className="rounded-md p-2 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            aria-label="Close preview"
          >
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="M18 6 6 18M6 6l12 12"/></svg>
          </button>
          <span className="truncate font-mono text-sm text-foreground/80">
            {current?.filename ?? "No screens"}
          </span>
          {count > 1 && (
            <span className="shrink-0 font-mono text-xs text-muted-foreground">
              {index + 1} of {count}
            </span>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1 rounded-md border border-border bg-muted p-1">
          <button
            onClick={() => setMode("phone")}
            className={`rounded px-3 py-1.5 text-xs font-medium transition-colors ${
              mode === "phone" ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground"
            }`}
          >
            Phone
          </button>
          <button
            onClick={() => setMode("desktop")}
            className={`rounded px-3 py-1.5 text-xs font-medium transition-colors ${
              mode === "desktop" ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground"
            }`}
          >
            Desktop
          </button>
        </div>
      </div>

      {/* Stage — stretch, so the frame can take the full height. With
          `items-center` the middle wrapper had no definite height, `h-full`
          resolved against auto, and the desktop frame collapsed to the
          iframe's intrinsic 150px. */}
      <div
        className="flex min-h-0 flex-1 items-stretch justify-center gap-2 px-2 pb-2 sm:gap-4 sm:px-6"
        onClick={(e) => e.stopPropagation()}
        onTouchStart={onTouchStart}
        onTouchEnd={onTouchEnd}
      >
        {/* Prev */}
        {count > 1 && (
          <button
            onClick={() => setIndex(Math.max(index - 1, 0))}
            disabled={index === 0}
            className="shrink-0 self-center rounded-full border border-border bg-card p-2.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-30"
            aria-label="Previous screen"
          >
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="m15 18-6-6 6-6"/></svg>
          </button>
        )}

        {/* Frame */}
        <div className="flex h-full min-h-0 min-w-0 flex-1 items-center justify-center py-2">
          {loading || !html ? (
            loading ? (
              <div className="flex flex-col items-center gap-3 text-sm text-muted-foreground" role="status">
                <Spinner />
                <span>Loading screens…</span>
              </div>
            ) : (
              <p className="text-sm text-muted-foreground">
                {isScreenshot ? "Screenshot not saved — re-upload your Stitch export to enable previews." : "Could not load this screen."}
              </p>
            )
          ) : isScreenshot ? (
            <div className="flex h-full min-h-0 w-full items-center justify-center">
              <img
                src={html}
                alt={current.filename}
                className="max-h-full max-w-full rounded-lg border border-border object-contain shadow-2xl"
                style={mode === "phone" ? { width: 375, maxWidth: "92vw" } : {}}
              />
            </div>
          ) : mode === "phone" ? (
            // Height drives the width: the frame always fits the stage, and
            // the 9:18.5 ratio keeps the phone proportion at any window size.
            <div
              className="flex min-h-0 flex-col overflow-hidden rounded-[2.5rem] border-[10px] border-neutral-800 bg-neutral-800 shadow-2xl"
              // Cap the height at a real phone's (420 × 18.5/9 ≈ 863) so the
              // 9:18.5 ratio holds; without the cap a tall window stretched
              // the frame to 420 × 1546.
              style={{ height: "min(100%, 863px)", aspectRatio: "9 / 18.5", maxWidth: "92vw" }}
            >
              <div className="relative z-10 flex h-7 shrink-0 items-center justify-center bg-neutral-800">
                <div className="h-5 w-28 rounded-full bg-black" />
              </div>
              <iframe
                title={current.filename}
                src={`/api/preview/${current.id}`}
                sandbox="allow-scripts"
                className="min-h-0 w-full flex-1 bg-white"
              />
            </div>
          ) : (
            // Desktop: fill the stage, cap at a real desktop viewport so the
            // page inside is laid out at a believable width.
            <div className="flex h-full min-h-0 w-full max-w-[1280px] flex-col overflow-hidden rounded-xl border border-border bg-card shadow-2xl">
              <div className="flex h-10 shrink-0 items-center gap-2 bg-muted px-4">
                <span className="h-3 w-3 rounded-full bg-red-500/80" />
                <span className="h-3 w-3 rounded-full bg-yellow-500/80" />
                <span className="h-3 w-3 rounded-full bg-green-500/80" />
                <span className="ml-3 truncate rounded-md border border-border bg-card px-3 py-1 font-mono text-xs text-muted-foreground">
                  {current.filename}
                </span>
              </div>
              <iframe
                title={current.filename}
                src={`/api/preview/${current.id}`}
                sandbox="allow-scripts"
                className="min-h-0 w-full flex-1 bg-white"
              />
            </div>
          )}
        </div>

        {/* Next */}
        {count > 1 && (
          <button
            onClick={() => setIndex(Math.min(index + 1, count - 1))}
            disabled={index === count - 1}
            className="shrink-0 rounded-full border border-border bg-card p-2.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-30"
            aria-label="Next screen"
          >
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="m9 18 6-6-6-6"/></svg>
          </button>
        )}
      </div>

      {/* Thumbnails + dots */}
      {count > 1 && (
        <div
          className="flex shrink-0 items-center justify-center gap-2 overflow-x-auto px-4 pb-4"
          onClick={(e) => e.stopPropagation()}
        >
          {uploads.map((u, i) => (
            <button
              key={u.id}
              onClick={() => setIndex(i)}
              title={u.filename}
              className={`h-2.5 rounded-full transition-all ${
                i === index ? "w-8 bg-primary" : "w-2.5 bg-border hover:bg-muted-foreground/50"
              }`}
              aria-label={`Go to screen ${i + 1}: ${u.filename}`}
            />
          ))}
        </div>
      )}
    </div>
  );
}
