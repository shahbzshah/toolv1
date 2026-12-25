#!/usr/bin/env node
/**
 * Safe deployment migration runner (fixes Prisma P3009 after the BOM-corrupted
 * 20261225160000_github_login migration).
 *
 * 1. Refuses to run if any prisma/migrations/<name>/migration.sql starts with a
 *    UTF-8 BOM (Prisma/Postgres rejects it; the failure marks the migration).
 * 2. Checks "_prisma_migrations" for failed rows (finished_at IS NULL AND
 *    rolled_back_at IS NULL).
 * 3. If a failed row is one of the known additive/idempotent migrations AND
 *    its SQL is strictly ADD COLUMN IF NOT EXISTS / CREATE UNIQUE INDEX IF NOT
 *    EXISTS (no DROP/DELETE/UPDATE/TRUNCATE), marks it rolled-back with
 *    `prisma migrate resolve --rolled-back <name>` so `migrate deploy` can
 *    re-apply it safely (idempotent; never deletes user data). Any other
 *    failed migration stops the build for manual inspection.
 * 4. Runs `prisma migrate deploy`.
 */
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PrismaClient } from "@prisma/client";

/** Only these failed migrations may be auto-resolved (BOM-added, additive SQL). */
export const SAFE_RECOVERABLE_MIGRATIONS = [
  "20261225160000_github_login",
  "20261225170000_project_repo",
];

export function hasUtf8Bom(buf) {
  return buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf;
}

export function migrationsDir() {
  return path.join(process.cwd(), "prisma", "migrations");
}

export function assertNoBomMigrations(dir = migrationsDir()) {
  const bad = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const file = path.join(dir, entry.name, "migration.sql");
    if (!existsSync(file)) continue;
    if (hasUtf8Bom(readFileSync(file))) bad.push(entry.name);
  }
  if (bad.length > 0) {
    throw new Error(
      `Migration file(s) start with a UTF-8 BOM (breaks Postgres / causes Prisma P3009): ${bad.join(", ")}. Save them as UTF-8 without BOM.`
    );
  }
}

/** True only for strictly additive, idempotent SQL (safe to re-run after resolve). */
export function isSafeAdditiveMigration(sql) {
  const cleaned = String(sql ?? "")
    .replace(/^\uFEFF/, "")
    .split(/\r?\n/)
    .map((line) => line.replace(/--.*$/, "").trim())
    .filter(Boolean)
    .join("\n");
  if (!cleaned) return false;
  if (/\b(DROP|DELETE|TRUNCATE|UPDATE|INSERT|RENAME)\b/i.test(cleaned)) return false;
  const statements = cleaned
    .split(";")
    .map((s) => s.trim())
    .filter(Boolean);
  if (statements.length === 0) return false;
  const addColumn =
    /^ALTER TABLE\s+"[A-Za-z0-9_]+"\s+ADD COLUMN IF NOT EXISTS\s+"[A-Za-z0-9_]+"\s+[A-Za-z]+(?:\(\d+\))?$/i;
  const addUniqueIndex =
    /^CREATE UNIQUE INDEX IF NOT EXISTS\s+"[A-Za-z0-9_]+"\s+ON\s+"[A-Za-z0-9_]+"\s*\(\s*"[A-Za-z0-9_]+"\s*\)$/i;
  const allAllowed = statements.every((s) => addColumn.test(s) || addUniqueIndex.test(s));
  return allAllowed && statements.some((s) => addColumn.test(s));
}

function prismaCliPath() {
  const require = createRequire(import.meta.url);
  return require.resolve("prisma/build/index.js");
}

function runPrisma(args) {
  const cli = prismaCliPath();
  execFileSync(process.execPath, [cli, ...args], {
    stdio: "inherit",
    env: process.env,
  });
}

function isMissingMigrationsTable(err) {
  const msg = `${err?.code ?? ""} ${err?.message ?? ""}`;
  return (
    err?.code === "P2021" ||
    /_prisma_migrations/i.test(msg) &&
      /(does not exist|42P01|no such table)/i.test(msg)
  );
}

async function findFailedMigrations() {
  const prisma = new PrismaClient();
  try {
    const rows = await prisma.$queryRawUnsafe(
      `SELECT "migration_name" FROM "_prisma_migrations" WHERE "finished_at" IS NULL AND "rolled_back_at" IS NULL ORDER BY "started_at" ASC`
    );
    return Array.isArray(rows) ? rows.map((r) => String(r.migration_name)) : [];
  } catch (err) {
    // Fresh DB: Prisma creates "_prisma_migrations" during migrate deploy.
    if (isMissingMigrationsTable(err)) return [];
    throw err;
  } finally {
    await prisma.$disconnect().catch(() => {});
  }
}

async function main() {
  // Local repo guard before touching the database.
  assertNoBomMigrations();

  let failed = [];
  try {
    failed = await findFailedMigrations();
  } catch (err) {
    console.warn(
      "[deploy-migrate] Could not inspect _prisma_migrations before deploy:",
      err instanceof Error ? err.message : err
    );
  }

  for (const name of failed) {
    if (!SAFE_RECOVERABLE_MIGRATIONS.includes(name)) {
      throw new Error(
        `[deploy-migrate] Failed migration "${name}" is not in the safe auto-resolve list. Inspect it manually (prisma migrate status) — refusing to modify production state.`
      );
    }
    const file = path.join(migrationsDir(), name, "migration.sql");
    if (!existsSync(file) || !isSafeAdditiveMigration(readFileSync(file, "utf8"))) {
      throw new Error(
        `[deploy-migrate] Failed migration "${name}" is not strictly additive/idempotent after BOM fix; refusing to auto-resolve. Inspect manually.`
      );
    }
    console.log(
      `[deploy-migrate] Resolving failed additive migration ${name} as rolled-back (no data change), then re-applying safely.`
    );
    runPrisma(["migrate", "resolve", "--rolled-back", name]);
  }

  runPrisma(["migrate", "deploy"]);
}

const invokedPath = process.argv[1] ? path.resolve(process.argv[1]) : "";
const thisPath = fileURLToPath(import.meta.url);
if (invokedPath && invokedPath === thisPath) {
  main().catch((err) => {
    console.error(
      "[deploy-migrate] FAILED:",
      err instanceof Error ? err.message : err
    );
    process.exit(1);
  });
}
