# TheTool

Find underrated Play Store opportunities, refine them with AI, design them in
Stitch, document them into a full build pack, and export the pack to a zip or
straight to GitHub.

- **Canonical repo:** https://github.com/shahbzshah/idea-app
- **Live:** https://app-green-ten-35.vercel.app/
- **Stack:** Next.js 14 (App Router) + TypeScript + Tailwind CSS v4, Prisma +
  PostgreSQL, MegahAI (shared provider) + optional BYOK OpenAI-compatible
  endpoint, Vercel hosting.

## Pipeline

The pipeline is strict — each stage unlocks from the previous one:

```
Hunter → Refine → Design → Docs → Export
```

1. **Hunter** — scan the Play Store by keyword and rank real apps by
   opportunity score (rating, installs, competition gap with gap² weighting
   so hidden gems beat giants). Each opportunity shows a modelled
   **Est. revenue** (paid price × min installs — lifetime gross from paid
   downloads, never monthly, never net). Idea Radar surfaces trending
   Hacker News stories with one-tap AI deep-dives and one-tap Play Store
   scans. A daily watchlist cron scans 12 keywords every morning.
   The opportunity page also has a **Review panel** (Idea Room): five
   specialist agents (Market & rivals, Real user voice, Monetisation, Build
   feasibility, Risk & positioning) review the idea with live sources (web
   search, Play Store apps + reviews, HN) plus the evidence packet, then a
   lead merges them into a recommended feature plan (add / cut / keep,
   evidence-cited), named disagreements and open questions for the founder.
   Runs on demand only, quota-gated, cached (`OpportunityReview` on Hunter
   opportunities; the same panel runs for Idea Engine items from the Ideas
   inbox "Team review" button → `/engine/[id]`, cached in `EngineReview`),
   streamed live to the agent strip. **Founder answers (Phase 3):** each
   "Questions for you" has an inline answer box — submitting answers folds
   them into the plan with one lead re-plan call (specialists' evidence and
   sources kept), records "What changed in this revision", clears the
   answered questions (new follow-ups may appear) and stores the result as
   the next revision (row per revision = history).
2. **Refine** — chat with AI to sharpen an idea into a Living Idea
   Specification (problem, audience, features, monetisation, open
   questions). The spec updates live from the conversation; the pitch is
   editable in place.
3. **Design** — generate a Stitch prompt from the refined idea (audience,
   monetisation, every feature, locked stack, and a deterministic palette
   from the anchor-corpus engine), auto-generate screens or upload Stitch
   exports as versions, preview them in a sandboxed viewer, and run the
   feature coverage audit + design review with AI. Copy-fixes and
   send-fixes-to-Stitch close the loop: “Send fixes to Stitch” (Design Lint,
   Feature Coverage Audit, Synthesis Scorecard) **edits the existing Stitch
   screens in place** (`edit_screens` with every screen selected, prompt =
   the fixes only). `edit_screens` gets ONE screen per distinct title (canvas
   order), so duplicate copies left by older runs are neither re-edited nor
   turned into more revisions. Stitch's API returns the edited screens as new
   revision screens without swapping them onto the project canvas, so the app
   retargets the canvas (`screenInstances`) at those revisions — same
   instances, same positions, edited content — and collapses duplicate
   canvas entries onto the first instance of each screen (12 visible copies
   for 7 design screens become 7); it never generates new screens; only the
   first “Send to Stitch” creates the design. The retarget is verified on a
   fresh canvas re-read (planned instance count + planned revision-pointed
   instances): when it doesn't stick, the edited revisions are imported
   directly and the page says Stitch still shows the older screens.
   Screens are stored whole (no 60k slice), and every sync/import merges per
   filename — an incoming Stitch screen replaces the local row only when it
   lints at least as well, or the local row is an incomplete legacy slice —
   so a better local screen is never written back to the older Stitch
   version (“Check if applied” reports how many local screens it kept). A
   Stitch project that can't
   be read with the current API key (another Stitch account / deleted) is
   handled explicitly: a base “Send to Stitch (auto)” run clears the dead link
   and creates one fresh project, Send fixes answers with relink guidance
   (never a new project), the **Unlink** control detaches a bad link, and
   regenerating the prompt resets the link + idempotency state.
