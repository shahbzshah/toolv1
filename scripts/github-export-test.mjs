#!/usr/bin/env node
/** BUILD-PLAN Task 2 source guards: export creates/updates one repo + clone UX. */
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = new URL("../", import.meta.url);
const read = (p) => readFileSync(new URL(p, root), "utf8");
let fails = 0;
const check = (name, cond) => {
  console.log((cond ? "PASS" : "FAIL") + " " + name);
  if (!cond) fails++;
};

const gh = read("src/lib/github.ts");
const pushRoute = read("src/app/api/github/push/route.ts");
const page = read("src/app/export/[ideaId]/page.tsx");
const schema = read("prisma/schema.prisma");
const start = read("src/lib/start-here.ts");

check(
  "2a pushPackToGitHub creates repo only on 404, updates existing branch instead (no duplicate)",
  gh.includes("gh(token, `/repos/${owner}/${repo}`)") &&
    /status !== 404\) throw err/.test(gh) &&
    gh.includes("gh(token, \"/user/repos\"") &&
    // repo-import T5 moved the ref move into the shared commitFilesToRef helper
    // (one push implementation for the default branch AND PR branches).
    gh.includes("git/refs/heads/${branch}") &&
    gh.includes("repoFullName")
);
check(
  "2b push response includes repoFullName + repoUrl; existing repo metadata reused",
  /export type PushResult[\s\S]*repoFullName: string;/.test(gh) &&
    gh.includes("existing.full_name") &&
    gh.includes("existing.html_url") &&
    /return \{\s*repoUrl,\s*repoFullName,/.test(gh)
);
check(
  "2c push route derives project slug when repo empty, persists repoFullName/repoUrl/repoPushedAt",
  pushRoute.includes("repoSlugFrom") &&
    pushRoute.includes("repoFullName: result.repoFullName") &&
    pushRoute.includes("repoUrl: result.repoUrl") &&
    pushRoute.includes("repoPushedAt: pushedAt") &&
    pushRoute.includes("status: \"export\"")
);
check(
  "2d Project schema/migration store repoFullName, repoUrl, repoPushedAt",
  schema.includes("repoFullName String?") &&
    schema.includes("repoUrl      String?") &&
    schema.includes("repoPushedAt DateTime?") &&
    existsSync(
      fileURLToPath(new URL("prisma/migrations/20261225170000_project_repo/migration.sql", root))
    )
);
check(
  "2e export page has one Export to GitHub button + private-by-default public toggle",
  page.includes("\"Export to GitHub\"") &&
    page.includes("Exporting to GitHub") &&
    page.includes("useState(true)") &&
    page.includes("setGhPrivate") &&
    !page.includes("Upload to GitHub")
);
check(
  "2f export result shows plain URL, Copy repo link, git clone command + copy button",
  page.includes("{ghResult.repoUrl}") &&
    page.includes("Copy repo link") &&
    page.includes("`git clone ${ghResult.repoUrl}.git`") &&
    page.includes("Copy clone command") &&
    page.includes("copyGhCloneCommand")
);
check(
  "2g START_HERE tells builder to tick TASKS checkboxes, update REPORTS.md, commit + push every phase",
  start.includes("tick its checkbox in \\`docs/TASKS.md\\`") &&
    start.includes("Append an entry to \\`REPORTS.md\\` after every phase") &&
    start.includes("Commit and push after every phase") &&
    start.includes("git push")
);

console.log(fails === 0 ? "\nALL PASS" : `\n${fails} FAILED`);
if (fails > 0) process.exit(1);
