#!/usr/bin/env node
/**
 * Ensure the owner account(s) are admin in the production database.
 * Safe: updates ONLY User.isAdmin=true (no deletes/moves/project changes);
 * promotes matched owner accounts (old email + GitHub account), never demotes;
 * re-queries to verify isAdmin AND unchanged project counts; writes non-PII
 * proof to public/owner-admin-proof.json on Vercel builds.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PrismaClient } from "@prisma/client";

export const DEFAULT_OWNER_EMAILS = [
  "megahent8@gmail.com",
  "shahbzshah@users.noreply.github.com",
];
export const DEFAULT_OWNER_GITHUB_LOGINS = ["shahbzshah"];
/** Megah's logged-in account in prod (me***@gmail.com, 1 project) identified 2026-12-25. */
export const DEFAULT_OWNER_USER_ID_PREFIXES = ["cmxnuqw7"];

function splitList(...values) {
  return values
    .filter((v) => typeof v === "string" && v.trim().length > 0)
    .flatMap((v) => v.split(/[\s,;]+/))
    .map((v) => v.trim().toLowerCase())
    .filter(Boolean);
}

export function getOwnerHints(env = process.env) {
  return {
    emails: new Set([
      ...splitList(env.OWNER_EMAILS, env.ADMIN_EMAILS, env.ADMIN_EMAIL),
      ...DEFAULT_OWNER_EMAILS,
    ]),
    githubLogins: new Set([
      ...splitList(env.OWNER_GITHUB_LOGINS),
      ...DEFAULT_OWNER_GITHUB_LOGINS,
    ]),
    userIdPrefixes: [
      ...splitList(env.OWNER_USER_IDS),
      ...DEFAULT_OWNER_USER_ID_PREFIXES.map((p) => p.toLowerCase()),
    ],
  };
}

function projectCount(user) {
  return user?._count?.projects ?? user?.projectCount ?? 0;
}

function createdTime(user) {
  const t = user?.createdAt ? new Date(user.createdAt).getTime() : 0;
  return Number.isFinite(t) ? t : 0;
}

/** Every account matching owner hints; else data owner (most projects/only/oldest). */
export function chooseOwnerTargets(users, env = process.env) {
  const hints = getOwnerHints(env);
  const map = new Map();
  for (const user of users) {
    const matched = [];
    if (user.email && hints.emails.has(String(user.email).trim().toLowerCase())) {
      matched.push("owner_email");
    }
    if (
      user.githubLogin &&
      hints.githubLogins.has(String(user.githubLogin).trim().toLowerCase())
    ) {
      matched.push("owner_github_login");
    }
    if (
      user.id &&
      hints.userIdPrefixes.some((prefix) =>
        String(user.id).toLowerCase().startsWith(prefix)
      )
    ) {
      matched.push("owner_user_id");
    }
    if (matched.length > 0) {
      map.set(user.id, { user, matchedBy: matched.join("+") });
    }
  }
  let fallbackUsed = null;
  if (map.size === 0 && users.length > 0) {
    const mostProjects = [...users].sort(
      (a, b) => projectCount(b) - projectCount(a) || createdTime(a) - createdTime(b)
    )[0];
    if (projectCount(mostProjects) > 0) {
      fallbackUsed = "most_projects";
      map.set(mostProjects.id, { user: mostProjects, matchedBy: fallbackUsed });
    } else if (users.length === 1) {
      fallbackUsed = "single_user";
      map.set(users[0].id, { user: users[0], matchedBy: fallbackUsed });
    } else {
      const oldest = [...users].sort((a, b) => createdTime(a) - createdTime(b))[0];
      fallbackUsed = "oldest_user";
      map.set(oldest.id, { user: oldest, matchedBy: fallbackUsed });
    }
  }
  return { targets: [...map.values()], fallbackUsed };
}

function writeProof(proof) {
  if (process.env.VERCEL !== "1" && process.env.WRITE_OWNER_ADMIN_PROOF !== "1") {
    return;
  }
  try {
    const publicDir = path.join(process.cwd(), "public");
    mkdirSync(publicDir, { recursive: true });
    writeFileSync(
      path.join(publicDir, "owner-admin-proof.json"),
      JSON.stringify(proof, null, 2)
    );
  } catch (err) {
    console.warn(
      "[ensure-owner-admin] could not write proof file:",
      err instanceof Error ? err.message : err
    );
  }
}

