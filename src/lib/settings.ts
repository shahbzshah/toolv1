import { createCipheriv, createDecipheriv, createPublicKey, randomBytes, scryptSync } from "crypto";
import { prisma } from "@/lib/db";

/**
 * Encrypted app settings (API keys & secrets) stored in the DB.
 * Values are AES-256-GCM encrypted with a key derived from AUTH_SECRET,
 * so a DB leak alone doesn't expose them. A value saved in Settings wins
 * over the matching env var; an empty field falls back to it.
 */

const ALGO = "aes-256-gcm";

/**
 * The app's root secret. Prefers the AUTH_SECRET env var; otherwise generates
 * a cryptographically random secret once and persists it (unencrypted) in the
 * DB so the app works out of the box with no dashboard setup. Cached in
 * memory to avoid a DB hit per call.
 */
let cachedAppSecret: string | null = null;

export async function getAppSecret(): Promise<string> {
  if (process.env.AUTH_SECRET) return process.env.AUTH_SECRET;

  // Production must take the root secret from the environment. The DB
  // fallback below stores the key that signs sessions and encrypts every
  // saved API key in plaintext, in the same database it protects — a single
  // leak would expose both. Local development keeps the fallback for
  // zero-config first runs.
  if (process.env.NODE_ENV === "production") {
    throw new Error(
      "AUTH_SECRET is not set. Set AUTH_SECRET in the environment (use the current APP_SECRET value so existing sessions and encrypted keys keep working, then delete the APP_SECRET row)."
    );
  }

  if (cachedAppSecret) return cachedAppSecret;
  // A DB read error must propagate, not be mistaken for "no row": generating
  // and writing a new secret here would rotate the live root secret, breaking
  // every session cookie and making all encrypted settings undecryptable. We
  // only create when no row exists and never overwrite an existing secret.
  const row = await prisma.appSetting.findUnique({ where: { key: "APP_SECRET" } });
  if (row?.value) {
    cachedAppSecret = row.value;
    return cachedAppSecret;
  }
  const fresh = randomBytes(48).toString("base64");
  try {
    await prisma.appSetting.create({
      data: { key: "APP_SECRET", value: fresh },
    });
  } catch (err) {
    if ((err as { code?: string })?.code === "P2002") {
      const existing = await prisma.appSetting.findUnique({ where: { key: "APP_SECRET" } });
      if (existing?.value) {
        cachedAppSecret = existing.value;
        return cachedAppSecret;
      }
    }
    throw err;
  }
  cachedAppSecret = fresh;
  return fresh;
}

async function encKey(): Promise<Buffer> {
  const secret = await getAppSecret();
  return scryptSync(secret, "the-tool-settings", 32);
}

export async function encryptValue(plain: string): Promise<string> {
  const iv = randomBytes(12);
  const cipher = createCipheriv(ALGO, await encKey(), iv);
  const enc = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, enc]).toString("base64");
}

export async function decryptValue(stored: string): Promise<string> {
  const buf = Buffer.from(stored, "base64");
  const iv = buf.subarray(0, 12);
  const tag = buf.subarray(12, 28);
  const enc = buf.subarray(28);
  const decipher = createDecipheriv(ALGO, await encKey(), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(enc), decipher.final()]).toString("utf8");
}

