#!/usr/bin/env node
/** BUILD-PLAN Task 3: parsers, 60s cache, endpoint + card guards. */
import { readFileSync } from "node:fs";
import {
  BUILD_PROGRESS_CACHE_MS,
  WAITING_FOR_BUILDER_MESSAGE,
  clearBuildProgressCache,
  parseReportsProgress,
  parseTasksProgress,
  readBuildProgressCache,
  readStaleBuildProgressCache,
  summarizeBuildProgress,
  writeBuildProgressCache,
} from "../src/lib/build-progress.ts";

const root = new URL("../", import.meta.url);
const read = (p) => readFileSync(new URL(p, root), "utf8");
let fails = 0;
const check = (name, cond) => {
  console.log((cond ? "PASS" : "FAIL") + " " + name);
  if (!cond) fails++;
};

// --- pure parser tests (acceptance: 3/10 ticked → 30%) ---
const tasksMd = `# TASKS — Test
## Phase 1 — Foundation
- [x] Set up repo
- [x] Add schema
## Phase 2 — Core
- [x] Build login screen
- [ ] Add projects API
- [ ] Add docs
- [ ] Add design
- [ ] Add export
- [ ] Add progress
- [ ] Add tests
- [ ] Deploy
`;
const t = parseTasksProgress(tasksMd);
check("3a 3/10 checked = 30%", t.tasksDone === 3 && t.tasksTotal === 10 && t.progressPct === 30);
check("3b phases done/total parsed (1/2)", t.phasesDone === 1 && t.phasesTotal === 2);
check("3c defensive: empty markdown → zeros", (() => {
  const z = parseTasksProgress("");
  return z.tasksDone === 0 && z.tasksTotal === 0 && z.progressPct === 0 && z.phasesTotal === 0;
})());

const reportsMd = `# REPORTS — Test
## Phase 0 — Pack received
- Status: partial
- Built: nothing yet
## Phase 1 — Foundation — 2026-12-25
- Status: done
- Built: Repo scaffold, login screen and database schema working
- Files changed: src/app/login/page.tsx
- Next phase: Phase 2
`;
const r = parseReportsProgress(reportsMd);
check(
  "3d latest REPORTS entry heading + summary parsed",
  r.reportsCount === 2 &&
    r.latestReport?.heading === "Phase 1 — Foundation — 2026-12-25" &&
    r.latestReport?.status === "done" &&
    r.latestReport?.summary.includes("Repo scaffold")
);

const waiting = summarizeBuildProgress({ tasksMarkdown: null, reportsMarkdown: null, latestCommit: null });
check("3e no TASKS/REPORTS → waiting", waiting.waiting === true && waiting.progressPct === 0);
const done = summarizeBuildProgress({ tasksMarkdown: tasksMd, reportsMarkdown: reportsMd, latestCommit: null });
check("3f summarize combines tasks + reports", done.waiting === false && done.progressPct === 30 && !!done.latestReport);

// --- 60s cache ---
clearBuildProgressCache("p1");
const payload = { ...done, linked: true };
writeBuildProgressCache("p1", payload, 1_000_000);
check("3g fresh cache hit within 60s", readBuildProgressCache("p1", 1_000_000 + 59_000)?.progressPct === 30);
check("3h cache expires after 60s", readBuildProgressCache("p1", 1_000_000 + 60_001) === null);
check("3i stale cache retained for outage fallback", readStaleBuildProgressCache("p1")?.progressPct === 30);
clearBuildProgressCache("p1");
check("3j cache cleared", readStaleBuildProgressCache("p1") === null);
check("3k TTL constant is 60s", BUILD_PROGRESS_CACHE_MS === 60_000);

// --- source guards ---
const route = read("src/app/api/projects/[id]/build-progress/route.ts");
const card = read("src/components/BuildProgressCard.tsx");
const projectsPage = read("src/app/projects/page.tsx");
const github = read("src/lib/github.ts");

check(
  "3l endpoint is owner-scoped, uses user's GitHub token, reads TASKS/REPORTS/commit",
  route.includes("requireUser(req, { allowBypass: false })") &&
    route.includes("userId: auth.user.id") &&
    route.includes("getGitHubConnection(auth.user.id)") &&
    route.includes("connection.token") &&
    route.includes("\"docs/TASKS.md\"") &&
    route.includes("\"TASKS.md\"") &&
    route.includes("\"REPORTS.md\"") &&
    route.includes("getLatestGitHubCommit") &&
    github.includes("contents/${encodedPath}") &&
    github.includes("/commits?per_page=1")
);
check(
  "3m endpoint caches 60s, supports explicit force refresh, stale on outage, reconnect note",
  route.includes("readBuildProgressCache(project.id)") &&
    route.includes("writeBuildProgressCache(project.id, payload)") &&
    route.includes("searchParams.get(\"force\") === \"1\"") &&
    route.includes("readStaleBuildProgressCache(project.id)") &&
    route.includes("needsReconnect: true") &&
    route.includes("readBuildProgressCache") &&
    route.includes("NextResponse.json") &&
    !route.includes("status: 500")
);
check(
  "3n card reads only our server endpoint (never GitHub directly) and shows all required parts",
  card.includes("/api/projects/${projectId}/build-progress") &&
    !card.includes("api.github.com") &&
    !card.includes("github.com") &&
    card.includes("role=\"progressbar\"") &&
    card.includes("{pct}%") &&
    card.includes("phases ${phasesDone}/${phasesTotal} done") &&
    card.includes("Last commit") &&
    card.includes("Latest reports.md entry") &&
    card.includes("Progress only moves when your builder commits and pushes to this repo.") &&
    card.includes("Waiting for builder — clone the repo and tell your agent to read")
);
check(
  "3o project card shows Build Progress only when repo linked",
  projectsPage.includes("import BuildProgressCard") &&
    projectsPage.includes("project.repoFullName && project.repoUrl") &&
    projectsPage.includes("<BuildProgressCard")
);
check(
  "3p waiting message constant matches UI text",
  WAITING_FOR_BUILDER_MESSAGE.includes("START_HERE.md") &&
    card.includes("START_HERE.md")
);

console.log(fails === 0 ? "\nALL PASS" : `\n${fails} FAILED`);
if (fails > 0) process.exit(1);
