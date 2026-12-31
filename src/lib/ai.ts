/**
 * AI adapter — OpenAI-compatible chat completions. Default provider is
 * MegahAI (https://api.megahent.cv/v1, unified app-wide key in Settings;
 * model defaults to "auto" and can be set to e.g. "auto:code"); a signed-in
 * user with their own OpenAI-compatible config (Settings AI page) uses their own
 * endpoint/key/model instead. Resolution is per call via opts.userId.
 */

import type { WorkspaceCompatConfig } from "@/lib/user-ai";
import { isRetryableAiError, pickFallbackTarget } from "@/lib/ai-retry";

const MEGAHAI_BASE_URL =
  process.env.MEGAHAI_BASE_URL || "https://api.megahent.cv/v1";
const DEFAULT_MEGAHAI_MODEL = "auto";

/**
 * Workspace OpenAI-compatible endpoint (Settings → System vault), when one is
 * configured. A malformed base URL becomes an actionable AIConfigError rather
 * than a raw crash.
 */
async function workspaceCompat(): Promise<WorkspaceCompatConfig | null> {
  const { getWorkspaceCompatConfig } = await import("@/lib/user-ai");
  try {
    return await getWorkspaceCompatConfig();
  } catch (err) {
    throw new AIConfigError(
      `OpenAI-compatible endpoint settings are not usable: ${
        err instanceof Error ? err.message : "invalid base URL"
      }. Fix them in Settings → System vault.`
    );
  }
}

export type ResolvedAi = {
  provider: "megahai" | "openai";
  baseUrl: string;
  apiKey: string;
  model: string;
  byok: boolean;
};

/** Resolve which provider/key/model a call should use for this user. */
export async function resolveAi(userId?: string | null): Promise<ResolvedAi> {
  const { getSetting, getSharedKeyMode } = await import("@/lib/settings");

  // Workspace master switch (Settings → System vault → Shared AI key mode):
  //  - ON  → every AI call uses the workspace provider for every account;
  //          personal keys are paused while it is on. The workspace provider
  //          is the OpenAI-compatible endpoint from System vault when one is
  //          configured (OPENAI_COMPAT_*), otherwise the shared MegahAI key.
  //  - OFF → the shared key is never used; each user runs on their own key.
  if ((await getSharedKeyMode()) === "on") {
    const compat = await workspaceCompat();
    if (compat) {
      return {
        provider: "openai",
        baseUrl: compat.baseUrl,
        apiKey: compat.apiKey,
        model: compat.model,
        byok: false,
      };
    }
    const sharedKey = await getSetting("MEGAHAI_API_KEY");
    if (!sharedKey) {
      throw new AIConfigError(
        "Shared AI key is ON, but no shared key is saved. Add it in Settings → System vault → MegahAI API Key, or add an OpenAI-compatible endpoint (base URL + key) there, or turn Shared AI key off."
      );
    }
    return {
      provider: "megahai",
      baseUrl: MEGAHAI_BASE_URL,
      apiKey: sharedKey,
      model: (await getSetting("MEGAHAI_MODEL")) || DEFAULT_MEGAHAI_MODEL,
      byok: false,
    };
  }

  if (userId) {
    const { getStoredAiConfig, normalizeBaseUrl, decryptStoredKey, DEFAULT_OPENAI_MODEL } =
      await import("@/lib/user-ai");
    const stored = await getStoredAiConfig(userId);
    if (stored?.provider === "openai") {
      const key = stored.apiKeyEnc ? await decryptStoredKey(stored.apiKeyEnc) : null;
      if (!key) {
        throw new AIConfigError(
          "Your OpenAI-compatible API key is missing. Add it in Settings -> AI."
        );
      }
      return {
        provider: "openai",
        baseUrl: normalizeBaseUrl(stored.baseUrl),
        apiKey: key,
        model: stored.model?.trim() || DEFAULT_OPENAI_MODEL,
        byok: true,
      };
    }
  }

  throw new AIConfigError(
    "Shared AI key is OFF and no personal key is saved. Add your own key in Settings → AI, or turn Shared AI key on in Settings → System vault."
  );
}

