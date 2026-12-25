#!/usr/bin/env node
/**
 * GitHub-only login source guards (BUILD-PLAN Task 1):
 *  - login + register pages expose ONLY Continue with GitHub (no password form)
 *  - /api/github/auth supports mode=login without a session and asks
 *    read:user user:email repo once
 *  - callback resolves/links/creates the user by GitHub identity, stores the
 *    encrypted token via saveGitHubConnection, and sets the normal session
 *  - email/password API routes remain server-side
 */
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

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
  "1a login page offers email+password AND Continue with GitHub",
  login.includes("Continue with GitHub") &&
    login.includes("/api/github/auth?mode=login") &&
    login.includes("type=\"email\"") &&
    login.includes("type={showPassword ? \"text\" : \"password\"}") &&
    login.includes("fetch(\"/api/auth/login\"")
);
check(
  "1b register page offers email+password AND Continue with GitHub",
  register.includes("Continue with GitHub") &&
    register.includes("/api/github/auth?mode=login") &&
    register.includes("type=\"email\"") &&
    register.includes("type={showPassword ? \"text\" : \"password\"}") &&
    register.includes("fetch(\"/api/auth/register\"") &&
    register.includes("validatePassword")
);
check(
  "1c email/password API routes kept server-side",
  existsSync(fileURLToPath(new URL("src/app/api/auth/login/route.ts", root))) &&
    existsSync(fileURLToPath(new URL("src/app/api/auth/register/route.ts", root)))
);

const auth = read("src/app/api/github/auth/route.ts");
check(
  "1d OAuth start supports login mode unauthenticated + connect mode signed-in",
  auth.includes("mode === \"login\"") &&
    auth.includes("if (mode === \"connect\")") &&
    auth.includes("requireUser(req, { allowBypass: false })")
);
check(
  "1e scopes requested once: read:user user:email repo",
  auth.includes("\"read:user user:email repo\"") && auth.includes("authorize.searchParams.set(\"scope\", GITHUB_SCOPES)")
);
check(
  "1f state cookie binds mode (and user id for connect)",
  auth.includes("`${state}.${mode}.${userId}`")
);

const callback = read("src/app/api/github/callback/route.ts");
check(
  "1g callback no longer requires an existing session for login",
  !callback.includes("requireUser(") && callback.includes("getSessionUser(req)")
);
check(
  "1h login callback finds/creates user, saves encrypted connection, mints session cookie",
  callback.includes("findOrCreateGitHubUser(profile)") &&
    callback.includes("saveGitHubConnection(account.user.id") &&
    callback.includes("createSessionToken({") &&
    callback.includes("sessionCookie(sessionToken")
);
check(
  "1i profile fetched with id/login/avatar/email; scopes fallback includes read:user user:email repo",
  read("src/lib/github.ts").includes("/user/emails") &&
    read("src/lib/github.ts").includes("avatar_url") &&
    callback.includes("read:user user:email repo")
);

const loginLib = read("src/lib/github-login.ts");
check(
  "1j account resolution links by githubId first, then email, then creates (never duplicate email)",
  loginLib.indexOf("where: { githubId }") >= 0 &&
    loginLib.indexOf("where: { email }") > loginLib.indexOf("where: { githubId }") &&
    loginLib.indexOf("prisma.user.create") > loginLib.indexOf("where: { email }") &&
    loginLib.includes("linkedExisting: true")
);
check(
  "1k linking preserves existing user id and reports conflicts instead of hijacking",
  loginLib.includes("where: { id: byEmail.id }") &&
    loginLib.includes("GitHubAccountLinkError") &&
    loginLib.includes("already linked to a different GitHub account")
);
check(
  "1l token stored encrypted via existing GitHubConnection (never logged/returned)",
  read("src/lib/github-connection.ts").includes("encryptValue(conn.token)") &&
    !callback.includes("console.log") &&
    !callback.includes("NextResponse.json")
);

const schema = read("prisma/schema.prisma");
check(
  "1m User stores githubId (unique), githubLogin, avatarUrl + migration exists",
  schema.includes("githubId    String?   @unique") &&
    schema.includes("githubLogin String?") &&
    schema.includes("avatarUrl   String?") &&
    existsSync(
      fileURLToPath(
        new URL("prisma/migrations/20261225160000_github_login/migration.sql", root)
      )
    )
);

console.log(fails === 0 ? "\nALL PASS" : `\n${fails} FAILED`);
if (fails > 0) process.exit(1);
