# BUILD PLAN — Import Existing GitHub Repos (for Cline)

Boss decisions (2026-12-26, locked):
1. **All** — documentation AND continue building/redeveloping imported repos.
2. Changes go via **PR branch**; boss reviews and approves merge into main. Never push docs/packs directly to an imported repo's default branch.
3. **Private repos included.**

Rules: one commit per task, append REPORTS.md per task, standalone users (every user uses ONLY their own GitHub token — see src/lib/github-connection.ts), never hardcode personal emails/identity, GitHub API fetch must stay `cache: "no-store"` (src/lib/github.ts gh()), no secrets in logs/UI, reuse existing docgen/export/build-progress machinery — do not build parallel systems.

Existing pieces to reuse:
- Token: getGitHubConnection(userId) (encrypted per-user OAuth token).
- GitHub helpers: src/lib/github.ts (gh(), getGitHubFile, getLatestGitHubCommit, pushPackToGitHub).
- Project repo link fields: Project.repoFullName / repoUrl / repoPushedAt (prisma/schema.prisma).
- Build Progress: GET /api/projects/[id]/build-progress + BuildProgressCard + /build-progress page (nav item exists).
- Docs: src/lib/docgen.ts, doc-pack.ts, canonical 18 docs, decisions/stackLock injection.
- Export pack: src/lib/export-pack.ts + start-here.ts (START_HERE.md + REPORTS.md in every pack).

---

## Task 1 — My Repos list (see already-connected repos)
- API: `GET /api/github/repos?q=&page=` using the user's token: `GET /user/repos?per_page=100&sort=pushed&affiliation=owner,collaborator,organization_member` (includes private). Return only: fullName, name, owner, private, description, language, defaultBranch, pushedAt, htmlUrl, archived, fork, size. Paginate with Link header / page param; search filters server-side by name/description.
- Not connected → 200 `{ needsReconnect: true }` (same pattern as build-progress). Rate-limit with existing src/lib/rate-limit.ts pattern.
- UI: new page `/repos` + nav item "My Repos" in sidebar AND mobile drawer (src/components/AppHeader.tsx, same pattern as Build Progress). Search box, private/public badge, language, last push, "Imported ✓" badge if a Project already links that repoFullName (for this user), button **Import** (or **Open project** if imported).
- Empty/loading/error states honest (no fake data).
- Tests: unit test for repo mapping/filtering with fixture JSON (no live GitHub in tests).

## Task 2 — Import repo → Project
- API: `POST /api/github/repos/import { fullName }`. Verify repo reachable with user's token (GET /repos/{fullName}); 404 → honest error.
- Create Project: name = repo name (prettified), category inferred later, repoFullName/repoUrl set, repoPushedAt = repo pushed_at, status = "docs", plus a marker that this is an imported/existing project (add `importedAt DateTime?` + `defaultBranch String?` to Project via Prisma migration — migration file must NOT start with BOM; test migrate deploy path).
- Create one Idea linked to the project (title = repo name, pitch = repo description or "Imported from GitHub: owner/repo") so existing Docs/Export pages work unchanged.
- Idempotent: importing same repo twice for same user returns existing project (no duplicates).
- After import, redirect to the project Docs page; Build Progress must immediately show the repo (it reads repoFullName — verify).
- Tests: import idempotency + mapping (mock GitHub layer).

## Task 3 — Repo analysis snapshot (what exists)
- Server lib `src/lib/repo-import.ts`: fetch with user token, bounded sizes (skip files > 200 KB, cap total fetched bytes, cap tree entries):
  - Repo metadata + languages (`/repos/{full}/languages`).
  - File tree (`/git/trees/{defaultBranch}?recursive=1`, truncated flag handled honestly).
  - Key files if present: README.md, package.json / pubspec.yaml / requirements.txt / composer.json / go.mod / Cargo.toml, docs/*.md list, TASKS.md or docs/TASKS.md, REPORTS.md, .env.example (names only — NEVER read/commit real .env values; if .env exists, note "secrets file present" without contents).
  - Recent commits (last 20: message + date).
- Produce a compact analysis brief (stack detected, entry points, folders, existing docs list, tasks progress if TASKS exists) stored on the project (e.g. `importBrief String? @db.Text` JSON) + shown in UI as "Imported repo analysis" panel on Docs page with Refresh analysis button.
- Secret safety: scan fetched text for obvious secret patterns and redact before storing/sending to AI; never store tokens/keys.
- Tests: stack detection + redaction + tree summarization fixtures.

## Task 4 — Reverse documentation (better docs for existing app)
- "Generate docs from repo" action on imported project: feeds analysis brief + key files into EXISTING docgen pipeline to produce the canonical 18 docs, each clearly marked in content header: "Reverse-engineered from existing repo owner/repo on <date> — verify before trusting."
- Existing repo docs are inputs, not overwritten in DB blindly: if repo already has docs/PRD.md etc., import their content as the starting doc and let doc-health/audit flag gaps (reuse doc-health.ts).
- stackLock/techDecisions derived from detected stack (user can edit in Refine like normal projects).
- Gap analysis doc section (in AUDIT or its own generated doc): missing tests, outdated deps (from package.json versions vs known latest is out of scope — just list pinned versions), TODO/FIXME count from tree scan of key files, missing README sections, no CI detected, etc. Facts only, no invented bugs.
- Finish-pack flow must work for imported projects (18/18 reachable, banner == missing).
- Tests: prompt/context builder includes brief + marker; doc import mapping.

## Task 5 — Redevelop: new phases + PR export
- On imported project Export page: **"Export as Pull Request"** (default for imported repos; direct push stays only for Tool-created repos):
  - Create branch `thetool/docs-<yyyymmdd-hhmm>` from default branch HEAD via Git Data API (reuse pushPackToGitHub internals; generalize it — do not duplicate).
  - Push export pack (docs/, START_HERE.md, REPORTS.md append entry, TASKS.md with NEW redevelop phases appended — never delete existing checked tasks) to that branch as one commit.
  - Open PR via `POST /repos/{full}/pulls` {title: "TheTool: documentation + redevelop plan", body: summary + how to use START_HERE.md + task counts, base: defaultBranch, head: branch}.
  - Store last PR url/number on project (`lastPrUrl`, `lastPrNumber` migration fields) and show it on Export + Build Progress card ("PR #n open — review & merge" with link; check PR state on refresh: open/merged/closed).
  - If branch/PR already open for this project, update that branch instead of opening duplicate PRs.
- Redevelop tasks: user describes new feature/fix in Refine (existing flow) → generated TASKS phases append after existing phases with continuing numbering.
- Tests: branch/PR payload builders + duplicate-PR guard (mock GitHub).

## Task 6 — Guardrails + live proof
- Permissions: every endpoint requireUser + project ownership check (findFirst id+userId pattern); token never returned to client; private repo names only shown to their owner.
- Rate limits on repos/import/analysis/PR endpoints.
- Error honesty: GitHub 401 → needsReconnect; 403 rate limit → message with retry hint; 404 → repo not reachable; never 500 with stack, never fake success.
- REPORTS.md entry per task with commit hash + what was verified.
- Live proof checklist (report each): connect GitHub → /repos lists private+public → import a real repo → analysis panel shows stack → generate docs → Build Progress shows repo → Export as PR → PR appears on GitHub, main untouched → merge PR manually → Refresh Build Progress moves.

## Out of scope (do not build)
- Cloning repos to server disk, running repo code, editing code files from Tool UI, auto-merging PRs, webhooks (poll/refresh only), org admin features.
