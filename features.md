# The-Tool (idea-app) — Site Map + Product Expansion Brief

For the owner's AI coding agent. Build only on the owner's go, in the
phase order at the end. Part 1 is the site map feature. Part 2 is the
owner's product PRD (2026-12-18), mapped against what the app already
has so nothing gets rebuilt twice.
Repo: `shahbzshah/idea-app`, branch `main`. Production:
https://tool.megahent.cv (Vercel, auto-deploys on push to `main`).

## What the owner wants

The picture he sent (2026-12-17 night) is a classic site map: Home at
the top, sections branching down level by level, every screen a small
card with an icon and a colour by section, connected by lines. He wants
The-Tool to produce that map for each idea it plans — so the boss sees
the whole app shape at a glance, and the coding agent receiving the
export pack gets the map with the docs.

Do NOT copy the poster's navy look. Match The-Tool's existing design
system (tokens in `src/app/globals.css`, Field Notes themes, Material
Symbols icons). No generic AI-looking UI, no decorative gradients, no
emoji as icons.

## The good news: the data already exists

No new AI call and no database migration for v1.

- `WORKFLOW` doc (`src/lib/constants.ts`, "User Flows & Navigation
  Map") already instructs the generator to include "a text-based
  navigation map showing how screens connect".
- `UI` doc ("UI Screens") already lists one entry per designed screen,
  plus feature/story coverage and gaps.
- Documents are stored per idea (`Document` model, `kind` + `content`)
  and already loaded on the Docs page (`src/app/docs/[ideaId]/page.tsx`)
  and in the export pack (`src/lib/export-pack.ts`).

## Build plan (v1, deterministic)

1. **Parser — `src/lib/sitemap.ts` (new, pure, testable)**
   - Input: the idea's `WORKFLOW` and `UI` document contents (either
     may be missing), plus the idea title and feature list as fallback.
   - Output: a tree — `{ id, name, type, children[] }` where `type` is
     one of `auth | main | detail | settings | commerce | content |
     admin | other`.
   - Parse the WORKFLOW navigation map first (indented lists / tree
     lines / `Parent → Child` lines — handle the shapes the generator
     actually produces; check a real generated WORKFLOW doc before
     finalising the parser). Merge in UI-doc screen headings that are
     not already in the tree, as children of Home. Dedupe by
     normalised name. Never invent screens that are in neither doc.
   - Fallback when neither doc exists: Home → one node per canonical
     feature, clearly labelled in the UI as "from feature list —
     generate WORKFLOW/UI docs for the real map".
   - Classify `type` by name keywords (login/register/password →
     auth; settings/profile/account → settings; cart/checkout/payment
     → commerce; etc.), default `main` at level 1, `detail` below.
   - Cap depth at 4 and total nodes at 60; if capped, say so in the UI
     ("showing first 60 screens") instead of silently truncating.

2. **Renderer — `src/components/SiteMap.tsx` (new)**
   - Pure SVG tree layout computed in code (tidy-tree: leaves get
     slots, parents centre over children). No new dependency — no
     d3, no react-flow.
   - Each node is a small card: Material Symbol icon by `type`, screen
     name, colour band by section/type from existing tokens (rust /
     teal / amber family already in the app — reuse, don't invent a
     rainbow). Connector lines in the hairline/ink token.
   - Phone-first: the map sits in a horizontally scrollable, pinch/
     button-zoomable viewport (simple scale state + buttons is
     enough). It must be usable on a phone, not just desktop.
   - Clicking a node shows its name, type, and parent path in a small
     detail line under the map (no modal needed for v1).
   - Empty state when there are no docs and no features: one line
     telling the user to generate the WORKFLOW doc first.

3. **Where it lives**
   - Docs page (`src/app/docs/[ideaId]/page.tsx`): a "Site Map" view
     alongside the document list (tab or toggle next to the docs —
     match the page's existing patterns, respect the auto-hide bars
     and the steps dock; do not regress the 2026-12-17 fixes).
   - It reads the documents the page already loads. No new API route
     needed if the contents are already on the client; if they are
     not, add the smallest read-only, user-scoped endpoint following
     the existing docs API patterns (ownership check on every query).