/** Setting keys the Settings page manages. */
export const SETTING_DEFS = [
  {
    key: "MEGAHAI_API_KEY",
    label: "MegahAI API Key",
    hint: "Powers all AI: analysis, Refine chat, doc generation. Copy the unified key from the MegahAI dashboard → Keys page.",
    secret: true,
    env: "MEGAHAI_API_KEY",
  },
  {
    key: "AI_SHARED_KEY_MODE",
    label: "Shared AI key mode (on | off)",
    hint: "on = every AI call uses the shared MegahAI API Key above, for every account (personal keys are ignored while it is on). off (default) = the shared key is never used; each signed-in user must save their own key in Settings → AI.",
    secret: false,
    env: "AI_SHARED_KEY_MODE",
  },
  {
    key: "MEGAHAI_MODEL",
    label: "MegahAI Model (optional)",
    hint: "Defaults to auto (MegahAI picks the best available model) when empty. Use auto:code (or another MegahAI model) to override.",
    secret: false,
    env: "MEGAHAI_MODEL",
  },
  {
    key: "OPENAI_COMPAT_BASE_URL",
    label: "OpenAI-compatible Base URL",
    hint: "Any OpenAI-compatible chat endpoint — https://api.openai.com/v1, https://openrouter.ai/api/v1, https://api.groq.com/openai/v1, etc. When its key is saved below, every Shared-AI-key call and the Home model picker use this endpoint instead of MegahAI. Empty means https://api.openai.com/v1. http://localhost works in local dev only.",
    secret: false,
    env: "OPENAI_COMPAT_BASE_URL",
  },
  {
    key: "OPENAI_COMPAT_API_KEY",
    label: "OpenAI-compatible API key",
    hint: "Key for the OpenAI-compatible endpoint above. Stored encrypted; once saved, this provider replaces MegahAI while Shared AI key mode is ON.",
    secret: true,
    env: "OPENAI_COMPAT_API_KEY",
  },
  {
    key: "OPENAI_COMPAT_MODEL",
    label: "OpenAI-compatible model",
    hint: "Default model for that endpoint — type any model id it offers (e.g. gpt-4o-mini, anthropic/claude-3.5-sonnet, llama-3.3-70b-versatile). Empty falls back to gpt-4o-mini.",
    secret: false,
    env: "OPENAI_COMPAT_MODEL",
  },
  {
    key: "OPENAI_COMPAT_MODELS",
    label: "OpenAI-compatible extra models (optional)",
    hint: "Comma-separated model ids to add to the Home model picker next to the default one — e.g. gpt-4o, gpt-4o-mini, o4-mini. They appear even when the endpoint's /models list doesn't include them.",
    secret: false,
    env: "OPENAI_COMPAT_MODELS",
  },
  {
    key: "STITCH_API_KEY",
    label: "Stitch API Key (shared default)",
    hint: "Lets the Design page auto-generate screens via Google Stitch (@google/stitch-sdk) when a user has no key of their own. Create one in Stitch Settings → API keys. Users' own keys (Settings AI page) take precedence.",
    secret: true,
    env: "STITCH_API_KEY",
  },
  {
    key: "VISION_MODEL",
    label: "Vision Model (optional)",
    hint: "Model used to read uploaded images and video frames. Empty means the MegahAI Model above (which itself defaults to auto).",
    secret: false,
    env: "VISION_MODEL",
  },
  {
    key: "CRON_PUBLIC_KEY",
    label: "Cron Public Key",
    hint: "Ed25519 public key (PEM). The daily watchlist job signs its requests with the matching private key — paste the public key here and the job authenticates without any shared secret.",
    secret: false,
    env: "CRON_PUBLIC_KEY",
    multiline: true,
  },
  {
    key: "RESEND_API_KEY",
    label: "Resend API Key",
    hint: "For password-reset and email-verification emails. Get a free key at resend.com (100 emails/day). Without this, new accounts can't verify their email and forgot-password can't send emails.",
    secret: true,
    env: "RESEND_API_KEY",
    multiline: false,
  },
  {
    key: "RESEND_FROM",
    label: "Resend From Address (optional)",
    hint: "Email address reset emails come from. Defaults to onboarding@resend.dev (only sends to your own email). Use a verified domain address to email anyone.",
    secret: true,
    env: "RESEND_FROM",
    multiline: false,
  },
  {
    key: "GITHUB_OAUTH_CLIENT_ID",
    label: "GitHub OAuth App Client ID",
    hint: "Create an OAuth App at github.com/settings/developers (Authorization callback URL: https://app-green-ten-35.vercel.app/api/github/callback) and paste its Client ID here. The app then offers one-tap GitHub connect on the Export page.",
    secret: false,
    env: "GITHUB_OAUTH_CLIENT_ID",
  },
  {
    key: "GITHUB_OAUTH_SECRET",
    label: "GitHub OAuth App Client Secret",
    hint: "From the same OAuth App. Stored encrypted; never shown again.",
    secret: true,
    env: "GITHUB_OAUTH_SECRET",
  },
  {
    key: "DESIGN_PILOT_MODE",
    label: "Stitch Design Pilot Mode (pilot | legacy)",
    hint: "Set to pilot to enable the sample-derived themes, random + AI + memory theme selection, Hallmark-style prompt guardrails, and Design Lint. Leave empty or legacy for the existing palette engine.",
    secret: false,
    env: "DESIGN_PILOT_MODE",
  },
  {
    key: "GOOGLE_TRENDS_ENABLED",
    label: "Google Trends source (on | off)",
    hint: "Kill switch for the Google Trends idea source. on (default) = daily trending searches are read from the public Trends RSS (cached 6h, auto-pauses 24h on a rate limit). off = the source is skipped and its items are hidden from the inbox.",
    secret: false,
    env: "GOOGLE_TRENDS_ENABLED",
  },
  {
    key: "GOOGLE_TRENDS_GEOS",
    label: "Google Trends geos (comma separated)",
    hint: "Two-letter country codes to fetch, e.g. KE,US — default KE,US, max 6.",
    secret: false,
    env: "GOOGLE_TRENDS_GEOS",
  },
  {
    key: "DEV_NO_AUTH_UNTIL",
    label: "Dev login bypass until (optional)",
    hint: "Local development only — ignored in production. While this names a future time (ISO date, e.g. 2026-11-28T05:00:00Z), login is off and every visitor uses the app as the owner. Settings, GitHub and share links still need a real login. Empty means normal login.",
    secret: false,
    env: "DEV_NO_AUTH_UNTIL",
  },
] as const;

