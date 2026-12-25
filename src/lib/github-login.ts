/**
 * GitHub login account resolution (Task 1):
 *  - GitHub id is the stable identity.
 *  - If no row has that githubId, a matching lowercased GitHub email links the
 *    existing email/password row (same user id → all projects kept).
 *  - Otherwise create a new user with an unusable random password hash and
 *    the GitHub email (or a deterministic GitHub noreply address).
 * Never touches existing projects/ids; never stores or logs a token here.
 */

import { randomBytes } from "crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { hashPassword } from "@/lib/auth";
import { isOwnerIdentity } from "@/lib/owner-identity";
import type { GitHubProfile } from "@/lib/github";

export type GitHubAccountUser = {
  id: string;
  email: string;
  name: string | null;
  isAdmin: boolean;
};

export class GitHubAccountLinkError extends Error {
  readonly code = "github_link_conflict";
  constructor(message: string) {
    super(message);
  }
}

function cleanLogin(login: string): string {
  const t = String(login ?? "")
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, "");
  return t || "github-user";
}

/** Deterministic noreply email when GitHub exposes no email. */
export function githubFallbackEmail(profile: { id: string; login: string }): string {
  return `github-${String(profile.id).replace(/[^0-9A-Za-z_-]/g, "")}-${cleanLogin(profile.login).toLowerCase()}@users.noreply.github.com`;
}

function cleanEmail(raw: string | null | undefined): string | null {
  const t = String(raw ?? "").trim().toLowerCase();
  if (!t || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(t)) return null;
  return t;
}

/**
 * Find-or-create the user for a GitHub login callback. Existing email/password
 * users are linked by email (githubId set on the same row) — never duplicated.
 */
