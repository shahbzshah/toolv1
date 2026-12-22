/**
 * Model picker + streaming for Scout rooms, built on The-Tool's AI config:
 *  - "megahai" → the shared Megahent AI key from Settings (MEGAHAI_API_KEY);
 *  - "openai"  → the signed-in user's own OpenAI-compatible key (BYOK).
 * Rooms are AI-only: there is no local engine — with nothing picked, a room
 * uses the first answering provider's default model (Megahent AI · auto).
 * Keys never leave the server; the client only sees model ids and notes.
 */
import { AIConfigError, providerHeaders, resolveAi } from "@/lib/ai";

export type ScoutProviderId = "megahai" | "openai";

type Cfg = {
  id: ScoutProviderId;
  label: string;
  dot: string;
  baseUrl: string;
  key: string;
  defaultModel: string;
  /** Extra model ids to offer besides whatever /models returns (vault "add model"). */
  extraModels: string[];
};

export type ScoutModelInfo = { id: string; name: string; available: boolean };

export type ScoutProviderInfo = {
  id: ScoutProviderId;
  label: string;
  dot: string;
  available: boolean;
  note: string;
  models: ScoutModelInfo[];
};

export type ScoutModelList = {
  providers: ScoutProviderInfo[];
  /** Model a room uses when nothing is picked, e.g. "megahai:auto" ("" when no key is configured). */
  default: string;
};

async function cfgFor(userId: string | null, which: ScoutProviderId): Promise<{ cfg: Cfg | null; note: string }> {
  try {
    const { getSharedKeyMode } = await import("@/lib/settings");
    const mode = await getSharedKeyMode();
    if (which === "openai") {
      if (mode === "on") {
        // Workspace OpenAI-compatible endpoint (Settings → System vault):
        // shared for every account and replaces MegahAI while it is set.
        const { getWorkspaceCompatConfig } = await import("@/lib/user-ai");
        const compat = await getWorkspaceCompatConfig();
        if (compat) {
          return {
            cfg: {
              id: "openai",
              label: "OpenAI-compatible",
              dot: "lime",
              baseUrl: compat.baseUrl,
              key: compat.apiKey,
              defaultModel: compat.model,
              extraModels: compat.extraModels,
            },
            note: "",
          };
        }
        return { cfg: null, note: "No OpenAI-compatible endpoint set — an admin can add one in Settings → System vault" };
      }
      // Shared key mode OFF → the user's own OpenAI-compatible (BYOK) config.
      if (!userId) return { cfg: null, note: "Sign in to use your own key" };
      const r = await resolveAi(userId);
      if (r.provider !== "openai") {
        return { cfg: null, note: "No personal key saved — add one in Settings → AI" };
      }
      return {
        cfg: { id: "openai", label: "Your AI (BYOK)", dot: "lime", baseUrl: r.baseUrl, key: r.apiKey, defaultModel: r.model, extraModels: [] },
        note: "",
      };
    }
    // Shared Megahent AI provider — only available when the shared mode is ON.
    if (mode === "off") {
      return { cfg: null, note: "Shared AI key is OFF — use a model from your own key, or turn the shared key on in Settings → System vault" };
    }
    const r = await resolveAi(null);
    if (r.provider !== "megahai") {
      return { cfg: null, note: "Workspace AI runs on the OpenAI-compatible endpoint — pick that provider instead" };
    }
    return {
      cfg: { id: "megahai", label: "Megahent AI", dot: "emerald", baseUrl: r.baseUrl, key: r.apiKey, defaultModel: r.model, extraModels: [] },
      note: "",
    };
  } catch (err) {
    if (err instanceof AIConfigError) {
      // resolveAi's shared-mode messages are already actionable.
      return { cfg: null, note: err.message };
    }
    return { cfg: null, note: err instanceof Error ? err.message : "not configured" };
  }
}

type ProbeResult = { at: number; available: boolean; note: string; models: string[] };
const cache = new Map<string, ProbeResult>();
const pending = new Map<string, Promise<ProbeResult>>();
const CACHE_MS = 5 * 60 * 1000;

// Preference order for the dropdown + probe candidates (generic chat models first; 'auto' routers on top).
const MODEL_PREF = [
  /^auto$/i, /^gpt-oss/i, /^gpt-5/i, /^llama-3\.3/i, /^qwen3?\.?[0-9]*(-max|-plus|-35b|-32b|-27b)?$/i,
  /^deepseek-v[34]/i, /^gemini-[0-9]/i, /^claude-haiku/i, /^mistral-(small|medium|large)/i, /^glm-[45]/i, /^nemotron/i,
];

