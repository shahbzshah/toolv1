# Build Plan for Cline — GitHub-Only Login + Repo Export + Build Progress

Owner: Megah. Builder: Cline (not Kilo). Watcher/verifier: Ziggy.
Repo: shahbzshah/toolv1. Live: https://thetool.megahent.cv
Rule: one commit per task, update REPORTS.md after each task, push after each task.
Do not change UI look/palette/layout except where a task says so.
Standalone users always: every user connects their OWN GitHub; admin never holds a user's account/token.

## Goal (Megah's words)
1. Everyone logs in with GitHub only.
2. App connected to GitHub: export creates the repo with the doc pack, user copies repo link and clones.
3. The Tool shows progress of the app being built (from the repo).

## Current state (verified 2026-12-25)
- Auth today: email + password (bcrypt, src/lib/auth.ts, src/app/api/auth/login|register).
- GitHub connect + push already exist: src/app/api/github/auth|callback|status|disconnect|push, src/lib/github.ts (creates repo or updates existing, pushes export pack). Export UI: src/app/export/[ideaId]/page.tsx.
- Export pack already contains START_HERE.md + REPORTS.md (append-only, Phase 0) + TASKS doc + 18 docs.
- No build-progress view exists yet.

## Task 1 — GitHub-only login
- "Continue with GitHub" is the ONLY login/signup path on login + register pages. Remove email/password forms from UI.
- Reuse existing GitHub OAuth (src/app/api/github/auth + callback). Scopes: read:user, user:email, repo (repo needed for export push; request once at login so export never re-prompts).
- On callback: find-or-create user by GitHub id (store githubId, githubLogin, avatarUrl; email from GitHub if present). Session = existing session mechanism in src/lib/auth.ts.
- Existing email/password accounts: if GitHub email matches an existing user, link githubId to that user (keep their projects). Never create a duplicate account for same email.
- Store the user's GitHub token encrypted with existing settings encryption (same pattern as other stored keys). Never expose token to client, never log it.
- Keep email/password API routes working server-side for now (admin/recovery), UI hidden. Do not delete user data.
- Acceptance: fresh browser → only GitHub button → login → lands in app with own projects; logout → login again → same account/projects; existing Megah account keeps all projects after GitHub login.

## Task 2 — Export creates repo, copy + clone
- Verify/fix existing push flow end to end with the login token from Task 1 (no separate connect step if already logged in with GitHub).
- Export page: one button "Export to GitHub". Creates repo named from project slug (private by default, user can toggle public before push). If repo exists, update it (new commit), never duplicate repo.
- After push show: repo full URL (plain text), "Copy repo link" button, clone command `git clone <url>` with copy button.
- Pack contents unchanged: START_HERE.md first, REPORTS.md, TASKS, 18 docs, design screens. START_HERE tells builder agent: read order + update REPORTS.md + tick TASKS checkboxes + push after every phase.
- Acceptance: export a test project → repo created on user's GitHub with full pack → copy link works → clone works → re-export updates same repo, no second repo.

## Task 3 — Build progress in The Tool
- Project page shows Build Progress card when project has a linked repo (store repoFullName + repoUrl on project at export).
- Server endpoint GET /api/projects/[id]/build-progress: using user's GitHub token, fetch from repo: TASKS.md (or tasks doc) checkbox counts, REPORTS.md latest entries, latest commit (message + time). Cache 60s.
- Progress % = checked tasks / total tasks. Show: progress bar + %, phases done/total if phases parseable, last commit, last REPORTS entry summary, link to repo (full plain URL).
- Parse defensively: no TASKS/REPORTS yet → show "Waiting for builder — clone the repo and tell your agent to read START_HERE.md". GitHub unreachable → show last known + error note, never crash page.
- Builder contract (already in START_HERE/REPORTS): agent ticks TASKS checkboxes, appends REPORTS.md entry, commits + pushes after every phase. Progress only moves when builder pushes — state that in UI in one line.
- Acceptance: test repo with 3/10 tasks ticked + REPORTS entry → card shows 30%, last commit + report; tick more + push → refresh shows new % within cache window.

## Task 4 — Guardrails
- Token scope minimal, encrypted at rest, revocable: Settings shows GitHub connected as @login + Disconnect (revokes stored token; login then requires reconnect).
- Rate-limit progress endpoint; never poll GitHub from client directly.
- No secrets in export pack (existing rule), no AI name/key exposed in app UI.
- Acceptance: disconnect → export/progress ask to reconnect; reconnect restores.

## Order + verification
Tasks in order 1 → 2 → 3 → 4. After each: commit, REPORTS.md entry, push, note deploy state.
Ziggy live-tests after each task in Megah's Chrome: GitHub login, export test project + clone link, progress card % moving after a test push.
