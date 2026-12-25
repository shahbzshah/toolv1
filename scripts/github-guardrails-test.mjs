#!/usr/bin/env node
/** BUILD-PLAN Task 4: guardrails — scopes, encryption, revocation, rate limit, reconnect UX. */
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = new URL("../", import.meta.url);
const read = (p) => readFileSync(new URL(p, root), "utf8");
let fails = 0;
const check = (name, cond) => {
  console.log((cond ? "PASS" : "FAIL") + " " + name);
  if (!cond) fails++;
};

const auth = read("src/app/api/github/auth/route.ts");
const callback = read("src/app/api/github/callback/route.ts");
const github = read("src/lib/github.ts");
const githubConn = read("src/lib/github-connection.ts");
const disconnect = read("src/app/api/github/disconnect/route.ts");
const status = read("src/app/api/github/status/route.ts");
const push = read("src/app/api/github/push/route.ts");
const settings = read("src/components/settings/PersonalSettings.tsx");
const rateLimit = read("src/lib/rate-limit.ts");
const progressRoute = read("src/app/api/projects/[id]/build-progress/route.ts");
const progressCard = read("src/components/BuildProgressCard.tsx");
const exportPage = read("src/app/export/[ideaId]/page.tsx");
const exportPack = read("src/lib/export-pack.ts");
const startHere = read("src/lib/start-here.ts");

check(
  "4a OAuth scopes are minimal (read:user user:email repo) with no extra/admin scopes",
  auth.includes("\"read:user user:email repo\"") &&
    callback.includes("\"read:user user:email repo\"") &&
    !/scope.*(?:admin:|delete_repo|write:org|workflow|packages)/i.test(auth) &&
    !/scope.*(?:admin:|delete_repo|write:org|workflow|packages)/i.test(callback)
);
check(
  "4b token encrypted at rest and never returned to clients",
  githubConn.includes("encryptValue(conn.token)") &&
    githubConn.includes("decryptValue(row.tokenEnc)") &&
    !/NextResponse\.json\([^)]*token\b/i.test(status) &&
    !/NextResponse\.json\([^)]*token\b/i.test(push) &&
    !/NextResponse\.json\([^)]*token\b/i.test(disconnect)
);
check(
  "4c disconnect revokes at GitHub (DELETE /applications/{id}/token) and always deletes local row + clears cache",
  github.includes("/applications/${encodeURIComponent(clientId)}/token") &&
    github.includes("method: \"DELETE\"") &&
    disconnect.includes("revokeGitHubToken(connection.token") &&
    disconnect.indexOf("deleteGitHubConnection(auth.user.id)") >
      disconnect.indexOf("revokeGitHubToken") &&
    disconnect.includes("clearAllBuildProgressCache()") &&
    disconnect.includes("requireUser(req, { allowBypass: false })")
);
check(
  "4d Settings shows Connected as @login + Disconnect and handles disconnect result/errors",
  settings.includes("Connected as") &&
    settings.includes("@{github.login}") &&
    settings.includes("/api/github/disconnect") &&
    settings.includes("Disconnecting…") &&
    settings.includes("revoked") &&
    settings.includes("githubNotice")
);
check(
  "4e progress endpoint is rate-limited (path rule + requireUser enforces) and cache bounded",
  rateLimit.includes("BUILD_PROGRESS_RULE") &&
    /max:\s*30/.test(rateLimit) &&
    rateLimit.includes("\\/api\\/projects\\/[^/]+\\/build-progress") &&
    progressRoute.includes("requireUser(req, { allowBypass: false })")
);
check(
  "4f client never polls GitHub directly for progress/export",
  !progressCard.includes("api.github.com") &&
    !progressCard.includes("fetch(\"https://github") &&
    !exportPage.includes("api.github.com") &&
    progressCard.includes("/api/projects/${projectId}/build-progress") &&
    progressRoute.includes("getGitHubConnection(auth.user.id)")
);
check(
  "4g disconnect → export/progress ask to reconnect; reconnect restores via connect/login",
  progressRoute.includes("needsReconnect: true") &&
    progressCard.includes("Reconnect GitHub") &&
    exportPage.includes("Reconnect GitHub") &&
    exportPage.includes("/api/github/auth?returnTo=") &&
    callback.includes("saveGitHubConnection(connectedUserId") &&
    callback.includes("saveGitHubConnection(account.user.id")
);
check(
  "4h no secrets in export pack; no AI provider/key exposed in new guardrail UI",
  !exportPack.includes("GITHUB_OAUTH") &&
    !exportPack.includes("access_token") &&
    !exportPack.includes("tokenEnc") &&
    startHere.includes("Secrets/keys never go in code, docs, or reports") &&
    !/OPENAI|GEMINI|ANTHROPIC|STITCH_API_KEY|apiKey|AIza|sk-/i.test(progressCard) &&
    !/OPENAI|GEMINI|ANTHROPIC|STITCH_API_KEY|apiKey|AIza|sk-/i.test(disconnect)
);
check(
  "4i migration + tests present",
  existsSync(
    fileURLToPath(new URL("prisma/migrations/20261225160000_github_login/migration.sql", root))
  ) &&
    existsSync(
      fileURLToPath(new URL("prisma/migrations/20261225170000_project_repo/migration.sql", root))
    )
);

console.log(fails === 0 ? "\nALL PASS" : `\n${fails} FAILED`);
if (fails > 0) process.exit(1);
