/**
 * Pure retry/fallback policy for AI calls.
 *
 * Kept free of runtime imports (and `@/` aliases) so the regression tests can
 * import this file directly in plain node. `src/lib/ai.ts` wraps these with
 * the provider config.
 */

export type AiProviderKind = "megahai" | "openai";

/**
 * Whether a failed AI call is worth the user pressing Retry.
 *
 * Transient failures (timeouts, empty/truncated replies, 429, 5xx, network)
 * usually succeed on a second attempt. A rejected key (401/403), a missing or
 * retired model (404/410), a bad request (400) or missing config will fail
 * exactly the same way until Settings are fixed — those are not retryable.
 */
export function isRetryableAiError(err: unknown): boolean {
  const name = err && typeof err === "object" ? (err as { name?: string }).name : "";
  if (name === "AIConfigError") return false;
  const msg = err instanceof Error ? err.message : String(err ?? "");
  if (/is not set|Shared AI key is|API key is missing|not usable/i.test(msg)) return false;
  const status = msg.match(/API error (\d{3})/i)?.[1];
  if (status) {
    const code = Number(status);
    return code === 408 || code === 425 || code === 429 || code >= 500;
  }
  // Timeouts, aborted fetches, empty/truncated replies and network errors.
  return true;
}

export type FallbackPick = { provider: AiProviderKind; model: string } | null;

/**
 * Which target a failed call should retry on (one hop only):
 *  - MegahAI pinned to a specific model → the auto-routing model ("auto"), so
 *    one dead/slow pinned model can't fail the call.
 *  - A workspace or personal OpenAI-compatible endpoint → the workspace's
 *    shared MegahAI key with auto routing, but only while Shared AI key is ON
 *    (a shared key is never used while shared mode is OFF).
 *  - Anything else → null (no distinct fallback; the caller's error stands).
 */
export function pickFallbackTarget(input: {
  provider: AiProviderKind;
  model: string;
  sharedKeyOn: boolean;
  hasSharedKey: boolean;
}): FallbackPick {
  const model = (input.model || "").trim().toLowerCase();
  if (input.provider === "megahai") {
    if (!model || model === "auto") return null;
    return { provider: "megahai", model: "auto" };
  }
  if (input.sharedKeyOn && input.hasSharedKey) return { provider: "megahai", model: "auto" };
  return null;
}
