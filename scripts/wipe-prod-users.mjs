#!/usr/bin/env node
/**
 * One-time production wipe (WIPE-ORDER 2026-12-25).
 *
 * Executes ONLY on a production Vercel build (VERCEL=1 + VERCEL_ENV=production)
 * or with WIPE_PROD_CONFIRM=1. Guarded by an AppSetting marker so it runs once:
 * the next production build sees the marker and skips (never wipes new signups).
 *
 * Deletes ALL user accounts + project/idea/data rows by truncating every public
 * table except AppSetting (app settings/secrets) and _prisma_migrations.
 * Verifies user/project/idea counts are 0 and AppSetting count is unchanged,
 * then writes the marker + non-PII public/wipe-proof.json.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PrismaClient } from "@prisma/client";

export const WIPE_MARKER_KEY = "WIPE_ORDER_2026_12_25";
export const KEEP_TABLES = ["AppSetting", "_prisma_migrations"];

export function selectWipeTables(tableNames) {
  return (tableNames || []).filter((name) => !KEEP_TABLES.includes(name));
}

export function quoteIdentifier(name) {
  return `"${String(name).replace(/"/g, '""')}"`;
}

export function isProductionWipeRequested(env = process.env) {
  if (env.WIPE_PROD_CONFIRM === "1") return true;
  return env.VERCEL === "1" && env.VERCEL_ENV === "production";
}

function writeProof(proof, env = process.env) {
  const target =
    env.VERCEL === "1" || env.WIPE_PROD_CONFIRM === "1" || env.WRITE_WIPE_PROOF === "1";
  if (!target) return;
  try {
    const publicDir = path.join(process.cwd(), "public");
    mkdirSync(publicDir, { recursive: true });
    writeFileSync(
      path.join(publicDir, "wipe-proof.json"),
      JSON.stringify(proof, null, 2)
    );
  } catch (err) {
    console.warn(
      "[wipe-prod-users] could not write proof:",
      err instanceof Error ? err.message : err
    );
  }
}

async function counts(prisma) {
  const [users, projects, ideas, appSettings] = await Promise.all([
    prisma.user.count(),
    prisma.project.count(),
    prisma.idea.count(),
    prisma.appSetting.count(),
  ]);
  return { users, projects, ideas, appSettings };
}

async function main() {
  if (!isProductionWipeRequested()) {
    console.log("[wipe-prod-users] skipped (not a production Vercel build)");
    return;
  }
  const prisma = new PrismaClient();
  try {
    const existingMarker = await prisma.appSetting.findUnique({
      where: { key: WIPE_MARKER_KEY },
    });
    const before = await counts(prisma);

    if (existingMarker) {
      const proof = {
        ok: true,
        executed: false,
        skipped: "wipe marker already present",
        marker: WIPE_MARKER_KEY,
        commit: process.env.VERCEL_GIT_COMMIT_SHA || null,
        checkedAt: new Date().toISOString(),
        keptTables: KEEP_TABLES,
        countsBefore: before,
        countsAfter: before,
        settingsPreserved: true,
        markerPresent: true,
      };
      writeProof(proof);
      console.log("[wipe-prod-users] marker present — skipping wipe", JSON.stringify(proof));
      return;
    }

    const tableRows = await prisma.$queryRawUnsafe(
      `SELECT tablename FROM pg_tables WHERE schemaname = 'public'`
    );
    const tableNames = (Array.isArray(tableRows) ? tableRows : []).map((r) =>
      String(r.tablename)
    );
    const wipeTables = selectWipeTables(tableNames);
    if (wipeTables.length > 0) {
      const list = wipeTables.map(quoteIdentifier).join(", ");
      await prisma.$executeRawUnsafe(
        `TRUNCATE TABLE ${list} RESTART IDENTITY CASCADE`
      );
    }

    const after = await counts(prisma);
    const wipedOk =
      after.users === 0 &&
      after.projects === 0 &&
      after.ideas === 0 &&
      after.appSettings === before.appSettings;
    if (!wipedOk) {
      const proof = {
        ok: false,
        executed: true,
        marker: WIPE_MARKER_KEY,
        commit: process.env.VERCEL_GIT_COMMIT_SHA || null,
        checkedAt: new Date().toISOString(),
        keptTables: KEEP_TABLES,
        wipedTableCount: wipeTables.length,
        countsBefore: before,
        countsAfter: after,
        settingsPreserved: after.appSettings === before.appSettings,
        markerPresent: false,
      };
      writeProof(proof);
      throw new Error(
        `Wipe verification failed: ${JSON.stringify({ before, after })}`
      );
    }

    await prisma.appSetting.create({
      data: {
        key: WIPE_MARKER_KEY,
        value: JSON.stringify({
          order: "WIPE-ORDER-2026-12-25",
          executedAt: new Date().toISOString(),
        }),
      },
    });
    const appSettingsAfterMarker = await prisma.appSetting.count();
    const proof = {
      ok: true,
      executed: true,
      marker: WIPE_MARKER_KEY,
      commit: process.env.VERCEL_GIT_COMMIT_SHA || null,
      checkedAt: new Date().toISOString(),
      keptTables: KEEP_TABLES,
      wipedTableCount: wipeTables.length,
      countsBefore: before,
      countsAfter: after,
      settingsPreserved: after.appSettings === before.appSettings,
      markerPresent: true,
      appSettingsAfterMarker,
    };
    writeProof(proof);
    console.log("[wipe-prod-users]", JSON.stringify(proof));
  } finally {
    await prisma.$disconnect().catch(() => {});
  }
}

const invokedPath = process.argv[1] ? path.resolve(process.argv[1]) : "";
const thisPath = fileURLToPath(import.meta.url);
if (invokedPath && invokedPath === thisPath) {
  main().catch((err) => {
    console.error(
      "[wipe-prod-users] FAILED:",
      err instanceof Error ? err.message : err
    );
    process.exit(1);
  });
}