4. **Docs** — generate **19 document kinds** (Refined Brief, PRD, BRD,
   Technical Spec, User Stories, Workflow, Database Schema, API Spec,
   Design System, UI Inventory, Folder Structure, Rules, Architecture,
   Tasks, Decisions Log, Voice Spec, Sync Spec, Master Prompt, Build
   Guide). Technical decisions are locked once (database, frontend,
   backend, auth, speech, sync, hosting) and injected into every doc
   prompt; a deterministic consistency audit flags docs that disagree
   with the lock, with **Fix** buttons on the Docs and Export pages that
   regenerate the disagreeing docs. Any doc can also be viewed, edited
   and saved by hand from the Docs page.
5. **Export** — download the full build pack as a zip (all docs + `.env.example`
   + `.gitignore` + a vendored agent-skills bundle), share a public
   read-only link (expires after 30 days, owner-revocable), or **push the
   pack to GitHub as a repo** in one commit. Each user connects their own
   GitHub account from the Export page; tokens are stored encrypted per user
   and never shared between accounts.

## Platform switch

Every project has a platform: **Android + iOS native** (React Native +
Expo) or **Web application** (Next.js). Switching flips the locked stack
and the frontend/hosting decisions; designs and docs stay but should be
regenerated, and the consistency audit flags docs naming the wrong
platform's framework.

## AI

- **Default provider:** MegahAI (`https://api.megahent.cv/v1`, override
  with `MEGAHAI_BASE_URL`) using the unified key in **Settings → MegahAI API
  Key** (`MEGAHAI_API_KEY`). The shared key is only used while **Settings →
  System vault → Shared AI key mode** is `on`; when it is `off` (default) each
  account must save its own key under `/account`.
- **Model:** set in **Settings → MegahAI Model** (`MEGAHAI_MODEL`). Empty
  defaults to `auto`; `auto:code` and other MegahAI models can be set there.
  `VISION_MODEL` overrides the model used for uploaded images/video frames.
- **Workspace OpenAI-compatible provider:** **Settings → System vault → AI**
  also takes `OPENAI_COMPAT_BASE_URL` (e.g. `https://openrouter.ai/api/v1`),
  `OPENAI_COMPAT_API_KEY`, `OPENAI_COMPAT_MODEL` and `OPENAI_COMPAT_MODELS`
  (comma-separated extra model ids for the Home model picker). Once its key
  is saved, every Shared-AI-key call and the Home model picker use this
  endpoint + model instead of MegahAI — add a new model by typing its id.
  Remove the key to fall back to MegahAI.
- **BYOK:** any signed-in user can configure their own OpenAI-compatible
  endpoint, key and model under **My AI** (`/account`). BYOK calls use that
  provider and don't count against shared-key caps or the email-verification
  gate.
- **Quota:** 200 AI calls per user per 24 hours on the shared key, plus a
  global daily ceiling across shared-key users (`GLOBAL_AI_DAILY_CAP`,
  default 2000; BYOK volume excluded).
- **Keys:** Settings values are AES-256-GCM encrypted in the database and
  **win over env vars**; env vars are the fallback.

## Auth & accounts

- Email + password signup. New accounts must click the emailed verification
  link before AI routes work (`POST /api/auth/verify-email`; the link is a
  24-hour purpose-bound signed token, not a session). Resend from **My AI**
  or `POST /api/auth/verify-email/send`.
- Sessions are 7-day JWTs (24 hours for admins) signed with `AUTH_SECRET`.
  Password change/reset bumps `User.sessionVersion`, invalidating every
  existing session.
- Data is owner-scoped: an account only sees its own ideas, projects and
  packs. Share links are public read-only, expire after 30 days, record
  `lastViewedAt`, and can be revoked by the owner.
- Admin access comes from the DB `User.isAdmin` flag: the first account created
  on a fresh/wipe database becomes admin automatically. An optional
  `ADMIN_EMAIL` env var grants owner-email admin too (no hardcoded default).
  Admin Settings tabs (Overview, Users, Projects, System vault, Diagnostics)
  are shown only to admins.
- AI error replies name the provider HTTP status and the model tried, and
  are never saved to chat history.