4. **Export pack**
   - In `src/lib/export-pack.ts`, add a deterministic `SITE_MAP.md`
     built by the same parser: an indented text tree plus a Mermaid
     `flowchart TD` block, so the receiving coding agent gets the
     structure in machine-readable form. No AI call. Mention it in
     the README contents (it will appear automatically via the file
     list — verify).
   - This is the bridge value: when the The-Tool → OpenCode task pack
     lands, the site map is already in every pack.

5. **Tests**
   - Add parser tests in the existing test style (see the current
     `test:*` scripts in `package.json`): nested list parsing,
     arrow-line parsing, UI-heading merge + dedupe, feature fallback,
     depth/node caps, type classification.
   - Wire into `package.json` as `test:sitemap` if that matches how
     the other suites are registered.

## Do not touch

- GitHub OAuth configuration, Resend/email, the auto-hide Interface
  toggles, auth/session code, rate limiting, CSP.
- The design system, palette, or layout beyond what this feature
  needs. This is an addition, not a redesign.
- No database migration. No new dependency. No new AI call in v1.
- Secrets never in code, commits, or logs.

## Acceptance checks (all must pass, with evidence)

- `npx tsc --noEmit` passes.
- `npx prisma generate && npx next build` passes — check the exit
  code directly; never pipe the build through `tail` in an `&&`
  chain. Do NOT run `prisma migrate deploy` locally.
- All existing suites pass: `test:security`, `test:password`,
  `test:engine`, `test:color`, `test:detector`, `test:worker`, plus
  the new sitemap tests.
- Live proof after deploy: open a refined idea with WORKFLOW/UI docs
  on tool.megahent.cv, Site Map view renders the tree from those docs;
  an idea without docs shows the feature-list fallback label; export
  pack contains `SITE_MAP.md` with the same tree. Confirm the Vercel
  deployment for the commit succeeded (GitHub commit status, context
  `Vercel`) before reporting done — a check within ~2 minutes of
  pushing may still hit the old build.
- Phone check: map scrolls/zooms on a narrow viewport, node names
  readable, nothing overlapped by the steps dock or top bar.

## Report format

Per item: what changed (files), evidence (test output / live check),
anything skipped and why. No "done" without proof. If the real
WORKFLOW docs turn out to have a navigation-map shape the parser
cannot handle deterministically, stop and report the exact shape
instead of guessing or adding an AI call.

---

# Part 2 — Product expansion PRD (owner-supplied, 2026-12-18)

The owner added this PRD to the site-map work. It describes The-Tool
growing into an AI app builder/refinement tool for **Web Apps and
Android APKs only**. Requirements, condensed faithfully:

1. **Home work showcase** — home page shows the logged-in user's work
   samples (generated / imported / completed projects) as cards with
   status tags, filterable by Web App vs Android APK.
2. **Git integration + unfinished-repo refinement** — user adds a Git
   token (PAT and/or OAuth; GitHub, GitLab, Bitbucket); tokens stored
   encrypted, never plaintext in logs/UI; tool lists repos, flags
   unfinished ones, imports one, AI-analyses what's missing/broken,
   refines and finishes it.
3. **Auto-Pilot trend engine + feed** — fetches booming app trends,
   computes a **% On-Demand** score per idea, auto-posts to an internal
   social-style feed; users like/comment/save/convert to project.
4. **Multi-stack recommendation engine** — not JS-only. Recommend the
   optimal stack per outcome/platform (React/Next/Node, Python
   Django/Flask/FastAPI, PHP/Laravel, Kotlin, Flutter/React Native…),
   with explicit manual override before generation/refinement; docs
   reflect the selected stack.
5. **Platform handling** — Web App, APK, iOS and desktop
6. **Non-functional** — tokens AES-256 at rest, TLS in transit; repo
   parsing / APK builds / AI refinement async via job queues; home and
   feed load < 2s; per-user audit log of imports, refinements, posts.
7. **Data model** (PRD §7) — User, GitConnection, Repository,
   ProjectHistorySample, StackConfig, AutoPilotTrend, FeedPost.
8. **KPIs** — repo completion rate, stack override vs acceptance rate,
   Auto-Pilot engagement, build success rate.

## Where each requirement stands today (verified 2026-12-17/18 audit)

Do not rebuild what exists. Extend it.

