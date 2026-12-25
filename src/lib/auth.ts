import { NextResponse } from "next/server";
import bcrypt from "bcryptjs";
import { SignJWT, jwtVerify } from "jose";
import { prisma } from "./db";

const COOKIE_NAME = "tt_session";

async function getSecret(): Promise<Uint8Array> {
  const { getAppSecret } = await import("./settings");
  return new TextEncoder().encode(await getAppSecret());
}

export interface SessionUser {
  id: string;
  email: string;
  name?: string | null;
  emailVerified?: boolean;
}

export async function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, 12);
}

// Shared password policy lives in password-policy.ts (client-safe); keep
// re-exporting here so existing server imports keep working.
export { MIN_PASSWORD_LENGTH, validatePassword } from "./password-policy";

export async function verifyPassword(
  password: string,
  hash: string
): Promise<boolean> {
  return bcrypt.compare(password, hash);
}

/**
 * Email verification token: short-lived signed JWT carrying the user id and
 * email with a dedicated purpose claim, so it can't be used as a session.
 */
export async function createEmailVerificationToken(user: {
  id: string;
  email: string;
}): Promise<string> {
  return new SignJWT({ id: user.id, email: user.email, purpose: "verify-email" })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime("24h")
    .sign(await getSecret());
}

export async function verifyEmailVerificationToken(
  token: string
): Promise<{ userId: string; email: string } | null> {
  try {
    const { payload } = await jwtVerify(token, await getSecret());
    if (
      payload.purpose !== "verify-email" ||
      typeof payload.id !== "string" ||
      typeof payload.email !== "string"
    ) {
      return null;
    }
    return { userId: payload.id, email: payload.email };
  } catch {
    return null;
  }
}

/** Session lifetime: admins get 24 h, everyone else 7 days. */
export function sessionMaxAgeSeconds(isAdmin = false): number {
  return isAdmin ? 24 * 3600 : 7 * 24 * 3600;
}

export async function createSessionToken(user: SessionUser): Promise<string> {
  // `sv` is the user's sessionVersion at issue time. Bumping the column
  // (password change / reset) invalidates every token issued before it.
  const row = await prisma.user
    .findUnique({ where: { id: user.id }, select: { sessionVersion: true, isAdmin: true } })
    .catch(() => null);
  const sv = row?.sessionVersion ?? 0;
  const ttl = row?.isAdmin ? "24h" : "7d";
  return new SignJWT({ id: user.id, email: user.email, sv })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime(ttl)
    .sign(await getSecret());
}

export async function getSessionUser(req: Request): Promise<SessionUser | null> {
  const cookie = req.headers
    .get("cookie")
    ?.split(";")
    .map((c) => c.trim())
    .find((c) => c.startsWith(COOKIE_NAME + "="));
  if (!cookie) return null;
  const token = decodeURIComponent(cookie.slice(COOKIE_NAME.length + 1));
  try {
    const { payload } = await jwtVerify(token, await getSecret());
    if (typeof payload.id !== "string" || typeof payload.email !== "string") {
      return null;
    }
    // Confirm the user still exists and the session has not been revoked
    // (password change / reset bumps sessionVersion).
    const user = await prisma.user.findUnique({
      where: { id: payload.id },
      select: { id: true, email: true, name: true, sessionVersion: true, emailVerifiedAt: true },
    });
    if (!user) return null;
    const tokenSv = typeof payload.sv === "number" ? payload.sv : 0;
    if (tokenSv !== user.sessionVersion) return null;
    return {
      id: user.id,
      email: user.email,
      name: user.name,
      emailVerified: !!user.emailVerifiedAt,
    };
  } catch (err) {
    // A misconfigured AUTH_SECRET is a deployment problem, not a bad token:
    // let it surface instead of silently treating everyone as signed out.
    if (err instanceof Error && err.message.startsWith("AUTH_SECRET")) throw err;
    return null;
  }
}

export function sessionCookie(token: string, maxAgeSeconds = sessionMaxAgeSeconds(false)): string {
  return `${COOKIE_NAME}=${encodeURIComponent(
    token
  )}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSeconds}; Secure`;
}

export function clearSessionCookie(): string {
  return `${COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0; Secure`;
}