function modelRank(id: string): number {
  for (let i = 0; i < MODEL_PREF.length; i += 1) if (MODEL_PREF[i].test(id)) return i;
  return MODEL_PREF.length;
}

export function sortModels(ids: string[]): string[] {
  return [...ids].sort((a, b) => modelRank(a) - modelRank(b) || a.length - b.length || a.localeCompare(b));
}

// Not chat models: embeddings, speech, image/video, rerankers, moderation, OCR, etc.
const NON_CHAT =
  /(^|[-/_. ])(embed|embedding|embeddings|embedqa|tts|asr|whisper|audio|voice|image|images|img|video|realtime|transcribe|rerank|moderation|guard|safety|clip|nvclip|ocr|diffusion|flux|journey|midijourney|detector|tokenizer|decision|decider|translate|riva|retriev|pii|glider|calib|omni|vl|vision|speech)([-/_. ]|$)/i;

async function tryChat(cfg: Cfg, model: string, timeoutMs = 10000): Promise<{ ok: boolean; status: number }> {
  const r = await fetch(`${cfg.baseUrl}/chat/completions`, {
    method: "POST",
    headers: providerHeaders(cfg.baseUrl, cfg.key),
    body: JSON.stringify({ model, messages: [{ role: "user", content: "ok" }], max_tokens: 1, stream: false }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (r.ok) return { ok: true, status: r.status };
  await r.text().catch(() => {});
  return { ok: false, status: r.status };
}

async function probe(cfg: Cfg): Promise<ProbeResult> {
  let models: string[] = [];
  let note = "";
  let available = false;
  try {
    const r = await fetch(`${cfg.baseUrl}/models`, {
      headers: { Authorization: `Bearer ${cfg.key}` },
      signal: AbortSignal.timeout(10000),
    });
    if (!r.ok) {
      note = `GET /models → HTTP ${r.status}`;
    } else {
      const j = (await r.json()) as { data?: Array<{ id?: string }> };
      models = sortModels([...new Set((j.data || []).map((m) => String(m.id)).filter(Boolean))]);
    }
  } catch (err) {
    note = `GET /models failed: ${err instanceof Error ? err.message : "network error"}`;
  }
  if (models.length) {
    // Up to 3 tiny chat probes: some free models are rate-limited (429) while others answer fine.
    const candidates = models.filter((id) => !NON_CHAT.test(id)).slice(0, 3);
    const tried: Array<{ model: string; res: string }> = [];
    for (const model of candidates) {
      try {
        const res = await tryChat(cfg, model);
        tried.push({ model, res: res.ok ? "ok" : `HTTP ${res.status}` });
        if (res.ok) {
          available = true;
          break;
        }
      } catch (err) {
        tried.push({ model, res: err instanceof Error ? err.message : "error" });
      }
    }
    if (!available) {
      note = tried.length
        ? `chat probe: ${tried[0].model} → ${tried[0].res}${tried.length > 1 ? ` (+${tried.length - 1} more refused)` : ""}`
        : "no chat model found in /models";
    }
  }
  return { at: Date.now(), available, note, models };
}

async function providerStatus(cfg: Cfg, fresh = false): Promise<ProbeResult> {
  const key = `${cfg.id}:${cfg.baseUrl}`;
  const hit = cache.get(key);
  if (!fresh && hit && Date.now() - hit.at < CACHE_MS) return hit;
  const inflight = pending.get(key);
  if (inflight) return inflight;
  const promise = probe(cfg)
    .then((st) => {
      cache.set(key, st);
      pending.delete(key);
      return st;
    })
    .catch((err) => {
      pending.delete(key);
      throw err;
    });
  pending.set(key, promise);
  return promise;
}

export async function listModels(userId: string | null, opts: { fresh?: boolean } = {}): Promise<ScoutModelList> {
  const providers: ScoutProviderInfo[] = [];
  const defaults = new Map<string, string>();
  for (const which of ["megahai", "openai"] as ScoutProviderId[]) {
    const { cfg, note } = await cfgFor(userId, which);
    if (!cfg) {
      providers.push({
        id: which,
        label: which === "megahai" ? "Megahent AI" : "OpenAI-compatible",
        dot: which === "megahai" ? "emerald" : "lime",
        available: false,
        note,
        models: [],
      });
      continue;
    }
    const st = await providerStatus(cfg, Boolean(opts.fresh));
    // Configured models (the saved default + any "extra models" typed into
    // System vault) always appear — the endpoint's /models list is a bonus,
    // not a gate, so a newly added model is pickable right away.
    const configured = [cfg.defaultModel, ...cfg.extraModels].filter(Boolean);
    const ids = sortModels([...new Set([...configured, ...st.models])]);
    defaults.set(cfg.id, cfg.defaultModel);
    providers.push({
      id: cfg.id,
      label: cfg.label,
      dot: cfg.dot,
      available: st.available,
      note: st.available ? "" : st.note || "not answering",
      models: ids.map((id) => ({ id, name: id, available: st.available })),
    });
  }
  // Default pick for the picker + rooms with nothing chosen: first answering
  // provider (megahai wins), preferring its configured default model, then
  // an "auto" router, then the first ranked model.
  let def = "";
  const ready = providers.find((p) => p.available && p.models.length > 0);
  if (ready) {
    const saved = defaults.get(ready.id);
    const pick =
      (saved && ready.models.some((m) => m.id === saved) ? saved : "") ||
      ready.models.find((m) => /^auto$/i.test(m.id))?.id ||
      ready.models[0].id;
    def = `${ready.id}:${pick}`;
  }
  return { providers, default: def };
}

export type ResolvedScoutModel =
  | { ok: true; cfg: Cfg; modelId: string }
  | { ok: false; reason: string };

/**
 * Which provider/model a room turn runs on. A picked "<provider>:<model>"
 * wins; with nothing picked (or a provider that is no longer configured) the
 * first configured provider's default model answers, so rooms always run on AI.
 */
export async function resolveScoutModel(
  userId: string | null,
  modelString: string | null | undefined
): Promise<ResolvedScoutModel> {
  const raw = String(modelString ?? "").trim();
  if (raw && raw !== "local") {
    const idx = raw.indexOf(":");
    if (idx > 0) {
      const which = raw.slice(0, idx) as ScoutProviderId;
      const modelId = raw.slice(idx + 1).trim();
      if (which === "megahai" || which === "openai") {
        const { cfg } = await cfgFor(userId, which);
        if (cfg) return { ok: true, cfg, modelId: modelId || cfg.defaultModel };
      }
    }
  }
  let reason = "No AI model is configured. Add a key in Settings → MegahAI API Key.";
  for (const which of ["megahai", "openai"] as ScoutProviderId[]) {
    const { cfg, note } = await cfgFor(userId, which);
    if (cfg) return { ok: true, cfg, modelId: cfg.defaultModel };
    if (note) reason = note;
  }
  return { ok: false, reason };
}

/** Async generator: yields text chunks from the provider's SSE stream. Throws on refusal. */
export async function* streamProviderChat(
  cfg: Cfg,
  modelId: string,
  messages: Array<{ role: "system" | "user" | "assistant"; content: string }>,
  opts: { temperature?: number; maxTokens?: number } = {}
): AsyncGenerator<string> {
  const { temperature = 0.4, maxTokens = 900 } = opts;
  const res = await fetch(`${cfg.baseUrl}/chat/completions`, {
    method: "POST",
    headers: providerHeaders(cfg.baseUrl, cfg.key),
    body: JSON.stringify({ model: modelId, messages, stream: true, temperature, max_tokens: maxTokens }),
    signal: AbortSignal.timeout(120000),
  });
  if (!res.ok) {
    const txt = (await res.text()).replace(/\s+/g, " ").slice(0, 160);
    throw new Error(`${cfg.label} HTTP ${res.status}${txt ? ` — ${txt}` : ""}`);
  }
  const ct = res.headers.get("content-type") || "";
  if (!ct.includes("text/event-stream")) {
    const j = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
    const text = j?.choices?.[0]?.message?.content || "";
    if (text) yield text;
    return;
  }
  const reader = res.body?.getReader();
  if (!reader) return;
  const dec = new TextDecoder();
  let buf = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let idx: number;
    while ((idx = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, idx).trim();
      buf = buf.slice(idx + 1);
      if (!line.startsWith("data:")) continue;
      const data = line.slice(5).trim();
      if (data === "[DONE]") return;
      try {
        const j = JSON.parse(data) as { choices?: Array<{ delta?: { content?: string }; text?: string }> };
        const delta = j?.choices?.[0]?.delta?.content ?? j?.choices?.[0]?.text ?? "";
        if (delta) yield delta;
      } catch {
        /* ignore keep-alive noise */
      }
    }
  }
}
