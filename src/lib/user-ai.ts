import { prisma } from "@/lib/db";
import { decryptValue, encryptValue } from "@/lib/settings";
import { checkUrlShape } from "@/lib/url-safety";

/**
 * Per-user AI provider config (BYOK). A user can point the AI adapter at
 * any OpenAI-compatible endpoint with their own key; otherwise the shared
 * app-level MegahAI key (lib/settings) is used. Keys are stored encrypted
 * (AES-256-GCM via lib/settings) and never returned by any API.
 */

export type AiProvider = "megahai" | "openai";

export const DEFAULT_OPENAI_BASE_URL = "https://api.openai.com/v1";
export const DEFAULT_OPENAI_MODEL = "gpt-4o-mini";

/**
 * Normalize a user-entered base URL: trim, strip trailing slashes, and
 * validate. Throws UnsafeUrlError for non-https URLs and private/internal
 * hosts — the server fetches this URL and sends the stored key to it.
 */
export function normalizeBaseUrl(raw?: string | null): string {
  const trimmed = (raw ?? "").trim().replace(/\/+$/, "");
  if (!trimmed) return DEFAULT_OPENAI_BASE_URL;
  checkUrlShape(trimmed);
  return trimmed;
}

export async function getStoredAiConfig(userId: string) {
  return prisma.userAiConfig.findUnique({ where: { userId } }).catch(() => null);
}

export type WorkspaceCompatConfig = {
  baseUrl: string;
  apiKey: string;
  model: string;
  extraModels: string[];
};

/** Split a comma/newline separated model list ("a, b\nc") into clean ids. */
export function parseModelList(raw?: string | null): string[] {
  const seen = new Set<string>();
  for (const part of String(raw ?? "").split(/[\n,]+/)) {
    const id = part.trim();
    if (id) seen.add(id);
  }
  return [...seen];
}

/**
 * Workspace-level OpenAI-compatible endpoint (Settings → System vault):
 * OPENAI_COMPAT_BASE_URL + OPENAI_COMPAT_API_KEY (+ OPENAI_COMPAT_MODEL /
 * OPENAI_COMPAT_MODELS). When configured it replaces the MegahAI key for
 * shared-mode calls and is what the Home model picker offers. Returns null
 * when no key is saved; throws UnsafeUrlError on a disallowed base URL.
 */
export async function getWorkspaceCompatConfig(): Promise<WorkspaceCompatConfig | null> {
  const { getSetting } = await import("@/lib/settings");
  const apiKey = (await getSetting("OPENAI_COMPAT_API_KEY"))?.trim();
  if (!apiKey) return null;
  const baseUrl = normalizeBaseUrl(await getSetting("OPENAI_COMPAT_BASE_URL"));
  const model = (await getSetting("OPENAI_COMPAT_MODEL"))?.trim() || DEFAULT_OPENAI_MODEL;
  const extraModels = parseModelList(await getSetting("OPENAI_COMPAT_MODELS"));
  return { baseUrl, apiKey, model, extraModels };
}

/** True when the user has their own OpenAI-compatible key configured. */
export async function hasBYOK(userId: string): Promise<boolean> {
  const row = await getStoredAiConfig(userId);
  return row?.provider === "openai" && !!row.apiKeyEnc;
}

/** Public shape for the Settings AI page: status only, never the key itself. */
export async function publicAiConfig(userId: string) {
  const row = await getStoredAiConfig(userId);
  return {
    provider: (row?.provider === "openai" ? "openai" : "megahai") as AiProvider,
    baseUrl: row?.baseUrl ?? "",
    model: row?.model ?? "",
    hasKey: !!row?.apiKeyEnc,
    updatedAt: row?.updatedAt?.toISOString() ?? null,
  };
}

export async function saveAiConfig(
  userId: string,
  args: { provider: AiProvider; baseUrl?: string; model?: string; apiKey?: string }
): Promise<void> {
  const existing = await getStoredAiConfig(userId);
  const data: {
    provider: AiProvider;
    baseUrl: string | null;
    model: string | null;
    apiKeyEnc?: string;
  } = {
    provider: args.provider,
    baseUrl: args.provider === "openai" ? normalizeBaseUrl(args.baseUrl) : null,
    model: args.provider === "openai" ? (args.model?.trim() || DEFAULT_OPENAI_MODEL) : null,
  };
  if (args.apiKey?.trim()) {
    data.apiKeyEnc = await encryptValue(args.apiKey.trim());
  } else if (args.provider === "openai" && !existing?.apiKeyEnc) {
    throw new Error("An API key is required for an OpenAI-compatible provider.");
  }
  await prisma.userAiConfig.upsert({
    where: { userId },
    create: { userId, ...data, apiKeyEnc: data.apiKeyEnc ?? null },
    update: data,
  });
}

export async function deleteAiConfig(userId: string): Promise<void> {
  await prisma.userAiConfig.delete({ where: { userId } }).catch(() => {});
}

/** Decrypt a stored BYOK key (null when absent/undecryptable). */
export async function decryptStoredKey(apiKeyEnc: string): Promise<string | null> {
  try {
    return await decryptValue(apiKeyEnc);
  } catch {
    return null;
  }
}
