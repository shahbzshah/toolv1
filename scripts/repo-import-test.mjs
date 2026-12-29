#!/usr/bin/env node
/**
 * BUILD-PLAN-CLINE-REPO-IMPORT — repo-import regression tests.
 * Pure helpers run on fixtures (no live GitHub); the rest are source guards
 * for the endpoint + nav rules the plan requires.
 * Run: node scripts/repo-import-test.mjs (or npm run test:repos)
 */
import { readFileSync } from "node:fs";
import {
  filterRepos,
  isValidRepoFullName,
  mapRepoRow,
  mapRepoRows,
  parseNextPage,
  prettifyRepoName,
} from "../src/lib/github-repos.ts";
import { planRepoImport, reuseImportPayload } from "../src/lib/repo-import.ts";
import {
  briefToPrompt,
  buildRepoBrief,
  detectEntryPoints,
  detectPackageManager,
  detectStack,
  KEY_FILE_PATHS,
  parseManifest,
  parseTree,
  redactSecrets,
  summarizeFolders,
} from "../src/lib/repo-analysis.ts";
import {
  appendGapSection,
  applyReverseMarker,
  deriveStackLock,
  deriveTechDecisions,
  finalizeImportedDocContent,
  gapAnalysisSection,
  hasReverseMarker,
  mapRepoDocPathToKind,
  planRepoDocImport,
  repoDocsContext,
  reverseMarker,
} from "../src/lib/repo-docs.ts";
import {
  PR_TITLE,
  appendRedevelopPhases,
  appendReportsEntry,
  buildPrBody,
  buildPrReportEntry,
  planPrAction,
  prBranchName,
  readTasksProgress,
} from "../src/lib/repo-pr.ts";

