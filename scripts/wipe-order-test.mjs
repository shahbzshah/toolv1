#!/usr/bin/env node
/** WIPE-ORDER 2026-12-25 guards (post-wipe): email+GitHub login, first-signup admin, zero personal emails, wipe script removed. */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";

const root = new URL("../", import.meta.url);
const read = (p) => readFileSync(new URL(p, root), "utf8");
let fails = 0;
const check = (name, cond) => {
  console.log((cond ? "PASS" : "FAIL") + " " + name);
  if (!cond) fails++;
};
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

const pkg = JSON.parse(read("package.json"));
check(
  "W13 one-time wipe script removed from repo + build (cannot wipe again)",
  !pkg.scripts.build.includes("wipe-prod-users") &&
    !existsSync(new URL("scripts/wipe-prod-users.mjs", root)) &&
    !JSON.stringify(pkg.scripts).includes("wipe-users")
);
console.log(fails === 0 ? "\nALL PASS" : `\n${fails} FAILED`);
if (fails > 0) {
  if (emailHits.trim()) console.log("EMAIL HITS:\n" + emailHits);
  process.exit(1);
}