/** Model a call will use (BYOK model for BYOK users, else MegahAI setting). */
export async function getModel(userId?: string | null): Promise<string> {
  const { getSetting, getSharedKeyMode } = await import("@/lib/settings");
  if ((await getSharedKeyMode()) === "on") {
    try {
      const compat = await workspaceCompat();
      if (compat) return compat.model;
    } catch {
      /* invalid compat settings — resolveAi reports them when the call runs */
    }
    return (await getSetting("MEGAHAI_MODEL")) || DEFAULT_MEGAHAI_MODEL;
  }
  if (userId) {
    const { getStoredAiConfig, DEFAULT_OPENAI_MODEL } = await import("@/lib/user-ai");
    const stored = await getStoredAiConfig(userId);
    if (stored?.provider === "openai") {
      return stored.model?.trim() || DEFAULT_OPENAI_MODEL;
    }
  }
  return (await getSetting("MEGAHAI_MODEL")) || DEFAULT_MEGAHAI_MODEL;
}

/**
 * Vision model for the upload front door (plan §4): the VISION_MODEL
 * override when set, otherwise the same model the analysis already uses
 * (the user's BYOK model, or MegahAI's model).
 */
export async function getVisionModel(userId?: string | null): Promise<string> {
  const { getSetting } = await import("@/lib/settings");
  return (await getSetting("VISION_MODEL")) || (await getModel(userId));
}

/** Provider/model labels for stored analysis records. */
export async function getAiProviderInfo(
  userId?: string | null
): Promise<{ provider: "megahai" | "openai"; model: string }> {
  const resolved = await resolveAi(userId);
  return { provider: resolved.provider, model: resolved.model };
}

/**
 * Session id for OpenAI-compatible gateways that require one on chat calls.
 * opencode.ai's inference gateway answers 400 MissingSessionID unless the
 * request carries `x-opencode-session`; one stable id per server process
 * keeps its routing/caching happy. Sent only to that host.
 */
const OPENCODE_SESSION_ID = crypto.randomUUID();

/** Headers for an OpenAI-compatible chat call (auth + gateway extras). */
export function providerHeaders(baseUrl: string, apiKey: string): Record<string, string> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Authorization: `Bearer ${apiKey}`,
  };
  try {
    if (/(^|\.)opencode\.ai$/i.test(new URL(baseUrl).hostname)) {
      headers["x-opencode-session"] = OPENCODE_SESSION_ID;
    }
  } catch {
    /* unparsable base URL — caller reports it */
  }
  return headers;
}

export type ChatContentPart =
  | { type: "text"; text: string }
  | { type: "image_url"; image_url: { url: string } };

export type ChatMessage = {
  role: "system" | "user" | "assistant";
  // String for text-only calls (existing behaviour); parts for vision
  // calls, where image parts carry data-URL frames.
  content: string | ChatContentPart[];
};

export class AIConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AIConfigError";
  }
}

/**
 * Resolved provider target for one retry — skips resolveAi() so a fallback
 * call can go to a different provider/model than the first attempt.
 */
export type AiTarget = {
  provider: ResolvedAi["provider"];
  baseUrl: string;
  apiKey: string;
  model: string;
};

/**
 * Where a failed call should retry (one hop): the pinned MegahAI model falls
 * back to auto routing, and a failing OpenAI-compatible endpoint falls back to
 * the shared MegahAI key while Shared AI key is ON. Returns null when there is
 * no distinct fallback — the original error then stands.
 */
export async function fallbackTarget(userId?: string | null): Promise<AiTarget | null> {
  let current: ResolvedAi;
  try {
    current = await resolveAi(userId);
  } catch {
    return null;
  }
  let sharedKeyOn = false;
  let sharedKey: string | null = null;
  if (current.provider === "openai") {
    try {
      const { getSetting, getSharedKeyMode } = await import("@/lib/settings");
      sharedKeyOn = (await getSharedKeyMode()) === "on";
      if (sharedKeyOn) sharedKey = await getSetting("MEGAHAI_API_KEY");
    } catch {
      /* settings unreadable → no fallback */
    }
  }
  const pick = pickFallbackTarget({
    provider: current.provider,
    model: current.model,
    sharedKeyOn,
    hasSharedKey: !!sharedKey,
  });
  if (!pick) return null;
  const apiKey = current.provider === "megahai" ? current.apiKey : (sharedKey ?? "");
  if (!apiKey) return null;
  return { provider: pick.provider, baseUrl: MEGAHAI_BASE_URL, apiKey, model: pick.model };
}

/**
 * Turn a chat() failure into a short, user-facing diagnosis. The MegahAI
 * error carries its HTTP status ("megahai API error 401: ..."), which is
 * the difference between a rejected key and a dead model — the two things
 * the user can actually fix in Settings. Returns a plain message, never
 * the raw upstream body.
 */