/**
 * Dev bypass (login off for a while): while the DEV_NO_AUTH_UNTIL value
 * (env var, or the same-named Settings entry) names a future time,
 * signed-out requests are treated as the owner; then login comes back on
 * its own. The Settings entry lets the bypass be switched on from the
 * Settings page with no dashboard. Value is an ISO date or epoch ms.
 */
function parseUntil(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  const ms = /^\d+$/.test(trimmed) ? Number(trimmed) : Date.parse(trimmed);
  return Number.isFinite(ms) ? ms : null;
}

// DB value cached 60s so every API call doesn't add a settings read.
let cachedDbUntil: { value: number | null; at: number } | null = null;

export async function devNoAuthUntil(): Promise<number | null> {
  const fromEnv = parseUntil(process.env.DEV_NO_AUTH_UNTIL);
  if (fromEnv !== null) return fromEnv;
  const now = Date.now();
  if (cachedDbUntil && now - cachedDbUntil.at < 60_000) return cachedDbUntil.value;
  let value: number | null = null;
  try {
    const { getSetting } = await import("./settings");
    value = parseUntil(await getSetting("DEV_NO_AUTH_UNTIL"));
  } catch {
    value = null;
  }
  cachedDbUntil = { value, at: now };
  return value;
}

/**
 * True while the dev login bypass is active.
 *
 * Local development only. In production this is always false, whatever
 * DEV_NO_AUTH_UNTIL says — a forgotten window would let anyone on the
 * internet act as the owner.
 */
export async function isDevNoAuthActive(): Promise<boolean> {
  if (process.env.NODE_ENV === "production") return false;
  const until = await devNoAuthUntil();
  return until !== null && Date.now() < until;
}

/** The owner user row, or null. Used only by the dev bypass. */
async function getOwnerUser(): Promise<SessionUser | null> {
  const owner = getOwnerEmail();
  if (!owner) return null;
  const user = await prisma.user.findFirst({
    where: { email: owner },
    select: { id: true, email: true, name: true, emailVerifiedAt: true },
  });
  return user
    ? { id: user.id, email: user.email, name: user.name, emailVerified: !!user.emailVerifiedAt }
    : null;
}

/** Session user, or the owner when the dev bypass is active. */
export async function getEffectiveUser(req: Request): Promise<SessionUser | null> {
  const user = await getSessionUser(req);
  if (user) return user;
  if (!await isDevNoAuthActive()) return null;
  return getOwnerUser();
}

/** Helper for protected routes: returns the user or an401 response. */
export async function requireUser(
  req: Request,
  opts?: { allowBypass?: boolean }
): Promise<
  { user: SessionUser; viaBypass?: boolean } | { response: NextResponse }
> {
  // Durable rate limiting for matched expensive/auth routes (see lib/rate-limit).
  const { enforceRateLimit } = await import("./rate-limit");
  const limited = await enforceRateLimit(req);
  if (limited) return { response: limited };

  const user = await getSessionUser(req);
  if (user) return { user };
  // Sensitive routes pass allowBypass: false — they always need a real
  // session, even while the dev bypass is on (Settings holds the keys,
  // GitHub push/disconnect use the signed-in user's own connection).
  if (opts?.allowBypass === false || !(await isDevNoAuthActive())) {
    return {
      response: NextResponse.json({ error: "Not signed in." }, { status: 401 }),
    };
  }
  const owner = await getOwnerUser();
  if (!owner) {
    return {
      response: NextResponse.json({ error: "Not signed in." }, { status: 401 }),
    };
  }
  return { user: owner, viaBypass: true };
}

/** Configured admin email from the ADMIN_EMAIL env var only — no default. */
export function getOwnerEmail(): string | null {
  const owner = (process.env.ADMIN_EMAIL ?? "").trim().toLowerCase();
  return owner || null;
}

/**
 * Owner email from ADMIN_EMAIL env only (no hardcoded personal email).
 * Admin identity otherwise comes from the DB User.isAdmin flag.
 */
export function isOwnerEmail(email: string): boolean {
  const owner = getOwnerEmail();
  if (!owner) return false;
  return email.trim().toLowerCase() === owner;
}

/** True if the user is an admin: DB flag or owner email. */
export async function isAdminUser(userId: string, email: string): Promise<boolean> {
  if (isOwnerEmail(email)) return true;
  const admin = await prisma.user.findUnique({
    where: { id: userId },
    select: { isAdmin: true },
  });
  return !!admin?.isAdmin;
}
