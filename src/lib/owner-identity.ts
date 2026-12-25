/**
 * Owner identity hints (owner admin guard).
 * DB `User.isAdmin` is the source of truth; these hints keep the owner account
 * admin through GitHub login/linking when its email/login differs from the
 * old hard-coded address. Configurable via env:
 *   ADMIN_EMAIL / ADMIN_EMAILS / OWNER_EMAILS (comma-separated)
 *   OWNER_GITHUB_LOGINS (comma-separated; shahbzshah is the repo owner)
 */

export const DEFAULT_OWNER_EMAILS = [
  "megahent8@gmail.com",
  "shahbzshah@users.noreply.github.com",
];

export const DEFAULT_OWNER_GITHUB_LOGINS = ["shahbzshah"];

function splitList(...values: Array<string | undefined | null>): string[] {
  return values
    .filter((v): v is string => typeof v === "string" && v.trim().length > 0)
    .flatMap((v) => v.split(/[\s,;]+/))
    .map((v) => v.trim().toLowerCase())
    .filter(Boolean);
}

export function getOwnerEmails(env: Record<string, string | undefined> = process.env): string[] {
  return Array.from(
    new Set([
      ...splitList(env.OWNER_EMAILS, env.ADMIN_EMAILS, env.ADMIN_EMAIL),
      ...DEFAULT_OWNER_EMAILS,
    ])
  );
}

export function getOwnerGitHubLogins(
  env: Record<string, string | undefined> = process.env
): string[] {
  return Array.from(
    new Set([
      ...splitList(env.OWNER_GITHUB_LOGINS),
      ...DEFAULT_OWNER_GITHUB_LOGINS,
    ])
  );
}

export function isOwnerEmail(
  email: string | null | undefined,
  env: Record<string, string | undefined> = process.env
): boolean {
  const normalized = String(email ?? "").trim().toLowerCase();
  if (!normalized) return false;
  return getOwnerEmails(env).includes(normalized);
}

export function isOwnerGitHubLogin(
  login: string | null | undefined,
  env: Record<string, string | undefined> = process.env
): boolean {
  const normalized = String(login ?? "").trim().toLowerCase();
  if (!normalized) return false;
  return getOwnerGitHubLogins(env).includes(normalized);
}

/** True when the identity's email OR GitHub login is a configured owner hint. */
export function isOwnerIdentity(
  identity: { email?: string | null; githubLogin?: string | null },
  env: Record<string, string | undefined> = process.env
): boolean {
  return (
    isOwnerEmail(identity.email, env) ||
    isOwnerGitHubLogin(identity.githubLogin, env)
  );
}