- Durable per-IP rate limits live in Postgres (`RateLimitBucket`): auth
  routes 5/min, signup 5 per 15 min, expensive AI/Stitch/upload routes 30/min.
  The platform IP headers (`x-vercel-forwarded-for` / `x-real-ip`) are
  preferred over client-supplied `x-forwarded-for`.

## Dev login bypass

Local development only — **ignored in production** (`NODE_ENV=production`
always requires a real session). In development, set **Settings → Dev login
bypass until** (or `DEV_NO_AUTH_UNTIL`) to a future ISO date; signed-out
visitors use the app as the owner until then. Settings, GitHub, share-link
creation, verification/reset emails and watchlist keyword writes still need
a real session. The database value is cached for 60 seconds.

## Quickstart

```bash
npm install
# Required env (or set keys in Settings after first run):
#   DATABASE_URL=postgresql://...   # Postgres — the schema provider is PostgreSQL
#   MEGAHAI_API_KEY=...             # powers shared AI
#   AUTH_SECRET=...                 # required in production; dev can fall back to a DB row
# Optional:
#   MEGAHAI_MODEL=auto              # or auto:code / another MegahAI model
#   VISION_MODEL=...
#   RESEND_API_KEY=...              # required to email verification/reset links
#   NEXT_PUBLIC_APP_URL=...         # base URL for emailed links
#   ADMIN_EMAIL=...                 # optional owner-email admin override (no default)
npx prisma generate
npx prisma migrate deploy
npm run dev        # or `npm run dev:keep` (watchdog; restarts `next dev` on exit)
```

Open http://localhost:3000 — register an account to start (the first account
becomes admin). Requires Node 20+ and a reachable PostgreSQL database; there
is no SQLite fallback.

## Deployment

- **Vercel** project `app-green-ten-35`, auto-deploys from this repo's `main`.
- Build command (`package.json`):
  `prisma generate && node scripts/deploy-migrate.mjs && node scripts/mark-admin-verified.mjs && next build`
- `scripts/deploy-migrate.mjs` guards against UTF-8 BOM migration files, safely
  marks known additive/idempotent failed migrations rolled-back (Prisma P3009
  recovery, no data deletion), then runs `prisma migrate deploy`.
- `scripts/mark-admin-verified.mjs` marks the earliest/sole admin account's
  `User.emailVerifiedAt` once in production (AppSetting marker
  `ADMIN_EMAIL_VERIFIED_2026_12_25`, no email printed) and writes non-PII
  `public/admin-verify-proof.json`.
- Admin access is the DB `User.isAdmin` flag plus the optional `ADMIN_EMAIL`
  env var. The first account created on a fresh database becomes admin
  automatically via `/api/auth/register`. GitHub login preserves/promotes admin
  (DB flag or `ADMIN_EMAIL` only). No personal emails are hardcoded in code.
- **Set `AUTH_SECRET` before deploying** — the production server refuses to
  start without it. Use the current `APP_SECRET` DB row value so existing
  sessions and encrypted settings keep working, then delete the `APP_SECRET`
  row.
- **Existing databases (pre-migration):** the repo previously used
  `prisma db push`; mark the baseline once before the first
  `migrate deploy`:

  ```bash
  npx prisma migrate resolve --applied 20261214120000_baseline
  npx prisma migrate deploy
  ```

  Fresh databases just run `npx prisma migrate deploy`.
- **Email:** add `RESEND_API_KEY` (and `RESEND_FROM`) in Settings/env so
  verification and password-reset emails send; existing users were
  grandfathered as verified, new signups need the email to unlock AI.
- **GitHub:** the old shared `GITHUB_TOKEN` setting is gone. Configure the
  OAuth App (Settings → GitHub) and each user reconnects from the Export
  page; tokens live in `GitHubConnection` per user.
- **CI:** `.github/workflows/ci.yml` runs typecheck, security/palette/worker/
  detector tests, `npm run build` against a fresh Postgres service (which
  also proves migrations apply from empty), and an advisory `npm audit`.
- Deploy status is checked via the GitHub commit-status API — the Vercel
  API returns 403 from this environment.

## Daily watchlist

The cron `thetool-daily-watchlist-scan` fires daily at ~06:51 EAT and
calls `POST /api/hunter/watchlist`, authenticated only by the body-bound
Ed25519 request signature (public key in Settings → Cron Public Key). The
legacy `CRON_SECRET` bearer path was removed. It stays silent on success.
Keywords are editable in Settings (admin only).

