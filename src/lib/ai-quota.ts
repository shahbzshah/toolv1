import { prisma } from "@/lib/db";

/**
 * Daily per-user cap on AI-generation calls, to bound shared-provider burn.
 * Counts AiUsage rows for the user in the last 24 hours.
 */
export const AI_DAILY_QUOTA = 200;

/**
 * Global daily ceiling across all users sharing the app-level key (BYOK
 * users are excluded). Override with GLOBAL_AI_DAILY_CAP; default 2000.
 */
export const DEFAULT_GLOBAL_AI_DAILY_CAP = 2000;

export function globalAiDailyCap(): number {
  const raw = Number(process.env.GLOBAL_AI_DAILY_CAP);
  return Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : DEFAULT_GLOBAL_AI_DAILY_CAP;
}

/**
 * Returns true if the user is under their daily AI quota and the shared-key
 * global ceiling, false otherwise. BYOK users pay their own provider bill,
 * so the shared caps do not apply to them (calls are still logged).
 *
 * Fails CLOSED (returns false) if the count itself cannot be read: during a
 * Neon blip this refuses AI for minutes, which costs less than the
 * unbounded bill an open cap would let through.
 */
export async function checkAiQuota(userId: string): Promise<boolean> {
  // Shared AI key mode ON → every account runs on the shared key, so BYOK
  // accounts are NOT excused from the shared caps. When OFF, BYOK users pay
  // their own provider bill and skip the shared caps.
  let sharedOn = false;
  try {
    const { getSharedKeyMode } = await import("@/lib/settings");
    sharedOn = (await getSharedKeyMode()) === "on";
  } catch {
    /* default: shared mode off */
  }
  if (!sharedOn) {
    try {
      const { hasBYOK } = await import("@/lib/user-ai");
      if (await hasBYOK(userId)) return true;
    } catch {
      /* fall through to the cap */
    }
  }
  const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
  try {
    const count = await prisma.aiUsage.count({
      where: { userId, createdAt: { gte: since } },
    });
    if (count >= AI_DAILY_QUOTA) return false;

    // Global ceiling on the shared app key. With shared mode OFF, volume
    // from BYOK accounts is subtracted so one user's own-key usage can't
    // exhaust the shared cap; with shared mode ON everyone is on the shared
    // key, so nothing is subtracted.
    const byok = sharedOn
      ? []
      : await prisma.userAiConfig.findMany({
          where: { apiKeyEnc: { not: null } },
          select: { userId: true },
        });
    const byokIds = byok.map((b) => b.userId);
    const globalCount = await prisma.aiUsage.count({
      where: {
        createdAt: { gte: since },
        ...(byokIds.length ? { userId: { notIn: byokIds } } : {}),
      },
    });
    return globalCount < globalAiDailyCap();
  } catch (err) {
    console.error("[ai-quota] failed to check quota:", err);
    return false;
  }
}

/** True when the user has clicked the link in their verification email. */
export async function isEmailVerified(userId: string): Promise<boolean> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { emailVerifiedAt: true },
  });
  return !!user?.emailVerifiedAt;
}

export type AiAccess =
  | { ok: true }
  | { ok: false; status: 403 | 429; error: string };

/**
 * Combined gate for AI routes: verified email (403) then quota (429).
 * Use this instead of checkAiQuota so unverified accounts get an actionable
 * message rather than a misleading "quota exceeded".
 */
export async function checkAiAccess(userId: string): Promise<AiAccess> {
  let verified = false;
  try {
    verified = await isEmailVerified(userId);
  } catch (err) {
    console.error("[ai-quota] failed to check verification:", err);
    return { ok: false, status: 403, error: "Could not verify your account status. Try again shortly." };
  }
  if (!verified) {
    return {
      ok: false,
      status: 403,
      error: "Verify your email address before using AI features — check your inbox for the verification link.",
    };
  }
  if (!(await checkAiQuota(userId))) {
    return { ok: false, status: 429, error: "Daily AI quota exceeded." };
  }
  return { ok: true };
}