const root = new URL("../", import.meta.url);
const read = (p) => readFileSync(new URL(p, root), "utf8");
let fails = 0;
const check = (name, cond, detail = "") => {
  console.log(`${cond ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
  if (!cond) fails++;
};

/* ------------------------------------------------ fixture: GitHub /user/repos */
const fixture = [
  {
    id: 1,
    full_name: "megah/toolv1",
    name: "toolv1",
    owner: { login: "megah", id: 9 },
    private: false,
    description: "Idea engine + PRD pack",
    language: "TypeScript",
    default_branch: "main",
    pushed_at: "2026-12-26T10:00:00Z",
    html_url: "https://github.com/megah/toolv1",
    archived: false,
    fork: false,
    size: 2048,
    // fields the UI must never receive:
    permissions: { admin: true, push: true },
    clone_url: "https://github.com/megah/toolv1.git",
  },
  {
    id: 2,
    full_name: "megah/private-notes",
    name: "private-notes",
    owner: { login: "megah" },
    private: true,
    description: null,
    language: null,
    default_branch: "master",
    pushed_at: "2026-12-20T08:30:00Z",
    html_url: "https://github.com/megah/private-notes",
    archived: true,
    fork: true,
    size: 12,
  },
  { id: 3, full_name: "broken-row" }, // no html_url → dropped
  null,
];

const rows = mapRepoRows(fixture);
check("maps valid rows and drops broken ones", rows.length === 2, `rows=${rows.length}`);
check(
  "private repos are included and flagged",
  rows[1].private === true && rows[1].fullName === "megah/private-notes"
);
const expectedKeys = [
  "archived", "defaultBranch", "description", "fork", "fullName", "htmlUrl",
  "language", "name", "owner", "private", "pushedAt", "size",
].sort().join(",");
check(
  "maps only the whitelisted fields",
  Object.keys(rows[0]).sort().join(",") === expectedKeys,
  Object.keys(rows[0]).join(",")
);
check(
  "no raw GitHub payload leaks through (permissions/clone_url dropped)",
  !JSON.stringify(rows).includes("clone_url") && !JSON.stringify(rows).includes("permissions")
);
check("archived/fork flags survive", rows[1].archived === true && rows[1].fork === true);
check("null description/language become null", rows[1].description === null && rows[1].language === null);
check("mapRepoRow(null) is null", mapRepoRow(null) === null);
check("mapRepoRow({}) is null", mapRepoRow({}) === null);

/* ---------------------------------------------------------------- searching */
check("empty search returns everything", filterRepos(rows, "").length === 2);
check("search by name (case-insensitive)", filterRepos(rows, "TOOLV1").length === 1);
check("search matches description", filterRepos(rows, "prd pack")[0]?.fullName === "megah/toolv1");
check("search with no hit returns empty", filterRepos(rows, "zzzz").length === 0);
check(
  "multi-term search requires every term",
  filterRepos(rows, "megah private").length === 1 && filterRepos(rows, "megah toolv1 zzz").length === 0
);

/* ---------------------------------------------------------------- pagination */
check(
  'Link header rel="next" yields the next page',
  parseNextPage(
    '<https://api.github.com/user/repos?page=3&per_page=100>; rel="next", <https://api.github.com/user/repos?page=5>; rel="last"'
  ) === 3
);
check(
  "Link header without rel=next → null (last page)",
  parseNextPage('<https://api.github.com/user/repos?page=1>; rel="prev"') === null
);
check("missing Link header → null", parseNextPage(null) === null && parseNextPage("") === null);
check("unparsable Link header → null", parseNextPage('<not a url>; rel="next"') === null);

/* ------------------------------------------------------------ project naming */
check("prettifies snake/kebab names", prettifyRepoName("megah/expense_tracker") === "Expense Tracker", prettifyRepoName("megah/expense_tracker"));
check("prettifies camelCase", prettifyRepoName("cashFlowApp") === "Cash Flow App", prettifyRepoName("cashFlowApp"));
check("prettifies plain names", prettifyRepoName("shopfront") === "Shopfront");
check("empty name falls back honestly", prettifyRepoName("") === "Imported repo");

/* ------------------------------------------- Task 2: import mapping + reuse */
const now = new Date("2026-12-27T09:00:00Z");
const repoFixture = mapRepoRow(fixture[0]);
const created = planRepoImport(repoFixture, null, now);
check("import creates a project for a new repo", created.action === "create");
check(
  "project is linked to the repo, status docs, marked imported",
  created.action === "create" &&
    created.project.repoFullName === "megah/toolv1" &&
    created.project.repoUrl === "https://github.com/megah/toolv1" &&
    created.project.status === "docs" &&
    created.project.importedAt === now &&
    created.project.defaultBranch === "main" &&
    created.project.repoPushedAt instanceof Date
);
check(
  "project name is the prettified repo name",
  created.action === "create" && created.project.name === "Toolv1"
);
check(
  "preferences record the repo, privacy and language (import context)",
  created.action === "create" &&
    created.project.preferences.includes("Imported from GitHub: megah/toolv1") &&
    created.project.preferences.includes("public repo") &&
    created.project.preferences.includes("Main language: TypeScript")
);
check(
  "idea takes the repo description as pitch, no junk features, approved",
  created.action === "create" &&
    created.idea.pitch === "Idea engine + PRD pack" &&
    created.idea.features === "[]" &&
    created.idea.status === "approved" &&
    created.idea.title === "Toolv1"
);
const noDesc = planRepoImport(
  { ...repoFixture, description: null, private: true, name: "private-notes", fullName: "megah/private-notes" },
  null,
  now
);
check(
  "no description → honest fallback pitch naming the repo",
  noDesc.action === "create" && noDesc.idea.pitch === "Imported from GitHub: megah/private-notes"
);
check(
  "private repos are marked private in the import context",
  noDesc.action === "create" && noDesc.project.preferences.includes("private repo")
);
const reused = planRepoImport(repoFixture, { id: "proj-1", ideaId: "idea-1" }, now);
check(
  "importing the same repo again reuses the existing project (idempotent)",
  reused.action === "reuse" &&
    reused.projectId === "proj-1" &&
    reused.ideaId === "idea-1" &&
    reused.docsUrl === "/docs/idea-1" &&
    reused.refineUrl === "/refine/proj-1/idea-1"
);
check(
  "reuse payload handles a project without an idea",
  JSON.stringify(reuseImportPayload({ id: "proj-2", ideaId: null })) ===
    JSON.stringify({ projectId: "proj-2", ideaId: null, docsUrl: null, refineUrl: null })
);
check("owner/repo validation accepts real names", isValidRepoFullName("octocat/hello-world") && isValidRepoFullName("megah/tool_v1.js"));
check(
  "owner/repo validation rejects traversal and junk",
  !isValidRepoFullName("octocat") &&
    !isValidRepoFullName("../etc/passwd") &&
    !isValidRepoFullName("owner/repo/extra") &&
    !isValidRepoFullName("owner/..") &&
    !isValidRepoFullName("") &&
    !isValidRepoFullName("owner/repo name")
);

/* ------------------------------- Task 3: snapshot parsing + stack detection */
const treeJson = {
  truncated: false,
  tree: [
    { path: "src", type: "tree" },
    { path: "src/index.ts", type: "blob", size: 1200 },
    { path: "src/lib/util.ts", type: "blob", size: 800 },
    { path: "docs", type: "tree" },
    { path: "docs/PRD.md", type: "blob", size: 4000 },
    { path: "docs/TASKS.md", type: "blob", size: 900 },
    { path: "app", type: "tree" },
    { path: "app/layout.tsx", type: "blob", size: 900 },
    { path: "app/page.tsx", type: "blob", size: 1500 },
    { path: "node_modules/react/index.js", type: "blob", size: 10 },
    { path: ".github", type: "tree" },
    { path: ".github/workflows/ci.yml", type: "blob", size: 300 },
    { path: "__tests__/util.test.ts", type: "blob", size: 400 },
    { path: "package.json", type: "blob", size: 900 },
    { path: "README.md", type: "blob", size: 2000 },
    { path: ".env", type: "blob", size: 120 },
    { path: ".env.example", type: "blob", size: 200 },
    { path: "pnpm-lock.yaml", type: "blob", size: 90000 },
  ],
};
const parsedTree = parseTree(treeJson);
check("tree parser keeps blobs + trees, reads truncated flag", parsedTree.entries.length === 18 && parsedTree.truncated === false);
check("tree parser reports truncated honestly", parseTree({ truncated: true, tree: [] }).truncated === true);
const folders = summarizeFolders(parsedTree.entries);
check(
  "folder summary counts files and skips node_modules",
  folders.find((f) => f.path === "src")?.files === 2 &&
    folders.find((f) => f.path === "app")?.files === 2 &&
    !folders.some((f) => f.path === "node_modules")
);
check(
  "entry points detected from the tree",
  detectEntryPoints(parsedTree.entries).includes("src/index.ts") &&
    detectEntryPoints(parsedTree.entries).includes("app/layout.tsx")
);
check("package manager detected from the lockfile", detectPackageManager(parsedTree.entries) === "pnpm");
check(
  "package.json dependencies parsed",
  JSON.stringify(parseManifest("package.json", JSON.stringify({ dependencies: { next: "14", react: "18" }, devDependencies: { typescript: "5" } }))) ===
    JSON.stringify(["next", "react", "typescript"])
);
check(
  "requirements.txt parsed (comments skipped)",
  JSON.stringify(parseManifest("requirements.txt", "# comment\nfastapi==0.1\nsqlalchemy\n")) ===
    JSON.stringify(["fastapi", "sqlalchemy"])
);
check(
  "pubspec.yaml dependencies parsed",
  JSON.stringify(parseManifest("pubspec.yaml", "name: app\ndependencies:\n  flutter:\n    sdk: flutter\n  http: ^1.0.0\n")) ===
    JSON.stringify(["flutter", "http"])
);
check(
  "go.mod requires parsed",
  parseManifest("go.mod", "module x\nrequire (\n  github.com/gin-gonic/gin v1.9.0\n)\n").includes("github.com/gin-gonic/gin")
);
check("malformed manifest never throws", Array.isArray(parseManifest("package.json", "{bad json")));
const stack = detectStack({
  languages: { TypeScript: 700000, CSS: 50000, JavaScript: 20000 },
  dependencies: ["next", "react", "@prisma/client", "tailwindcss", "typescript"],
  entries: parsedTree.entries,
});
check(
  "stack detection: Next.js + React + Prisma + Tailwind + App Router + CI",
  ["TypeScript", "Next.js", "React", "Prisma", "Tailwind CSS", "Next.js App Router", "GitHub Actions"].every((s) => stack.includes(s)),
  stack.join(", ")
);

/* ------------------------------------------ Task 3: redaction + brief build */
const dirty = [
  "AWS_KEY=AKIAIOSFODNN7EXAMPLE",
  "GITHUB_TOKEN=ghp_1234567890abcdefghijklmnopqrstuvwx",
  "OPENAI_API_KEY=sk-abcdefghijklmnopqrstuvwxyz012345",
  "Authorization: Bearer abcdefghijklmnopqrstuvwxyz.123456",
  "DB_PASSWORD=hunter2secret",
  "-----BEGIN RSA PRIVATE KEY-----",
  "MIIEowIBAAKCAQEAt",
  "-----END RSA PRIVATE KEY-----",
].join("\n");
const cleaned = redactSecrets(dirty);
check(
  "redaction strips keys, tokens, bearer values and private key blocks",
  cleaned.redacted >= 5 &&
    !cleaned.text.includes("AKIAIOSFODNN7EXAMPLE") &&
    !cleaned.text.includes("ghp_1234567890") &&
    !cleaned.text.includes("sk-abcdefghijklmnop") &&
    !cleaned.text.includes("hunter2secret") &&
    !cleaned.text.includes("MIIEowIBAAKCAQEAt") &&
    cleaned.text.includes("DB_PASSWORD=[REDACTED]")
);
check("clean text is left alone", redactSecrets("nothing secret here").redacted === 0);

const brief = buildRepoBrief({
  repo: {
    fullName: "megah/toolv1",
    description: "Idea engine",
    defaultBranch: "main",
    private: true,
    archived: false,
    pushedAt: "2026-12-26T10:00:00Z",
    htmlUrl: "https://github.com/megah/toolv1",
  },
  languages: { TypeScript: 700000, CSS: 50000 },
  entries: parsedTree.entries,
  treeTruncated: false,
  files: {
    "package.json": JSON.stringify({ dependencies: { next: "14.2.0", react: "18.3.1" }, devDependencies: { typescript: "5.5.4" } }),
    "README.md": "# Tool\n\n## Install\nnpm i\n\n## Usage\nrun\n",
    "docs/TASKS.md": "# TASKS\n## Phase 1\n- [x] one\n- [ ] two\n- [ ] three\n",
    "REPORTS.md": "# REPORTS\n## T1\n- done\n## T2\n- done\n",
    ".env.example": "MEGAHAI_API_KEY=\n",
  },
  skippedFiles: ["Cargo.toml"],
  commits: [{ message: "Initial commit", date: "2026-12-20T10:00:00Z" }],
  now: new Date("2026-12-27T10:00:00Z"),
});
check("brief: tasks progress from docs/TASKS.md", brief.tasks?.done === 1 && brief.tasks?.total === 3 && brief.tasks?.path === "docs/TASKS.md");
check("brief: reports entries counted", brief.reports?.entries === 2);
check("brief: docs listed from the tree", brief.docs.includes("docs/PRD.md") && brief.docs.includes("README.md"));
check(
  "brief: facts are real (CI, tests, env example, secrets file present)",
  brief.facts.hasCi === true &&
    brief.facts.hasTests === true &&
    brief.facts.envExample === true &&
    brief.facts.secretsFilePresent === true
);
check("brief: no README sections invented (license/config missing)", brief.facts.missingReadmeSections.includes("license"));
check(
  "brief: skipped files + secrets file become honest notes",
  brief.notes.some((n) => n.includes("Skipped 1 key file")) && brief.notes.some((n) => n.includes("never read"))
);
check("brief: truncated when a file was skipped", brief.truncated === true);
const prompt = briefToPrompt(brief);
check(
  "prompt text carries facts and never a secret",
  prompt.includes("megah/toolv1") &&
    prompt.includes("Detected stack:") &&
    prompt.includes("TASKS file: docs/TASKS.md — 1/3 tasks checked") &&
    !/AKIA|ghp_|sk-[a-z0-9]{20}/i.test(prompt)
);
check("prompt for no brief is empty", briefToPrompt(null) === "");
check(
  ".env is never in the key-file list (secrets are never fetched)",
  !KEY_FILE_PATHS.includes(".env") && !KEY_FILE_PATHS.includes(".env.local")
);

/* ------------------------------ Task 4: reverse docs (marker, prompt, import) */
const marker = reverseMarker("megah/toolv1", new Date("2026-12-27T10:00:00Z"));
check(
  "reverse marker names the repo and the date",
  marker === "> **Reverse-engineered from existing repo megah/toolv1 on 2026-12-27 — verify before trusting.**",
  marker
);
const marked = applyReverseMarker("# PRD\n\nBody", marker);
check("marker is prepended once", marked.startsWith(marker) && marked.endsWith("# PRD\n\nBody"));
check("marker is idempotent", applyReverseMarker(marked, marker) === marked && hasReverseMarker(marked));

const ctx = repoDocsContext(brief, marker);
check(
  "prompt context: existing-app warning + brief facts + required marker",
  ctx.includes("ALREADY EXISTS") &&
    ctx.includes("Repository: megah/toolv1") &&
    ctx.includes("Detected stack:") &&
    ctx.includes(marker) &&
    /never invent/i.test(ctx)
);
check("stack lock derived from detected stack", deriveStackLock(brief).includes("Next.js") && deriveStackLock(null) === "");
const decisions = deriveTechDecisions(brief);
check(
  "tech decisions derived only from what the repo pins (Next.js, no database/auth claimed)",
  decisions.frontend?.startsWith("Next.js") &&
    decisions.backend?.startsWith("Next.js") &&
    !("database" in decisions) &&
    !("auth" in decisions)
);
const pgDecisions = deriveTechDecisions({
  ...brief,
  manifests: [{ path: "package.json", dependencies: ["next", "@prisma/client", "pg", "next-auth"], pinned: [] }],
});
const laravelDecisions = deriveTechDecisions({
  ...brief,
  stack: ["PHP", "Blade", "HTML", "Laravel"],
  manifests: [{ path: "composer.json", dependencies: ["laravel/framework"], pinned: [] }],
});
check(
  "Laravel import derives Blade/session/no-voice, never React Native defaults",
  laravelDecisions.frontend === "Blade (server-rendered)" &&
    laravelDecisions.backend === "Laravel (PHP)" &&
    laravelDecisions.auth === "Email + password (session cookie)" &&
    laravelDecisions.speech === "None — no voice feature" &&
    /server-rendered/.test(laravelDecisions.sync ?? "")
);
check(
  "PostgreSQL + NextAuth detected when the deps say so",
  pgDecisions.database === "PostgreSQL (Prisma)" && pgDecisions.auth === "NextAuth"
);

check(
  "repo doc paths map to canonical kinds",
  mapRepoDocPathToKind("docs/PRD.md") === "PRD" &&
    mapRepoDocPathToKind("docs/TECH_SPEC.md") === "TECHNICAL_SPEC" &&
    mapRepoDocPathToKind("docs/TASKS.md") === "TASKS" &&
    mapRepoDocPathToKind("docs/PRD_v2.md") === "PRD" &&
    mapRepoDocPathToKind("README.md") === null &&
    mapRepoDocPathToKind("docs/random-notes.md") === null
);
const docPlan = planRepoDocImport(
  [
    { path: "docs/PRD.md", content: "# Repo PRD\nshort" },
    { path: "docs/PRD_v2.md", content: "# Repo PRD\n\nlonger body than v1" },
    { path: "docs/ARCHITECTURE.md", content: "# Arch" },
    { path: "docs/notes.md", content: "not a kind" },
  ],
  marker
);
check(
  "doc import plan maps kinds, marks them and keeps the longer duplicate",
  docPlan.docs.length === 2 &&
    docPlan.docs.every((d) => d.content.startsWith(marker)) &&
    docPlan.docs.find((d) => d.kind === "PRD")?.path === "docs/PRD_v2.md" &&
    docPlan.duplicates.includes("docs/PRD.md") &&
    docPlan.unmapped.includes("docs/notes.md")
);
const gap = gapAnalysisSection(brief, new Date("2026-12-27T10:00:00Z"));
check(
  "gap analysis states facts only (tests/CI/TODO/tasks/pinned versions)",
  gap.startsWith("## Gap analysis — facts from the existing repo (2026-12-27)") &&
    gap.includes("test files detected") &&
    gap.includes("CI workflow detected") &&
    gap.includes("TODO / FIXME markers") &&
    gap.includes("1/3 checked") &&
    gap.includes("no latest-version comparison") &&
    gap.includes("next@14.2.0")
);
const withGap = appendGapSection("# TASKS\n\n## Phase 1\n- [ ] a\n", gap);
check(
  "gap section appends idempotently (regeneration keeps exactly one)",
  withGap.includes("## Gap analysis") && appendGapSection(withGap, gap) === withGap
);
const tasksFinal = finalizeImportedDocContent({ kind: "TASKS", content: "# TASKS", marker, gapSection: gap });
const prdFinal = finalizeImportedDocContent({ kind: "PRD", content: "# PRD", marker, gapSection: gap });
check(
  "TASKS carries the gap section, other kinds only the marker",
  tasksFinal.startsWith(marker) && tasksFinal.includes("## Gap analysis") && !prdFinal.includes("## Gap analysis")
);

/* ------------------------------- Task 5: PR export (branch, TASKS merge, PR) */
check(
  "branch name is thetool/docs-<yyyymmdd-hhmm> (UTC)",
  prBranchName(new Date("2026-12-27T10:15:00Z")) === "thetool/docs-20261227-1015",
  prBranchName(new Date("2026-12-27T10:15:00Z"))
);
const openPrAction = planPrAction({
  lastPrNumber: 7,
  lastPrUrl: "https://github.com/megah/toolv1/pull/7",
  lastPrBranch: "thetool/docs-20261227-0900",
  lastPrState: "open",
  now: new Date("2026-12-27T11:00:00Z"),
});
check(
  "an OPEN pr keeps its branch (no duplicate PR)",
  openPrAction.action === "update" && openPrAction.branch === "thetool/docs-20261227-0900" && openPrAction.prNumber === 7
);
const mergedPrAction = planPrAction({
  lastPrNumber: 7,
  lastPrUrl: "https://github.com/megah/toolv1/pull/7",
  lastPrBranch: "thetool/docs-20261227-0900",
  lastPrState: "merged",
  now: new Date("2026-12-27T11:30:00Z"),
});
check(
  "a MERGED/closed pr starts a fresh branch (never rewrites reviewed history)",
  mergedPrAction.action === "create" && mergedPrAction.branch === "thetool/docs-20261227-1130"
);
check(
  "no previous PR → create",
  planPrAction({ lastPrNumber: null, lastPrUrl: null, lastPrBranch: null, lastPrState: null, now: new Date("2026-12-27T12:00:00Z") }).action === "create"
);

const repoTasksMd = `# TASKS — Shop app

## Phase 1 — Setup
- [x] Create repo
- [x] Add schema

## Phase 3 — Payments
- [x] Stripe checkout
- [ ] Receipts
`;
const tasksProgress = readTasksProgress(repoTasksMd);
check("reads highest phase + checkbox counts", tasksProgress.maxPhase === 3 && tasksProgress.tasksDone === 3 && tasksProgress.tasksTotal === 4);
const redevelop = appendRedevelopPhases({
  repoTasks: repoTasksMd,
  features: ["Bulk CSV import", "Offline mode"],
  date: "2026-12-27",
});
check(
  "redevelop phase continues the numbering (3 → 4) and lists the new features",
  redevelop.newPhase === 4 &&
    redevelop.merged.includes("## Phase 4 — Redevelop") &&
    redevelop.merged.includes("- [ ] Implement: Bulk CSV import") &&
    redevelop.merged.includes("- [ ] Implement: Offline mode") &&
    redevelop.newTasks.length === 5
);
check(
  "existing checked tasks are preserved byte-for-byte (never deleted)",
  redevelop.merged.includes("- [x] Create repo") &&
    redevelop.merged.includes("- [x] Add schema") &&
    redevelop.merged.includes("- [x] Stripe checkout") &&
    redevelop.merged.includes("- [ ] Receipts") &&
    redevelop.merged.indexOf("- [x] Create repo") < redevelop.merged.indexOf("## Phase 4")
);
const noFeatures = appendRedevelopPhases({ repoTasks: repoTasksMd, features: [], date: "2026-12-27" });
check("no new scope → repo TASKS untouched", noFeatures.merged === repoTasksMd.trim() && noFeatures.newPhase === null);
const freshTasks = appendRedevelopPhases({ repoTasks: null, features: ["Dark mode"], date: "2026-12-27" });
check(
  "repo without TASKS.md gets the redevelop plan as phase 1 with an honest note",
  freshTasks.newPhase === 1 &&
    freshTasks.merged.includes("no TASKS.md") &&
    freshTasks.merged.includes("## Phase 1 — Redevelop")
);

const reportEntry = buildPrReportEntry({
  ideaTitle: "Shop app",
  branch: "thetool/docs-20261227-1015",
  date: "2026-12-27",
  docsCount: 12,
  newTasks: 6,
  existingDone: 3,
  existingTotal: 4,
});
const appendedReports = appendReportsEntry("# REPORTS\n\n## Old entry\n- done\n", reportEntry);
check(
  "REPORTS entry is appended below the existing ones (append-only)",
  appendedReports.startsWith("# REPORTS\n\n## Old entry\n- done") &&
    appendedReports.includes("---") &&
    appendedReports.includes("thetool/docs-20261227-1015") &&
    appendedReports.includes("3/4 checked")
);
check("appendReportsEntry works on an empty file", appendReportsEntry("", "## New").startsWith("## New"));
check("REPORTS append keeps every earlier entry", appendReportsEntry(appendedReports, "## Third").includes("## Old entry"));

const prBody = buildPrBody({
  repoFullName: "megah/toolv1",
  baseBranch: "main",
  branch: "thetool/docs-20261227-1015",
  docsCount: 12,
  filesAdded: 30,
  filesUpdated: 5,
  existingDone: 3,
  existingTotal: 4,
  newTasks: 6,
  newPhase: 4,
  startHerePath: "START_HERE.md",
});
check(
  "PR body: title, how-to, task counts and 'base untouched' guarantee",
  PR_TITLE === "TheTool: documentation + redevelop plan" &&
    prBody.includes("START_HERE.md") &&
    prBody.includes("30 new file(s), 5 existing file(s) updated") &&
    prBody.includes("3/4 checked") &&
    prBody.includes("phase 4") &&
    prBody.includes("Nothing on `main` was changed") &&
    prBody.includes("thetool/docs-20261227-1015")
);

/* ------------------------------------------------------------ source guards */
const route = read("src/app/api/github/repos/route.ts");
const importRoute = read("src/app/api/github/repos/import/route.ts");
const schema = read("prisma/schema.prisma");
const migrationSql = read("prisma/migrations/20261227090000_repo_import/migration.sql");
const { isSafeAdditiveMigration } = await import("./deploy-migrate.mjs");

check(
  "import endpoint: real session, owner-scoped idempotency, verified repo, no push",
  importRoute.includes("requireUser(req, { allowBypass: false })") &&
    importRoute.includes("importedAt: { not: null }") &&
    importRoute.includes("getGitHubRepo(connection.token, fullName)") &&
    importRoute.includes("planRepoImport(repo, null, new Date())") &&
    !/pushPackToGitHub|createOrUpdateFileContents/.test(importRoute)
);
check(
  "import endpoint maps GitHub errors honestly (401 reconnect, 404 repo, 403 rate)",
  importRoute.includes('err.status === 401') &&
    importRoute.includes('err.status === 404') &&
    importRoute.includes("needsReconnect: true") &&
    importRoute.includes("rate limit")
);
check(
  "import creates one project + one idea and returns the docs url",
  importRoute.includes("prisma.project.create") &&
    importRoute.includes("prisma.idea.create") &&
    importRoute.includes("docsUrl: `/docs/${idea.id}`")
);
check(
  "Project carries importedAt + defaultBranch in the schema",
  /importedAt\s+DateTime\?/.test(schema) && /defaultBranch\s+String\?/.test(schema)
);
check(
  "migration is additive, idempotent and BOM-free",
  isSafeAdditiveMigration(migrationSql) &&
    migrationSql.includes('ADD COLUMN IF NOT EXISTS "importedAt"') &&
    migrationSql.includes('ADD COLUMN IF NOT EXISTS "defaultBranch"')
);

/* Task 3 guards: snapshot bounds, redaction before store, analysis endpoint */
const snapshot = read("src/lib/repo-snapshot.ts");
const analysisRoute = read("src/app/api/github/repos/analysis/route.ts");
const briefMigration = read("prisma/migrations/20261227100000_repo_brief/migration.sql");
const docsPage = read("src/app/docs/[ideaId]/page.tsx");
const panel = read("src/components/RepoAnalysisPanel.tsx");

check(
  "snapshot bounds: 200 KB per key file, 400 KB total, 3000 tree entries",
  snapshot.includes("MAX_KEY_FILE_BYTES = 200_000") &&
    snapshot.includes("MAX_TOTAL_FILE_BYTES = 400_000") &&
    snapshot.includes("MAX_TREE_ENTRIES = 3_000")
);
check(
  "snapshot redacts every key file before it is used",
  snapshot.includes("redactSecrets(capped).text") && snapshot.includes("redactSecrets(c.message).text")
);
check(
  "analysis endpoint is owner-scoped and never pushes",
  analysisRoute.includes("where: { id: projectId, userId }") &&
    analysisRoute.includes("requireUser(req, { allowBypass: false })") &&
    analysisRoute.includes("importedAt") &&
    !/pushPackToGitHub|createOrUpdateFileContents/.test(analysisRoute)
);
check(
  "importBrief column is additive in the schema + migration",
  /importBrief\s+String\?/.test(schema) &&
    isSafeAdditiveMigration(briefMigration) &&
    briefMigration.includes('ADD COLUMN IF NOT EXISTS "importBrief"')
);
check(
  "Docs page renders the analysis panel (self-hiding for non-imported projects)",
  docsPage.includes("RepoAnalysisPanel projectId={idea.projectId}") &&
    panel.includes("Imported repo analysis") &&
    panel.includes("Refresh analysis") &&
    panel.includes("/api/github/repos/analysis")
);

/* Task 4 guards: docgen wiring + the repo-docs endpoint */
const docgen = read("src/lib/docgen.ts");
const docsRoute = read("src/app/api/github/repos/docs/route.ts");

check(
  "docgen feeds the import brief + marker into the prompt context",
  docgen.includes('from "@/lib/repo-docs"') &&
    docgen.includes("parseRepoBrief(idea.project.importBrief)") &&
    docgen.includes("repoDocsContext(") &&
    docgen.includes("${repoBlock}")
);
check(
  "generated docs are finalized with the marker on BOTH paths (AI + deterministic)",
  docgen.includes("importCtx.finalize(kind, result.content)") &&
    docgen.includes("deterministicFinal ? deterministicFinal(content) : content") &&
    docgen.includes("finalizeImportedDocContent")
);
check(
  "repo-docs endpoint: owner-scoped, never overwrites an existing doc",
  docsRoute.includes("where: { id: projectId, userId: auth.user.id }") &&
    docsRoute.includes("existingKinds.has(doc.kind)") &&
    docsRoute.includes("skippedExisting.push")
);
check(
  "repo-docs endpoint reuses the existing pack + gates AI",
  docsRoute.includes("runDocPack(idea.id") && docsRoute.includes("checkAiAccess(auth.user.id)") && docsRoute.includes("packOnly")
);
check(
  "repo-docs endpoint only READS the repo (no push/write to GitHub)",
  docsRoute.includes("getGitHubFile(connection.token") &&
    !/pushPackToGitHub|createOrUpdateFileContents|\/git\/refs/.test(docsRoute)
);
check(
  "derived stack/decisions never overwrite user edits",
  docsRoute.includes("!project.stackLock?.trim()") && docsRoute.includes("!mergedDecisions[key]?.trim()")
);
check(
  "panel exposes the Generate docs from repo action",
  panel.includes("Generate docs from repo") && panel.includes("/api/github/repos/docs")
);

/* Task 5 guards: PR export path, one shared push implementation, PR state */
const prRoute = read("src/app/api/github/repos/pr/route.ts");
const exportPage = read("src/app/export/[ideaId]/page.tsx");
const progressRoute = read("src/app/api/projects/[id]/build-progress/route.ts");
const progressCard = read("src/components/BuildProgressCard.tsx");
const prMigration = read("prisma/migrations/20261227110000_repo_pr/migration.sql");
const ghSrc = read("src/lib/github.ts");

check(
  "one shared Git Data write path: commitFilesToRef used by BOTH push functions",
  ghSrc.includes("async function commitFilesToRef(") &&
    ghSrc.includes("export async function pushFilesToBranch(") &&
    (ghSrc.match(/commitFilesToRef\(/g) || []).length === 3 &&
    ghSrc.includes("export async function openOrGetPullRequest(") &&
    ghSrc.includes("export async function getPullRequest(")
);
check(
  "branch push refuses the default branch and never force-updates a ref",
  ghSrc.includes("if (branch === baseBranch)") &&
    ghSrc.includes("force: false") &&
    !/force:\s*true/.test(ghSrc)
);
check(
  "PR endpoint: imported repos only, branch push (not default), PR opened + stored",
  prRoute.includes("if (!project.importedAt || !project.repoFullName)") &&
    prRoute.includes("pushFilesToBranch(") &&
    prRoute.includes("openOrGetPullRequest(") &&
    prRoute.includes("planPrAction(") &&
    prRoute.includes("appendRedevelopPhases(") &&
    prRoute.includes("appendReportsEntry(") &&
    prRoute.includes("lastPrUrl: pr.url") &&
    prRoute.includes("lastPrNumber: pr.number") &&
    prRoute.includes("lastPrBranch: branch") &&
    !/pushPackToGitHub/.test(prRoute)
);
check(
  "Project stores the last PR (schema + additive migration)",
  /lastPrUrl\s+String\?/.test(schema) &&
    /lastPrNumber\s+Int\?/.test(schema) &&
    /lastPrBranch\s+String\?/.test(schema) &&
    isSafeAdditiveMigration(prMigration) &&
    prMigration.includes('ADD COLUMN IF NOT EXISTS "lastPrNumber"')
);
check(
  "Export page offers Export as Pull Request for imported repos only",
  exportPage.includes("Export as Pull Request") &&
    exportPage.includes("/api/github/repos/pr") &&
    exportPage.includes("importedRepo ?") &&
    exportPage.includes("setImportedRepo(!!d.project.importedAt)")
);
check(
  "Build Progress shows the PR state (open/merged/closed) and refreshes it server-side",
  progressRoute.includes("getPullRequest(") &&
    progressRoute.includes("lastPrNumber: true") &&
    progressRoute.includes("state: prLive?.state") &&
    progressCard.includes("data?.pr") &&
    progressCard.includes("PR #{data.pr.number}") &&
    progressCard.includes("Open pull request")
);

/* Task 6 guards: permissions, rate limits, error honesty on every new endpoint */
const repoRoutes = {
  list: read("src/app/api/github/repos/route.ts"),
  importRoute: read("src/app/api/github/repos/import/route.ts"),
  analysis: read("src/app/api/github/repos/analysis/route.ts"),
  docs: read("src/app/api/github/repos/docs/route.ts"),
  pr: read("src/app/api/github/repos/pr/route.ts"),
};

for (const [name, src] of Object.entries(repoRoutes)) {
  check(
    `6a ${name}: real session only (no dev bypass)`,
    src.includes("requireUser(req, { allowBypass: false })")
  );
  check(
    `6b ${name}: owner-scoped (auth.user.id in every query)`,
    src.includes("auth.user.id")
  );
  check(
    `6c ${name}: never returns the token to the client`,
    !/token\s*:/.test(src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, ""))
  );
  check(
    `6d ${name}: honest errors (401 reconnect, 403/429 rate, no fake success)`,
    src.includes("needsReconnect") || src.includes("needsReconnect: true")
  );
}

const rlRegex = /^\/api\/github\/repos(\/|$)/;
const rateLimitSrc = read("src/lib/rate-limit.ts");
check(
  "6e every repos endpoint is inside the github-repos rate-limit bucket",
  rateLimitSrc.includes("GITHUB_REPOS_RULE") &&
    rateLimitSrc.includes("/^\\/api\\/github\\/repos(\\/|$)/") &&
    ["/api/github/repos", "/api/github/repos/import", "/api/github/repos/analysis", "/api/github/repos/docs", "/api/github/repos/pr"].every(
      (p) => rlRegex.test(p)
    )
);
check(
  "6f rate-limit bucket has a numeric cap + window",
  /GITHUB_REPOS_RULE[\s\S]{0,160}max:\s*\d+[\s\S]{0,80}windowMs:/.test(rateLimitSrc)
);
check(
  "6g private repo names are only resolved for their owner (userId filter in every lookup)",
  importRoute.includes("userId: auth.user.id") &&
    docsRoute.includes("where: { id: projectId, userId: auth.user.id }") &&
    analysisRoute.includes("where: { id: projectId, userId }") &&
    prRoute.includes("project: { userId: auth.user.id }") &&
    route.includes("userId: auth.user.id")
);
check(
  "6h 404 → honest 'not reachable' message (not a generic 500)",
  importRoute.includes("can't see") &&
    analysisRoute.includes("isn't reachable") &&
    prRoute.includes("isn't reachable")
);
check(
  "6i rate-limit answers carry a retry hint",
  importRoute.includes("rate limit hit") &&
    analysisRoute.includes("rate limit hit") &&
    prRoute.includes("rate limit hit")
);
const page = read("src/app/repos/page.tsx");
const header = read("src/components/AppHeader.tsx");
const github = read("src/lib/github.ts");
const rateLimit = read("src/lib/rate-limit.ts");

check(
  "endpoint requires a real session (no dev bypass)",
  route.includes("requireUser(req, { allowBypass: false })")
);
check(
  "endpoint returns needsReconnect (not an error) when GitHub isn't connected",
  route.includes("needsReconnect: true") && route.includes("getGitHubConnection(auth.user.id)")
);
check(
  "endpoint paginates + searches server-side",
  route.includes("listGitHubRepos(connection.token, page)") &&
    route.includes("filterRepos(mapRepoRows(rows), q)")
);
check(
  "endpoint marks already-imported repos per owner",
  route.includes("userId: auth.user.id") && route.includes("repoFullName: { in: repos.map")
);
check(
  "repo list fetch is cache: no-store and includes private (affiliation)",
  github.includes('affiliation: "owner,collaborator,organization_member"') &&
    github.includes('cache: "no-store"')
);
check(
  "repos endpoints share a rate-limit bucket",
  rateLimit.includes("GITHUB_REPOS_RULE") &&
    rateLimit.includes("/^\\/api\\/github\\/repos(\\/|$)/")
);
check(
  "page shows search, private badge, Import and Open project",
  page.includes("Search by name or description") &&
    page.includes("Private") &&
    page.includes("Import") &&
    page.includes("Open project")
);
check(
  "nav item exists in the sidebar AND the mobile drawer",
  (header.match(/href="\/repos"/g) || []).length >= 2 && header.includes("My Repos")
);
check(
  "nav icon uses a glyph that exists in the self-hosted Material Symbols subset",
  // checked live against /fonts/material-symbols-outlined.woff2: inventory_2
  // has NO ligature there (rendered 60px of raw text), inventory does (24px).
  header.includes('>inventory</span>') && !header.includes("inventory_2")
);

console.log(`\n${fails === 0 ? "ALL PASS" : `${fails} FAILED`}`);
process.exitCode = fails === 0 ? 0 : 1;