export async function findOrCreateGitHubUser(
  profile: GitHubProfile
): Promise<{ user: GitHubAccountUser; linkedExisting: boolean; created: boolean }> {
  const githubId = String(profile.id ?? "").trim();
  if (!githubId) throw new Error("GitHub profile is missing its id.");
  const githubLogin = cleanLogin(profile.login);
  const avatarUrl = profile.avatarUrl ?? null;

  const byGithub = await prisma.user.findUnique({
    where: { githubId },
    select: { id: true, email: true, name: true, isAdmin: true },
  });
  if (byGithub) {
    // Owner guard: GitHub login never demotes an admin, and promotes the
    // configured owner email/GitHub login if its DB flag was false.
    const shouldBeAdmin =
      byGithub.isAdmin ||
      isOwnerIdentity({ email: byGithub.email, githubLogin });
    const updated = await prisma.user.update({
      where: { id: byGithub.id },
      data: {
        githubLogin,
        avatarUrl,
        ...(byGithub.name ? {} : { name: githubLogin }),
        ...(shouldBeAdmin && !byGithub.isAdmin ? { isAdmin: true } : {}),
      },
      select: { id: true, email: true, name: true, isAdmin: true },
    });
    return { user: updated, linkedExisting: false, created: false };
  }

  const email = cleanEmail(profile.email);
  if (email) {
    const byEmail = await prisma.user.findUnique({
      where: { email },
      select: {
        id: true,
        email: true,
        name: true,
        isAdmin: true,
        githubId: true,
        emailVerifiedAt: true,
      },
    });
    if (byEmail) {
      if (byEmail.githubId && byEmail.githubId !== githubId) {
        throw new GitHubAccountLinkError(
          "This email is already linked to a different GitHub account. Sign in with that GitHub account or contact the owner."
        );
      }
      const shouldBeAdmin =
        byEmail.isAdmin ||
        isOwnerIdentity({ email: byEmail.email, githubLogin });
      const updated = await prisma.user.update({
        where: { id: byEmail.id },
        data: {
          githubId,
          githubLogin,
          avatarUrl,
          ...(byEmail.name ? {} : { name: githubLogin }),
          ...(byEmail.emailVerifiedAt ? {} : { emailVerifiedAt: new Date() }),
          ...(shouldBeAdmin && !byEmail.isAdmin ? { isAdmin: true } : {}),
        },
        select: { id: true, email: true, name: true, isAdmin: true },
      });
      return { user: updated, linkedExisting: true, created: false };
    }
  }

  const finalEmail = email ?? githubFallbackEmail({ id: githubId, login: githubLogin });
  // Hash a random secret: the account can only sign in through GitHub; the
  // password route stays enabled server-side for existing/admin accounts.
  const passwordHash = await hashPassword(randomBytes(32).toString("hex"));
  try {
    const created = await prisma.user.create({
      data: {
        email: finalEmail,
        passwordHash,
        name: githubLogin,
        githubId,
        githubLogin,
        avatarUrl,
        // Owner guard: first GitHub login for an owner identity keeps admin.
        isAdmin: isOwnerIdentity({ email: finalEmail, githubLogin }),
        // GitHub OAuth proves control of the account; no separate email link.
        emailVerifiedAt: new Date(),
      },
      select: { id: true, email: true, name: true, isAdmin: true },
    });
    return { user: created, linkedExisting: false, created: true };
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
      const raced =
        (await prisma.user.findUnique({
          where: { githubId },
          select: { id: true, email: true, name: true, isAdmin: true },
        })) ??
        (await prisma.user.findUnique({
          where: { email: finalEmail },
          select: { id: true, email: true, name: true, isAdmin: true, githubId: true },
        }));
      if (raced) {
        if ("githubId" in raced && raced.githubId && raced.githubId !== githubId) {
          throw new GitHubAccountLinkError(
            "That GitHub account or email is already linked to another account."
          );
        }
        const racedShouldBeAdmin =
          raced.isAdmin ||
          isOwnerIdentity({ email: raced.email, githubLogin });
        await prisma.user.update({
          where: { id: raced.id },
          data: {
            githubId,
            githubLogin,
            avatarUrl,
            ...(racedShouldBeAdmin && !raced.isAdmin ? { isAdmin: true } : {}),
          },
        });
        return {
          user: {
            id: raced.id,
            email: raced.email,
            name: raced.name,
            isAdmin: racedShouldBeAdmin,
          },
          linkedExisting: true,
          created: false,
        };
      }
    }
    throw err;
  }
}

/**
 * Link GitHub identity fields to an already signed-in account (Connect flow).
 * Never changes which user owns the projects.
 */
export async function linkGitHubProfileToUser(
  userId: string,
  profile: GitHubProfile
): Promise<GitHubAccountUser> {
  const githubId = String(profile.id ?? "").trim();
  const githubLogin = cleanLogin(profile.login);
  const avatarUrl = profile.avatarUrl ?? null;
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { id: true, email: true, name: true, isAdmin: true, githubId: true },
  });
  if (!user) throw new Error("User not found.");
  if (user.githubId && user.githubId !== githubId) {
    throw new GitHubAccountLinkError(
      "This account is already linked to a different GitHub account. Disconnect GitHub in Settings first."
    );
  }
  const owner = await prisma.user.findUnique({
    where: { githubId },
    select: { id: true, email: true },
  });
  if (owner && owner.id !== userId) {
    throw new GitHubAccountLinkError(
      `That GitHub account (@${githubLogin}) is already linked to another TheTool account (${owner.email}). Sign out and continue with GitHub instead.`
    );
  }
  const shouldBeAdmin =
    user.isAdmin || isOwnerIdentity({ email: user.email, githubLogin });
  return prisma.user.update({
    where: { id: userId },
    data: {
      githubId,
      githubLogin,
      avatarUrl,
      ...(user.name ? {} : { name: githubLogin }),
      ...(shouldBeAdmin && !user.isAdmin ? { isAdmin: true } : {}),
    },
    select: { id: true, email: true, name: true, isAdmin: true },
  });
}