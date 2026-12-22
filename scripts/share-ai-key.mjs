#!/usr/bin/env node
/**
 * scripts/share-ai-key.mjs
 *
 * Make one saved BYOK key serve EVERY account as the app-wide shared key.
 *
 * resolveAi(userId) in src/lib/ai.ts only falls back to the shared key when
 * the master switch is ON, so this writes both rows into AppSetting:
 *
 *   MEGAHAI_API_KEY    = the BYOK key picked in --from (AES-256-GCM, the exact
 *                        scheme lib/settings.ts uses: scrypt(AUTH_SECRET /
 *                        APP_SECRET, "the-tool-settings", 32), iv|tag|ct b64)
 *   AI_SHARED_KEY_MODE = "on"
 *
 * Result: every account (signed in or not) resolves to provider "megahai",
 * baseUrl https://api.megahent.cv/v1 (MEGAHAI_BASE_URL overrides), model
 * MEGAHAI_MODEL || "auto" — the same endpoint/model the BYOK row was using.
 * The BYOK rows are left untouched; they are just paused while the switch is
 * ON. Flip it back to "off" in Settings → System vault (or --off) to return
 * to per-user keys.
 *
 * Idempotent. The key itself is never printed — only a masked hint and length.
 *
 * Usage (from The-Tool):
 *   node --env-file=.env scripts/share-ai-key.mjs [--from user@example.com] [--dry-run]
 *   node --env-file=.env scripts/share-ai-key.mjs --off
 */
import fs from "node:fs";
import path from "node:path";
import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from "node:crypto";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP_ROOT = path.resolve(HERE, "..");
const require = createRequire(path.join(APP_ROOT, "package.json"));

function loadEnv(file) {
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t.startsWith("#")) continue;
    const eq = t.indexOf("=");
    if (eq < 1) continue;
    const key = t.slice(0, eq).trim();
    let val = t.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (process.env[key] === undefined) process.env[key] = val;
  }
}
loadEnv(path.join(APP_ROOT, ".env"));

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const opt = (name) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] && !args[i + 1].startsWith("--") ? args[i + 1] : null;
};
const DRY = flag("--dry-run");
const OFF = flag("--off");
const FROM = opt("--from");

if (!process.env.DATABASE_URL) {
  console.error("[share-ai-key] DATABASE_URL is not set (The-Tool/.env). Aborting.");
  process.exit(1);
}

const { PrismaClient } = require("@prisma/client");
const prisma = new PrismaClient();

// --- crypto: byte-for-byte the same as encryptValue/decryptValue in lib/settings.ts ---
const ALGO = "aes-256-gcm";

async function appSecret() {
  if (process.env.AUTH_SECRET) return process.env.AUTH_SECRET;
  const row = await prisma.appSetting.findUnique({ where: { key: "APP_SECRET" } });
  if (!row?.value) {
    throw new Error("No AUTH_SECRET env var and no APP_SECRET row — cannot derive the settings key.");
  }
  return row.value;
}

async function encKey() {
  return scryptSync(await appSecret(), "the-tool-settings", 32);
}

async function encryptValue(plain) {
  const iv = randomBytes(12);
  const cipher = createCipheriv(ALGO, await encKey(), iv);
  const enc = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), enc]).toString("base64");
}

async function decryptValue(stored) {
  const buf = Buffer.from(stored, "base64");
  const iv = buf.subarray(0, 12);
  const tag = buf.subarray(12, 28);
  const enc = buf.subarray(28);
  const decipher = createDecipheriv(ALGO, await encKey(), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(enc), decipher.final()]).toString("utf8");
}

async function setSetting(key, plain) {
  const value = await encryptValue(plain);
  await prisma.appSetting.upsert({
    where: { key },
    create: { key, value },
    update: { value },
  });
}

const mask = (s) => `••••${s.slice(-4)} (len ${s.length})`;

try {
  if (OFF) {
    const existing = await prisma.appSetting.findUnique({ where: { key: "AI_SHARED_KEY_MODE" } });
    if (!DRY) await setSetting("AI_SHARED_KEY_MODE", "off");
    console.log(
      `[share-ai-key] AI_SHARED_KEY_MODE: ${existing ? "row present" : "unset"} → off${DRY ? " (dry run)" : ""}. Per-user BYOK keys are active again; MEGAHAI_API_KEY left in place.`
    );
  } else {
    // 1) Pick the BYOK row to copy the key from (newest first; --from narrows by email).
    const cfgs = await prisma.userAiConfig.findMany({
      where: { provider: "openai", apiKeyEnc: { not: null } },
      orderBy: { updatedAt: "desc" },
    });
    if (!cfgs.length) {
      throw new Error('No BYOK config with a saved key found (provider "openai"). Save a key in Settings → AI first.');
    }
    let src = cfgs[0];
    if (FROM) {
      const user = await prisma.user.findFirst({ where: { email: FROM }, select: { id: true } });
      if (!user) throw new Error(`No user with email ${FROM}.`);
      src = cfgs.find((c) => c.userId === user.id);
      if (!src) throw new Error(`${FROM} has no saved BYOK key.`);
    }
    if (!src.apiKeyEnc) throw new Error("Selected BYOK row has no key.");
    const owner = await prisma.user.findUnique({ where: { id: src.userId }, select: { email: true } });

    // 2) Decrypt, then prove the same value re-encrypts/decrypts before writing.
    const key = (await decryptValue(src.apiKeyEnc)).trim();
    if (!key) throw new Error("Stored BYOK key decrypted to an empty string.");
    if ((await decryptValue(await encryptValue(key))) !== key) {
      throw new Error("Re-encryption round-trip failed — refusing to write.");
    }

    const existingRow = await prisma.appSetting.findUnique({ where: { key: "MEGAHAI_API_KEY" } });
    const existingKey = existingRow?.value ? await decryptValue(existingRow.value).catch(() => null) : null;
    const modelRow = await prisma.appSetting.findUnique({ where: { key: "MEGAHAI_MODEL" } });
    const modelLabel = modelRow?.value ? "set in Settings" : 'unset → "auto"';

    if (existingKey && existingKey !== key && !flag("--force")) {
      throw new Error("A different MEGAHAI_API_KEY is already saved. Re-run with --force to overwrite it.");
    }

    if (!DRY) {
      await setSetting("MEGAHAI_API_KEY", key);
      await setSetting("AI_SHARED_KEY_MODE", "on");
    }

    console.log(
      [
        `[share-ai-key] source BYOK: ${owner?.email ?? src.userId} → ${src.baseUrl} / model ${src.model}`,
        `[share-ai-key] MEGAHAI_API_KEY: ${existingRow ? (existingKey === key ? "unchanged" : "overwritten") : "created"} ${mask(key)}${DRY ? " (dry run)" : ""}`,
        `[share-ai-key] AI_SHARED_KEY_MODE: on${DRY ? " (dry run)" : ""}`,
        `[share-ai-key] shared endpoint: ${process.env.MEGAHAI_BASE_URL || "https://api.megahent.cv/v1"}, model: ${modelLabel}`,
        `[share-ai-key] every account now resolves to provider "megahai" (byok:false); per-user BYOK rows are paused, not deleted.`,
      ].join("\n")
    );
  }
} catch (err) {
  console.error(`[share-ai-key] ${err instanceof Error ? err.message : err}`);
  process.exitCode = 1;
} finally {
  await prisma.$disconnect();
}