export function aiErrorMessage(err: unknown): string {
  const msg = err instanceof Error ? err.message : "";
  // Shared-key mode messages are already plain, actionable sentences.
  if (msg.startsWith("Shared AI key is")) return msg;
  if (msg.includes("Your OpenAI-compatible API key is missing")) {
    return "Your OpenAI-compatible API key is missing. Add it in Settings.";
  }
  // Other config errors are already plain, actionable sentences.
  if (err instanceof AIConfigError) return msg;
  // Network-level failure (provider unreachable, connection dropped): the
  // raw "fetch failed" / ECONNREFUSED text means nothing to the user.
  if (
    /fetch failed|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|UND_ERR_CONNECT_TIMEOUT|connect timeout|socket hang up/i.test(
      msg
    )
  ) {
    return "The AI service could not be reached (network error). Wait a moment and try again.";
  }
  if (/\b(timeout|timed out|aborted due to timeout)\b/i.test(msg) && !/API error/i.test(msg)) {
    return "The AI took too long to answer (request timed out). Try again — slow models often succeed on a second attempt.";
  }
  if (/returned an empty response/i.test(msg)) {
    return "The AI model returned no text — a reasoning model can spend the whole reply budget on hidden thinking. Retry, or pick a different model in Settings.";
  }
  if (/returned a truncated document/i.test(msg)) {
    return "The AI stopped before finishing the document. Retry, or pick a different model in Settings.";
  }
  if (/returned no usable text/i.test(msg)) {
    return "The AI model returned no usable document after several attempts. Retry, or pick a different model in Settings.";
  }
  if (msg.includes("MEGAHAI_API_KEY is not set")) {
    return "No MegahAI API key is set. Add one in Settings → MegahAI API Key.";
  }
  const oa = msg.match(/openai API error (\d+)/);
  if (oa) {
    const status = oa[1];
    const tried = msg.match(/\(model ([^)]+)\)/)?.[1];
    if (status === "401")
      return "Your AI provider rejected the API key (401). Check the key in Settings.";
    if (status === "404")
      return `Your AI provider doesn't offer that model (404${tried ? ` — tried '${tried}'` : ""}). Check the model name in Settings.`;
    if (status === "429")
      return "Your AI provider rate limit (429). Wait a minute and try again.";
    return `Your AI provider returned an error (${status}${tried ? ` — tried '${tried}'` : ""}). Check the base URL, key and model in Settings.`;
  }
  const m = msg.match(/megahai API error (\d+)/i);
  // The model the server actually tried — naming it is the difference
  // between "the save is ignored" and "that model is dead on this key".
  const tried = msg.match(/\(model ([^)]+)\)/)?.[1];
  if (m) {
    const status = m[1];
    if (status === "401")
      return "MegahAI rejected the API key (401). The key in Settings is wrong — copy a fresh unified key from the MegahAI dashboard → Keys page.";
    if (status === "404")
      return `MegahAI doesn't offer that model (404 — tried '${tried ?? "unknown"}'). Try 'auto' or another model in Settings — check the MegahAI dashboard → Models for the current list.`;
    if (status === "410")
      return `MegahAI retired that model (410 — tried '${tried ?? "unknown"}'). Pick a current model in Settings — check the MegahAI dashboard → Models for the current list.`;
    if (status === "429")
      return "MegahAI rate limit (429). Wait a minute and try again.";
    return `MegahAI returned an error (${status}${tried ? ` — tried '${tried}'` : ""}). Try again, and check the key and model in Settings if it keeps failing.`;
  }
  return "The AI is unavailable right now — the AI service is down. Check the MegahAI API key in Settings.";
}

export type ChatResult = {
  /** Final answer text (may be empty for reasoning models that spent the budget thinking). */
  content: string;
  /** Hidden reasoning text when the provider sends it (reasoning_content / reasoning). */
  reasoning: string | null;
  finishReason: string | null;
  promptTokens: number | null;
  completionTokens: number | null;
  model: string;
  provider: ResolvedAi["provider"];
};

export type ChatCallOpts = {
  temperature?: number;
  maxTokens?: number;
  /** Override the model for this call (vision calls use getVisionModel). */
  model?: string;
  /** Abort timeout in ms (vision calls use a 20s cap per plan §4). */
  timeoutMs?: number;
  /** Signed-in user whose BYOK OpenAI-compatible config should be used. */
  userId?: string | null;
  /**
   * Explicit provider target for a retry — skips resolveAi() so a fallback
   * call can go to a different provider/model than the first attempt.
   */
  target?: AiTarget;
};