export type SettingKey = (typeof SETTING_DEFS)[number]["key"];

export type SharedKeyMode = "on" | "off";

/** Normalize AI_SHARED_KEY_MODE. Anything other than "on" is "off" (safe default). */
export function parseSharedKeyMode(raw: string | null | undefined): SharedKeyMode {
  return String(raw ?? "").trim().toLowerCase() === "on" ? "on" : "off";
}

/**
 * App-wide master switch for the shared MegahAI key:
 *  - "on"  → every AI call uses the shared key (MEGAHAI_API_KEY), for every
 *            account; personal BYOK keys are paused.
 *  - "off" → the shared key is never used; each user needs their own key.
 * Default (unset) is "off".
 */
export async function getSharedKeyMode(): Promise<SharedKeyMode> {
  return parseSharedKeyMode(await getSetting("AI_SHARED_KEY_MODE"));
}

/** Read a setting: env var first, then the encrypted DB value. */
export async function getSetting(key: string): Promise<string | null> {
  // DB (Settings UI) takes precedence over env vars so the user can
  // override without touching the Vercel dashboard.
  try {
    const row = await prisma.appSetting.findUnique({ where: { key } });
    if (row?.value) {
      try {
        return await decryptValue(row.value);
      } catch (err) {
        // A stored value that can't be decrypted almost always means this
        // deployment's AUTH_SECRET differs from the one that saved it (e.g.
        // two deployments sharing one DB). Say so in the logs instead of
        // silently behaving as if nothing was ever saved.
        console.warn(
          `[settings] saved "${key}" exists in the DB but cannot be decrypted with this deployment's AUTH_SECRET — falling back to env. Align AUTH_SECRET across deployments or re-save the key in Settings.`,
          err instanceof Error ? err.message.slice(0, 120) : err
        );
      }
    }
  } catch {
    // DB unavailable — fall through to env
  }
  const def = SETTING_DEFS.find((d) => d.key === key);
  if (def?.env && process.env[def.env]) return process.env[def.env]!;
  return null;
}