function maskEmail(email) {
  const [local, domain] = String(email ?? "").split("@");
  if (!domain) return null;
  return `${local.slice(0, 2)}${local.length > 2 ? "***" : ""}@${domain}`;
}

async function main() {
  const prisma = new PrismaClient();
  let proof;
  try {
    const users = await prisma.user.findMany({
      select: {
        id: true,
        email: true,
        name: true,
        githubLogin: true,
        isAdmin: true,
        createdAt: true,
        githubConnection: { select: { login: true, updatedAt: true } },
        _count: { select: { projects: true } },
      },
    });
    const diagnostics = users.map((u) => ({
      idPrefix: u.id.slice(0, 8),
      emailMask: maskEmail(u.email),
      nameLooksOwner: /megah|shahbaz|shahbz/i.test(String(u.name ?? "")),
      githubLogin: u.githubLogin,
      githubConnectionLogin: u.githubConnection?.login ?? null,
      isAdmin: u.isAdmin,
      createdAt: u.createdAt?.toISOString?.() ?? null,
      projectCount: projectCount(u),
    }));
    const adminCountBefore = users.filter((u) => u.isAdmin).length;
    if (users.length === 0) {
      proof = {
        ok: true,
        skipped: "no users",
        checkedAt: new Date().toISOString(),
        commit: process.env.VERCEL_GIT_COMMIT_SHA || null,
        userCount: 0,
        adminCountBefore: 0,
        adminCountAfter: 0,
        targets: [],
        diagnostics,
      };
    } else {
      const { targets, fallbackUsed } = chooseOwnerTargets(users);
      let promoted = 0;
      let alreadyAdmin = 0;
      for (const target of targets) {
        if (target.user.isAdmin) {
          alreadyAdmin += 1;
          continue;
        }
        await prisma.user.update({
          where: { id: target.user.id },
          data: { isAdmin: true },
        });
        promoted += 1;
      }
      const targetIds = targets.map((t) => t.user.id);
      const afterRows = await prisma.user.findMany({
        where: { id: { in: targetIds } },
        select: { id: true, isAdmin: true, _count: { select: { projects: true } } },
      });
      const afterById = new Map(afterRows.map((u) => [u.id, u]));
      const targetProof = targets.map((t) => {
        const after = afterById.get(t.user.id);
        const beforeProjects = projectCount(t.user);
        const afterProjects = after ? projectCount(after) : 0;
        return {
          idPrefix: t.user.id.slice(0, 8),
          emailMask: maskEmail(t.user.email),
          matchedBy: t.matchedBy,
          wasAdmin: t.user.isAdmin,
          isAdminAfter: !!after?.isAdmin,
          projectCountBefore: beforeProjects,
          projectCountAfter: afterProjects,
        };
      });
      const adminCountAfter = await prisma.user.count({ where: { isAdmin: true } });
      const allTargetsAdmin = targetProof.every((t) => t.isAdminAfter);
      const projectsPreserved = targetProof.every(
        (t) => t.projectCountBefore === t.projectCountAfter
      );
      proof = {
        ok: allTargetsAdmin && projectsPreserved,
        checkedAt: new Date().toISOString(),
        commit: process.env.VERCEL_GIT_COMMIT_SHA || null,
        userCount: users.length,
        adminCountBefore,
        adminCountAfter,
        promotedCount: promoted,
        alreadyAdminCount: alreadyAdmin,
        fallbackUsed,
        targetCount: targets.length,
        allTargetsAdmin,
        projectsPreserved,
        targets: targetProof,
        diagnostics,
      };
    }
  } finally {
    await prisma.$disconnect().catch(() => {});
  }
  writeProof(proof);
  console.log("[ensure-owner-admin]", JSON.stringify(proof));
  if (!proof.ok) {
    throw new Error("Owner admin verification failed — see proof above.");
  }
}

const invokedPath = process.argv[1] ? path.resolve(process.argv[1]) : "";
const thisPath = fileURLToPath(import.meta.url);
if (invokedPath && invokedPath === thisPath) {
  main().catch((err) => {
    console.error(
      "[ensure-owner-admin] FAILED:",
      err instanceof Error ? err.message : err
    );
    process.exit(1);
  });
}