## Project structure

- `src/app/` — Next.js App Router pages + API routes
- `src/middleware.ts` — page auth + nonce-based CSP for the app shell
- `src/lib/` — the moving parts:
  - `ai.ts` (MegahAI + BYOK adapter), `ai-quota.ts` (verification gate,
    per-user + global caps), `user-ai.ts` (BYOK config), `settings.ts`
    (encrypted Settings store), `auth.ts` (sessions, session versioning,
    email verification tokens)
  - `url-safety.ts` (SSRF guard shared by intake and AI-test routes),
    `rate-limit.ts` (Postgres rate limiter), `cron-auth.ts` (body-bound
    Ed25519 cron auth)
  - `github.ts` + `github-connection.ts` (GitHub API + per-user OAuth token),
    `export-pack.ts`, `share` handling under `src/app/share`
  - `docgen.ts` (doc prompts + generation), `decisions.ts` (locked
    decisions + detection), `consistency.ts` (audit), `platforms.ts`
  - `preview-html.ts` + `src/app/api/preview/[id]/route.ts` (sandboxed
    Stitch preview HTML with its own CSP)
  - `palette-engine.ts` + `src/lib/color-anchors.json` (deterministic
    palette engine; source in `scripts/color/`)
  - `hunter/` (Play Store scraper, scoring, revenue estimate, trends,
    watchlist), `intake/` (upload-to-idea front door), `stitch.ts`
- `src/components/` — UI components (`StackLockPanel`, `DecisionsPanel`, …)
- `prisma/` — schema, migrations, manual backfill script
- `scripts/` — regression tests + tooling:
  - `security-test.mjs` (`npm run test:security`) — URL/SSRF guard
  - `color-test.mjs` (`npm run test:color`) — palette engine
  - `worker-test.mjs` (`npm run test:worker`) — design worker
  - `detector-test.mjs` (`npm run test:detector`) — decision detector
  - `keep-dev.mjs` (`npm run dev:keep`) — dev server watchdog
  - `share-ai-key.mjs` (`npm run share:key`; add `-- --from you@x.com`,
    `--dry-run`, `--off`) — copies one account's saved BYOK key into the
    app-wide `MEGAHAI_API_KEY` setting and sets `AI_SHARED_KEY_MODE=on` so
    every account gets the AI steps; `--off` returns to per-user keys
  - `palette-lab.mjs`, `calibrate.mjs` — palette proof sheet / calibration
- `docs/PRD-autonomous.md` — product draft for the deferred autonomous
  bridge/OpenClaw work; no orchestrator code ships here yet.

## Gotchas

- **`middleware.ts` lives in `src/`** (with the App Router) and runs page
  auth + the per-request nonce CSP. API rate limiting is **not** in
  middleware (Prisma can't run in the edge runtime); it lives in
  `src/lib/rate-limit.ts` and is invoked by `requireUser` and the public
  auth routes.
- **Preview HTML has its own CSP.** `/api/preview/[id]` allows Tailwind CDN
  and inline scripts for third-party Stitch exports and is skipped by the
  app CSP middleware; app pages drop script `'unsafe-inline'` and the
  Tailwind CDN, using a per-request nonce (`layout.tsx` reads `x-nonce` for
  its inline scripts). Keep preview iframes `sandbox="allow-scripts"` without
  `allow-same-origin`.
- **Settings are global** per key, except per-user data: GitHub tokens
  (`GitHubConnection`) and AI provider config (`UserAiConfig`) are scoped to
  each account.
- **`next build` while `next dev` is running corrupts `.next` and can kill
  in-flight requests** — stop the dev server/watchdog before building.
- **Prisma engine DLL locks** — stop dev before `prisma migrate deploy`,
  `prisma db push` or `prisma generate`.
- **App secret:** production needs `AUTH_SECRET` in env; the dev-only DB
  fallback is never used in production.
- **Doc generation is slow on big docs** — the UI doc can exceed the
  default 120 s AI timeout; generation uses a 240 s timeout with one
  automatic retry.
- **Design-page AI checks read the selected Stitch version only**, up to
  4000 visible characters per screen — older versions are ignored.
- The live build's database sleeps after inactivity; the first request
  after a pause can be slow.
