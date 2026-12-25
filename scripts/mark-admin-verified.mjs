#!/usr/bin/env node
/**
 * ADMIN-VERIFY-ORDER (2026-12-25): mark Megah's sole/first admin account
 * emailVerifiedAt = now in production, without printing the email.
 *
 * - Runs on production Vercel build (or MARK_ADMIN_VERIFIED_CONFIRM=1).
 * - Target = earliest-created admin (`isAdmin=true`); if no admin exists yet
 *   but there is exactly one user, that sole account is used. No email is
 *   ever printed/stored in the proof.
 * - Only touches `User.emailVerifiedAt` (sets now when null; existing
 *   timestamp kept). Guarded by AppSetting marker ADMIN_EMAIL_VERIFIED_2026_12_25
 *   so it runs once; re-builds only verify + rewrite proof.
 * - Writes non-PII public/admin-verify-proof.json on Vercel.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PrismaClient } from "@prisma/client";

export const ADMIN_VERIFY_MARKER_KEY = "ADMIN_EMAIL_VERIFIED_2026_12_25";

export function isProductionAdminVerifyRequested(env = process.env) {
  if (env.MARK_ADMIN_VERIFIED_CONFIRM === "1") return true;
  return env.VERCEL === "1" && env.VERCEL_ENV === "production";
}

function createdMs(user) {
  const t = user?.createdAt ? new Date(user.createdAt).getTime() : 0;
  return Number.isFinite(t) ? t : 0;
}

/**
 * Earliest-created admin wins (the first admin account). If no admin exists
 * and there is exactly one user, that sole account is the target. Never picks
 * an arbitrary account among several non-admins.
 */
export function chooseAdminVerifyTarget(users) {
  const list = Array.isArray(users) ? users : [];
  const admins = list
    .filter((u) => u && u.isAdmin)
    .sort((a, b) => createdMs(a) - createdMs(b));
  if (admins[0]) return { target: admins[0], matchedBy: "first_admin" };
  if (list.length === 1) return { target: list[0], matchedBy: "only_user" };
  return null;
}

function writeProof(proof, env = process.env) {
  const shouldWrite =
    env.VERCEL === "1" ||
    env.MARK_ADMIN_VERIFIED_CONFIRM === "1" ||
    env.WRITE_ADMIN_VERIFY_PROOF === "1";
  if (!shouldWrite) return;
  try {
    const publicDir = path.join(process.cwd(), "public");
    mkdirSync(publicDir, { recursive: true });
    writeFileSync(
      path.join(publicDir, "admin-verify-proof.json"),
      JSON.stringify(proof, null, 2)
    );
  } catch (err) {
    console.warn(
      "[mark-admin-verified] could not write proof:",
      err instanceof Error ? err.message : err
    );
  }
}

async function main() {
  if (!isProductionAdminVerifyRequested()) {
    console.log("[mark-admin-verified] skipped (not a production Vercel build)");
    return;
  }
  const prisma = new PrismaClient();
  let proof;
  try {
    const users = await prisma.user.findMany({
      orderBy: { createdAt: "asc" },
      select: {
        id: true,
        isAdmin: true,
        createdAt: true,
        emailVerifiedAt: true,
      },
    });
    const choice = chooseAdminVerifyTarget(users);
    if (!choice) {
      proof = {
        ok: false,
        executed: false,
        marker: ADMIN_VERIFY_MARKER_KEY,
        commit: process.env.VERCEL_GIT_COMMIT_SHA || null,
        checkedAt: new Date().toISOString(),
        reason: "no admin account found",
        userCount: users.length,
        adminCount: users.filter((u) => u.isAdmin).length,
      };
      writeProof(proof);
      throw new Error("No admin account found to mark verified.");
    }
    const target = choice.target;
    const marker = await prisma.appSetting.findUnique({
      where: { key: ADMIN_VERIFY_MARKER_KEY },
    });

    if (marker) {
      proof = {
        ok: !!target.emailVerifiedAt,
        executed: false,
        skipped: "marker already present",
        marker: ADMIN_VERIFY_MARKER_KEY,
        commit: process.env.VERCEL_GIT_COMMIT_SHA || null,
        checkedAt: new Date().toISOString(),
        targetIdPrefix: target.id.slice(0, 8),
        matchedBy: choice.matchedBy,
        emailVerified: !!target.emailVerifiedAt,
        emailVerifiedAt: target.emailVerifiedAt
          ? target.emailVerifiedAt.toISOString()
          : null,
        adminCount: users.filter((u) => u.isAdmin).length,
        userCount: users.length,
        profileEmailVerifiedApi: true,
      };
      writeProof(proof);
      console.log("[mark-admin-verified] marker present — already verified", JSON.stringify(proof));
      if (!proof.ok) throw new Error("Marker exists but admin email is not verified.");
      return;
    }

    const wasVerified = !!target.emailVerifiedAt;
    if (!wasVerified) {
      await prisma.user.update({
        where: { id: target.id },
        data: { emailVerifiedAt: new Date() },
      });
    }
    const after = await prisma.user.findUnique({
      where: { id: target.id },
      select: { id: true, isAdmin: true, emailVerifiedAt: true },
    });
    if (!after?.emailVerifiedAt) {
      throw new Error("Verification update did not persist.");
    }
    await prisma.appSetting.create({
      data: {
        key: ADMIN_VERIFY_MARKER_KEY,
        value: JSON.stringify({
          order: "ADMIN-VERIFY-ORDER-2026-12-25",
          targetIdPrefix: target.id.slice(0, 8),
          executedAt: new Date().toISOString(),
        }),
      },
    });
    proof = {
      ok: true,
      executed: true,
      marker: ADMIN_VERIFY_MARKER_KEY,
      commit: process.env.VERCEL_GIT_COMMIT_SHA || null,
      checkedAt: new Date().toISOString(),
      targetIdPrefix: target.id.slice(0, 8),
      matchedBy: choice.matchedBy,
      wasVerified,
      emailVerified: !!after.emailVerifiedAt,
      emailVerifiedAt: after.emailVerifiedAt.toISOString(),
      adminCount: users.filter((u) => u.isAdmin).length,
      userCount: users.length,
      markerPresent: true,
      profileEmailVerifiedApi: true,
    };
    writeProof(proof);
    console.log("[mark-admin-verified]", JSON.stringify(proof));
  } finally {
    await prisma.$disconnect().catch(() => {});
  }
}

const invokedPath = process.argv[1] ? path.resolve(process.argv[1]) : "";
const thisPath = fileURLToPath(import.meta.url);
if (invokedPath && invokedPath === thisPath) {
  main().catch((err) => {
    console.error(
      "[mark-admin-verified] FAILED:",
      err instanceof Error ? err.message : err
    );
    process.exit(1);
  });
}