- **Home showcase — PARTLY EXISTS.** Dashboard already shows the
  user's projects, ideas, scans, recent projects; History lists runs.
  Missing vs PRD: status tags (Completed / In Progress / Imported),
  Web-vs-APK filter, preview cards. This is a UI extension of
  Dashboard/History, not a new page. Small.
- **Git integration — HALF EXISTS, NOT CONFIGURED.** Per-user GitHub
  OAuth is built but shows "GitHub OAuth is not configured yet" (admin
  configuration pending — owner-side, not code). Export pack can push
  to GitHub. Missing entirely: PAT entry, repo listing, unfinished
  detection, import, AI repo analysis/refinement. Token storage must
  reuse the existing encrypted-settings pattern
  (`src/lib/settings.ts`, AES-256-GCM) — never a new plaintext store.
  Medium-large; needs a migration (GitConnection/Repository models).
  Every user connects their own Git themselves. No admin connects Git for anybody, no shared token touches a user's repos.
PAT route is fully self-serve — user pastes their own token in their own Settings, zero admin involvement, and it must work even if OAuth is never configured.
OAuth: the only admin piece is registering the OAuth app itself. After that each user authorizes their own account; tokens per-user, encrypted, revocable by that user, invisible to admin and everyone else.
General rule written in: same standalone principle everywhere — own AI key, own data, own repos. If a feature needs an admin to act before a normal user can use it, that's a defect to report, not ship.
- **Auto-Pilot trends — ENGINE EXISTS, FEED DOESN'T.** Idea Engine
  already discovers trends from 15 sources with scores, verdicts, and
  Send to Refine; Hunter ranks Play Store opportunities with a
  watchlist. Missing vs PRD: a % On-Demand metric (derive from
  existing scores — define the formula, don't invent a second scoring
  system), the social feed surface, like/comment/save interactions,
  auto-posting. Note two sources currently fail (Indie Hackers 403,
  Hacker News timeout — see the 2026-12-17 fix brief). Feed is a new
  product surface with moderation/abuse questions; medium-large.
- **Multi-stack engine — PARTLY EXISTS.** Stack lock + tech decisions
  exist in Refine; export targets 9 tools; platform handling covers
  web and mobile. Missing: non-JS stacks (Python/PHP/Laravel/Kotlin/
  Flutter) in recommendations and doc generation, and a clear
  recommend → override step before generation. Docs generation prompts
  are the main work. Medium.
- 
- **APK compilation pipeline — DOES NOT EXIST, HEAVY.** Generating
  docs/exports for an APK app exists in spirit; compiling a real APK
  needs Android build runners (containerized, queued, signed). That is
  infrastructure with ongoing cost, not a feature toggle. Treat as its
  own phase with its own plan and cost check. Do not start it inside
  another phase.
- **Async jobs / audit log** — background job patterns exist (Engine
  runs, watchlist scans, design worker). Extend those patterns; audit
  log is a new table + write points. Small-medium.

## Phase order (build in this order, owner approves each phase)

1. **Site map** (Part 1 above). No migration, no AI call. Ready now.
2. **Quick wins from the PRD** — home showcase status tags + Web/APK
   filter; % On-Demand derived from existing Engine/Hunter scores;
   stack recommend/override step using existing stack lock. No new
   infra.
3. **Git import + refinement** — PAT + OAuth completion, repo list,
   unfinished detection, import into a project, AI gap analysis.
   Needs migration + encrypted token storage reuse.
4. **Auto-Pilot feed** — feed surface, auto-posts from Engine runs,
   like/comment/save/convert. Needs migration + abuse/rate-limit
   design.
5. **APK build pipeline** — separate plan, cost check first. Not
   before January money work unless the owner reorders.

## Decisions the owner must make before the relevant phase

- Web/APK-only: restrict planning too, or build output only? no do ios and desktop also (Phase 2/5)
- % On-Demand formula: derived from current scores — owner approves
  what the percentage means before it is shown to users. how is the app trending (Phase 2)
- Feed visibility: private per user, or shared across users?
  (Phase 4 — changes moderation scope completely.)
- APK builds: build runners cost money/compute — approve infra route
  before any code. (Phase 5)

## Same ground rules as Part 1

Design system untouched beyond need, no generic AI UI, secrets only
in encrypted settings/env, typecheck + build + all test suites green
with exit codes checked directly, Vercel deployment verified before
reporting done, evidence per item, nothing "done" without proof.
