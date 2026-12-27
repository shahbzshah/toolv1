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
  mapRepoRow,
  mapRepoRows,
  parseNextPage,
  prettifyRepoName,
} from "../src/lib/github-repos.ts";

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

/* ------------------------------------------------------------ source guards */
const route = read("src/app/api/github/repos/route.ts");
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

console.log(`\n${fails === 0 ? "ALL PASS" : `${fails} FAILED`}`);
process.exitCode = fails === 0 ? 0 : 1;