/** Write an encrypted setting (empty string deletes it). */
export async function setSetting(key: string, plain: string): Promise<void> {
  if (!plain) {
    await prisma.appSetting.delete({ where: { key } }).catch(() => {});
    return;
  }
  if (key === "AI_SHARED_KEY_MODE") plain = parseSharedKeyMode(plain);
  const value = key === "CRON_PUBLIC_KEY" ? normalizePublicKeyPem(plain) : plain;
  if (key === "CRON_PUBLIC_KEY") {
    try {
      createPublicKey(value);
    } catch {
      throw new Error("Invalid public key: CRON_PUBLIC_KEY must be a valid PEM public key.");
    }
  }
  await prisma.appSetting.upsert({
    where: { key },
    create: { key, value: await encryptValue(value) },
    update: { value: await encryptValue(value) },
  });
}

/**
 * Rebuild a valid PEM block from a pasted Ed25519 public key, tolerating the
 * ways a paste can get mangled (notably: single-line <input> fields strip
 * newlines, so a 3-line PEM arrives as one long line and OpenSSL rejects it).
 * Non-PEM input is returned unchanged.
 */
export function normalizePublicKeyPem(pem: string): string {
  const m = pem.match(
    /-----BEGIN PUBLIC KEY-----\s*([A-Za-z0-9+/=\s]+?)\s*-----END PUBLIC KEY-----/
  );
  let b64: string;
  if (m) {
    b64 = m[1].replace(/\s+/g, "");
  } else {
    // Bare base64 without PEM markers (e.g. only the middle line was pasted).
    b64 = pem.replace(/\s+/g, "");
  }
  if (!/^[A-Za-z0-9+/=]+$/.test(b64) || b64.length === 0) return pem;
  const lines = b64.match(/.{1,64}/g) ?? [b64];
  return `-----BEGIN PUBLIC KEY-----\n${lines.join("\n")}\n-----END PUBLIC KEY-----\n`;
}

/** For the Settings UI: which keys are configured (never returns values). */
export async function settingsStatus(): Promise<
  { key: string; label: string; hint: string; secret: boolean; multiline: boolean; configured: boolean; fromEnv: boolean; unreadable: boolean; updatedAt: string | null; value: string | null }[]
> {
  const defs = SETTING_DEFS.filter(
    (d) => !(process.env.NODE_ENV === "production" && d.key === "DEV_NO_AUTH_UNTIL")
  );
  return Promise.all(
    defs.map(async (d) => {
      const envSet = !!process.env[d.env];
      // Always read the DB row: a saved value overrides env at runtime
      // (getSetting reads DB first), so the status must show it. Before
      // this fix, an env-backed key never read the DB and the Settings
      // page kept saying "From env" after a successful save.
      const row = await prisma.appSetting.findUnique({ where: { key: d.key } }).catch(() => null);
      const hasDb = !!row?.value;
      // A saved value that fails to decrypt means this deployment's
      // AUTH_SECRET differs from the one that wrote it — surface that in the
      // vault instead of showing a healthy "Set" badge for a dead value.
      let unreadable = false;
      if (hasDb) {
        try {
          await decryptValue(row!.value);
        } catch {
          unreadable = true;
        }
      }
      const fromEnv = envSet && !hasDb;
      const configured = fromEnv || (hasDb && !unreadable);
      const updatedAt = row?.updatedAt?.toISOString() ?? null;
      // Non-secret on/off switches expose their state ("on" | "off") so the
      // vault can render a real toggle; secrets never expose a value.
      let value: string | null = null;
      if (d.key === "AI_SHARED_KEY_MODE") {
        try {
          value = await getSharedKeyMode();
        } catch {
          value = "off";
        }
      }
      return { key: d.key, label: d.label, hint: d.hint, secret: d.secret, multiline: "multiline" in d && !!(d as { multiline?: boolean }).multiline, configured, fromEnv, unreadable, updatedAt, value };
    })
  );
}