/**
 * One OpenAI-compatible chat call with full diagnostics. Never retries — the
 * caller owns the recovery ladder. Logs one structured line per call (no
 * secrets, no prompt text) so empty-content failures can be diagnosed from
 * server logs: model, finish_reason, usage tokens, content length, reasoning
 * length.
 */
export async function chatDetailed(
  messages: ChatMessage[],
  opts: ChatCallOpts = {}
): Promise<ChatResult> {
  const resolved = opts.target ?? (await resolveAi(opts.userId));
  const mdl = opts.model ?? resolved.model;
  const startedAt = Date.now();

  const res = await fetch(`${resolved.baseUrl}/chat/completions`, {
    method: "POST",
    headers: providerHeaders(resolved.baseUrl, resolved.apiKey),
    body: JSON.stringify({
      model: mdl,
      messages,
      temperature: opts.temperature ?? 1.0,
      max_tokens: opts.maxTokens ?? 2000,
      stream: false,
    }),
    signal: AbortSignal.timeout(opts.timeoutMs ?? 120_000),
  });

  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(
      `${resolved.provider} API error ${res.status} (model ${mdl}): ${body.slice(0, 500) || res.statusText}`
    );
  }

  const data = await res.json();
  const choice = data?.choices?.[0];
  const message = choice?.message ?? {};
  const content = typeof message.content === "string" ? message.content : "";
  const rawReasoning = message.reasoning_content ?? message.reasoning;
  const reasoning =
    typeof rawReasoning === "string" && rawReasoning.trim() ? rawReasoning : null;
  const usage = data?.usage ?? {};
  const finishReason =
    typeof choice?.finish_reason === "string" ? choice.finish_reason : null;
  const promptTokens =
    typeof usage.prompt_tokens === "number" ? usage.prompt_tokens : null;
  const completionTokens =
    typeof usage.completion_tokens === "number" ? usage.completion_tokens : null;

  console.log(
    `[ai] provider=${resolved.provider} model=${mdl} finish_reason=${
      finishReason ?? "none"
    } prompt_tokens=${promptTokens ?? "n/a"} completion_tokens=${
      completionTokens ?? "n/a"
    } content_len=${content.length} reasoning_len=${
      reasoning?.length ?? 0
    } ms=${Date.now() - startedAt}`
  );

  return {
    content,
    reasoning,
    finishReason,
    promptTokens,
    completionTokens,
    model: mdl,
    provider: resolved.provider,
  };
}

export async function chat(
  messages: ChatMessage[],
  opts: ChatCallOpts = {}
): Promise<string> {
  const baseMax = opts.maxTokens ?? 2000;

  for (let attempt = 0; attempt < 2; attempt++) {
    const maxTokens = attempt === 0 ? baseMax : Math.min(baseMax * 2, 8192);
    const r = await chatDetailed(messages, { ...opts, maxTokens });
    if (r.content.trim()) return r.content;
    // Reasoning models can spend the whole output budget on hidden reasoning
    // and return empty content — retry once with double the budget.
    if (attempt === 0) continue;
    throw new Error(`${r.provider} API returned an empty response.`);
  }
  throw new Error("openai API returned an empty response.");
}

/**
 * chat() with one fallback retry. The first call runs on the resolved
 * provider/model; if it fails (timeout, empty reply, 429/5xx) one more call
 * goes to the fallback target — auto routing when a specific MegahAI model is
 * pinned, or the shared MegahAI key for a failing OpenAI-compatible endpoint.
 * AIConfigError is never retried (a retry cannot fix a missing key/config).
 */
export async function chatWithFallback(
  messages: ChatMessage[],
  opts: ChatCallOpts = {}
): Promise<string> {
  try {
    return await chat(messages, opts);
  } catch (err) {
    if (err instanceof AIConfigError) throw err;
    const alt = await fallbackTarget(opts.userId).catch(() => null);
    if (!alt) throw err;
    console.warn(
      `[ai] first attempt failed (${err instanceof Error ? err.message.slice(0, 160) : err}) — retrying once on ${alt.provider}/${alt.model}`
    );
    return chat(messages, { ...opts, target: alt, model: alt.model });
  }
}

/** True when a failed AI call is worth a manual Retry (see ai-retry.ts). */
export function aiErrorRetryable(err: unknown): boolean {
  return isRetryableAiError(err);
}

/**
 * Streaming chat helper — yields content tokens as they arrive (SSE).
 */
