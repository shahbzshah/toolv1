#!/usr/bin/env node
/** WIPE-ORDER 2026-12-25 guards: one-time wipe, email login, first-signup admin, zero personal emails. */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import {
  KEEP_TABLES,
  WIPE_MARKER_KEY,
  isProductionWipeRequested,
  quoteIdentifier,
  selectWipeTables,
} from "./wipe-prod-users.mjs";

const root = new URL("../", import.meta.url);
const read = (p) => readFileSync(new URL(p, root), "utf8");
let fails = 0;
const check = (name, cond) => {
  console.log((cond ? "PASS" : "FAIL") + " " + name);
  if (!cond) fails++;
};

check(
  "W1 wipe keeps AppSetting + _prisma_migrations only; clears users/projects/ideas/other data",
  KEEP_TABLES.includes("AppSetting") &&
    KEEP_TABLES.includes("_prisma_migrations") &&
    KEEP_TABLES.length === 2
);
const wipe = selectWipeTables([
  "AppSetting",
  "_prisma_migrations",
  "User",
  "Project",
  "Idea",
  "Document",
  "Upload",
  "ScanJob",
  "RateLimitBucket",
]);
check(
  "W2 wipe table list excludes settings/migrations and includes all user/project tables",
  !wipe.includes("AppSetting") &&
    !wipe.includes("_prisma_migrations") &&
    ["User", "Project", "Idea", "Document", "Upload", "ScanJob", "RateLimitBucket"].every(
      (t) => wipe.includes(t)
    )
);
check(
  "W3 production-only guard (Vercel production or explicit confirm)",
  isProductionWipeRequested({ VERCEL: "1", VERCEL_ENV: "production" }) === true &&
    isProductionWipeRequested({ VERCEL: "1", VERCEL_ENV: "preview" }) === false &&
    isProductionWipeRequested({}) === false &&
    isProductionWipeRequested({ WIPE_PROD_CONFIRM: "1" }) === true
);
check("W4 identifier quoting safe", quoteIdentifier('a"b') === '"a""b"');

const script = read("scripts/wipe-prod-users.mjs");
check(
  "W5 wipe is one-time (AppSetting marker), truncates in one command, verifies zero + settings kept, writes proof",
  script.includes(WIPE_MARKER_KEY) &&
    script.includes("TRUNCATE TABLE ${list} RESTART IDENTITY CASCADE") &&
    script.includes("after.users === 0") &&
    script.includes("after.projects === 0") &&
    script.includes("after.ideas === 0") &&
    script.includes("after.appSettings === before.appSettings") &&
    script.includes("wipe-proof.json") &&
    script.indexOf("existingMarker") < script.indexOf("TRUNCATE TABLE") &&
    script.indexOf("TRUNCATE TABLE") <
      script.indexOf("await prisma.appSetting.create") &&
    script.includes("key: WIPE_MARKER_KEY")
);
check(
  "W6 wipe script has no DELETE/DROP TABLE or per-row delete operations",
  !/\bdeleteMany\b|\bDROP TABLE\b/.test(script)
);

const login = read("src/app/login/page.tsx");
const register = read("src/app/register/page.tsx");
check(
  "W7 login page shows BOTH email/password and GitHub options",
  login.includes("Sign in with email or GitHub") &&
    login.includes("fetch(\"/api/auth/login\"") &&
    login.includes("type=\"email\"") &&
    login.includes("Continue with GitHub") &&
    login.includes("/api/github/auth?mode=login")
);
check(
  "W8 register page shows email signup + GitHub and mentions first account admin",
  register.includes("fetch(\"/api/auth/register\"") &&
    register.includes("type=\"email\"") &&
    register.includes("Continue with GitHub") &&
    register.includes("first account created after a fresh start becomes admin")
);

const regRoute = read("src/app/api/auth/register/route.ts");
check(
  "W9 first signup after wipe becomes admin (advisory lock + adminCount === 0)",
  regRoute.includes("pg_advisory_xact_lock") &&
    regRoute.includes("const adminCount = await tx.user.count({ where: { isAdmin: true } })") &&
    regRoute.includes("isAdmin: adminCount === 0")
);

const auth = read("src/lib/auth.ts");
check(
  "W10 admin identity = DB isAdmin flag + optional ADMIN_EMAIL env only (no hardcoded email)",
  auth.includes("process.env.ADMIN_EMAIL ?? \"\"") &&
    auth.includes("return owner || null") &&
    auth.includes("return !!admin?.isAdmin") &&
    !/megahent|@gmail\\.com|@users\\.noreply/i.test(auth)
);
check(
  "W11 GitHub login preserves DB isAdmin and uses only ADMIN_EMAIL env (no personal/GitHub hints)",
  (() => {
    const gh = read("src/lib/github-login.ts");
    return (
      gh.includes("byGithub.isAdmin || isOwnerEmail(byGithub.email)") &&
      gh.includes("byEmail.isAdmin || isOwnerEmail(byEmail.email)") &&
      gh.includes("isAdmin: isOwnerEmail(finalEmail)") &&
      !gh.includes("isAdmin: false") &&
      !/shahbz|megahent|@gmail\\.com|users\\.noreply/i.test(gh)
    );
  })()
);

// Zero personal emails anywhere in tracked files (probe strings built at
// runtime so this test file itself never hardcodes an email address).
let emailHits = "";
const probes = [
  ["mega", "hent8"].join(""),
  ["mega", "hent", "@", "gma", "il.com"].join(""),
  ["shahbz", "shah@users.noreply.", "github.com"].join(""),
  ["@gma", "il.com"].join(""),
];
try {
  emailHits = execFileSync(
    "git",
    [
      "grep",
      "-n",
      "-I",
      "-i",
      "-E",
      probes.join("|"),
      "--",
      ":!package-lock.json",
      ":!scripts/wipe-order-test.mjs",
    ],
    { cwd: process.cwd(), encoding: "utf8" }
  );
} catch (err) {
  if (err && err.status === 1) emailHits = ""; // no matches = good
  else throw err;
}
check("W12 zero personal emails / GitHub noreply identities in tracked files", emailHits.trim() === "");

console.log(fails === 0 ? "\nALL PASS" : `\n${fails} FAILED`);
if (fails > 0) {
  if (emailHits.trim()) console.log("EMAIL HITS:\n" + emailHits);
  process.exit(1);
}