export async function* chatStream(
  messages: ChatMessage[],
  opts: { temperature?: number; maxTokens?: number; userId?: string | null } = {}
): AsyncGenerator<string> {
  const resolved = await resolveAi(opts.userId);
  const mdl = resolved.model;

  const res = await fetch(`${resolved.baseUrl}/chat/completions`, {
    method: "POST",
    headers: providerHeaders(resolved.baseUrl, resolved.apiKey),
    body: JSON.stringify({
      model: mdl,
      messages,
      temperature: opts.temperature ?? 1.0,
      max_tokens: opts.maxTokens ?? 2000,
      stream: true,
    }),
    signal: AbortSignal.timeout(300_000),
  });

  if (!res.ok || !res.body) {
    const body = await res.text().catch(() => "");
    throw new Error(
      `${resolved.provider} API error ${res.status}: ${body.slice(0, 500) || res.statusText}`
    );
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    const lines = buf.split("\n");
    buf = lines.pop() ?? "";
    for (const line of lines) {
      const t = line.trim();
      if (!t.startsWith("data:")) continue;
      const payload = t.slice(5).trim();
      if (payload === "[DONE]") return;
      try {
        const json = JSON.parse(payload);
        const token = json?.choices?.[0]?.delta?.content;
        if (typeof token === "string" && token) yield token;
      } catch {
        // skip malformed SSE lines
      }
    }
  }
}

/**
 * Chat helper that expects the model to return JSON.
 * Tolerates markdown code fences and stray prose around the JSON.
 */
export async function chatJson<T>(
  messages: ChatMessage[],
  opts: {
    temperature?: number;
    maxTokens?: number;
    userId?: string | null;
    timeoutMs?: number;
    model?: string;
  } = {}
): Promise<T> {
  const raw = await chat(messages, opts);
  return parseJsonLoose<T>(raw);
}

export function parseJsonLoose<T>(raw: string): T {
  // Strip markdown code fences like ```json ... ```
  const fence = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  let text = fence ? fence[1] : raw;

  // Trim to the outermost JSON object/array if there's stray prose
  const firstObj = text.indexOf("{");
  const firstArr = text.indexOf("[");
  const start =
    firstArr !== -1 && (firstObj === -1 || firstArr < firstObj)
      ? firstArr
      : firstObj;
  if (start > 0) text = text.slice(start);
  const lastObj = text.lastIndexOf("}");
  const lastArr = text.lastIndexOf("]");
  const end = Math.max(lastObj, lastArr);
  if (end !== -1) text = text.slice(0, end + 1);

  try {
    return JSON.parse(text) as T;
  } catch {
    // Model output may be malformed (trailing commas) or truncated
    // mid-JSON (hit max_tokens). Sanitize, then repair.
    console.error(
      "[ai] JSON parse failed — raw model output:\n",
      text.slice(0, 2000)
    );
    const sanitized = text.replace(/,\s*([}\]])/g, "$1");
    const repaired = repairTruncatedJson(sanitized);
    return JSON.parse(repaired) as T;
  }
}

/**
 * Best-effort repair of JSON truncated mid-stream: tracks string state and
 * brace/bracket nesting, then closes everything in reverse order. Drops a
 * trailing incomplete value (e.g. a half-written object) first.
 */
function repairTruncatedJson(text: string): string {
  // Drop a trailing incomplete segment after the last complete top-level element
  let cut = text;
  const lastComplete = Math.max(
    cut.lastIndexOf("},"),
    cut.lastIndexOf("}, ") > -1 ? cut.lastIndexOf("}, ") : -1,
    cut.lastIndexOf("}\n"),
    cut.lastIndexOf("}")
  );
  if (cut.trimEnd().endsWith(",")) {
    cut = cut.trimEnd().slice(0, -1);
  } else if (lastComplete > -1 && !cut.slice(0, lastComplete + 1).includes("]")) {
    // keep as-is; the closing logic below handles the rest
  }

  const stack: string[] = [];
  let inString = false;
  let escaped = false;
  for (const ch of cut) {
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === "\\") {
      if (inString) escaped = true;
      continue;
    }
    if (ch === '"') {
      inString = !inString;
      continue;
    }
    if (inString) continue;
    if (ch === "{" || ch === "[") stack.push(ch);
    else if (ch === "}" || ch === "]") stack.pop();
  }

  let repaired = cut.trimEnd();
  if (repaired.endsWith(",")) repaired = repaired.slice(0, -1);
  if (inString) repaired += '"';
  while (stack.length > 0) {
    repaired += stack.pop() === "{" ? "}" : "]";
  }
  return repaired;
}
