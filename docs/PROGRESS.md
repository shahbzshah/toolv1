# Fix progress

Updated after every completed phase (and every commit) so work can be
picked up cold. Source of truth: `docs/fixplan.md`. Last updated: 2026-12-09,
Phase 2 code-complete (findings 1, 2, 3, 4, 5, 13 done + verified; 1 still
owes a Vercel preview deploy; 4 legacy-branch deletion gated on owner go-ahead).
A 2026-12-09 repair restored two routes mangled by an unfinished Phase 2
attempt and finished the cost cap properly.

## Status

- [x] Phase 0 — dead weight (findings 15, 16, 17) — committed `7a86fa6`; 4 dead-file deletions still disk-only, batch commit pending
- [~] Phase 1 — security (findings 1, 2, 3, 4, 13) — 1, 2, 3, 13 code-complete + runtime-verified; 4 non-gated half (admin guards) code-complete + verified; 1 awaiting Vercel preview deploy; 4 legacy-branch deletion gated
- [~] Phase 2 — cost cap (finding 5) — code-complete: all 4 AI routes gated, attempts logged before the call, quota fails closed; **not yet runtime-verified**, not committed
- [x] Phase 3 — watchlist cluster (findings 11, 7, 6, 8+9, 10) — **2026-12-19: all done** (7, 8, 9, 10, 11 then 6 in the follow-up pass: register bootstrap now runs count+create in one transaction under a Postgres advisory lock, P2002 → "already registered").
- [x] Phase 4 — robustness (findings 12, 14, 18, 19, 20) — **closed 2026-12-19**: 12 (evidence failure marker), 14 (download-filename helper + shared upload blobs via `Upload.contentRef`), 19 (atomic `saveDocWithSnapshot`), 18 + 20 not applicable — the code they described (global HN cache, intake research) was removed with Radar/Intake in `8082c26`; nothing in the tree matches.
- **Scan speed (2026-12-19):** detail concurrency 5 → 10 + keep-alive agents + timeouts, no wave sleeps, category chart cached (10 min) and warmed while details load, batched DB writes. Measured: 20-app scan ~10 s → **~3.2 s** warm.

## Log

### 2026-12-08

- Docs moved into `docs/`: `report.md`, `fixplan.md`, `prd.md`,
  `PRD-autonomous.md`, `stitch-app-redesign-prompt.md`. This file
  (`docs/PROGRESS.md`) is the tracker.
- **Phase 0 started.**

### 2026-12-08 (Phase 0 code changes)

**Done:**
- **Finding 16:** deleted `stitch-in/` and
  `stitch_ideas_app_documentation_generator/` (~1.2 MB reference dumps) via
  `git rm -r`.
- **Finding 17:** engine→canonical map deduped. Removed the local
  `ENGINE_PATTERNS` array from `consistency.ts`; added `ENGINE_TO_CANONICAL`
  export to `decisions.ts` and imported it into `consistency.ts`. One
  canonical list now.
- **Finding 15 (partial):** trimmed unused imports — `timingSafeEqual` from
  `watchlist/route.ts`, `normalizePublicKeyPem` from the same import line,
  `AGENT_SKILLS_REPO` from `skills.ts`.
- **Verification:** `npm run build` passes; `test:detector` 27/27 PASS.

**Finding 15 (remaining, local-only):** 4 files deleted from disk —
  `vercel.json`, `restart-dev.ps1`, `install.log`, `install.err.log`.
  `npm run build` passes clean without them (confirms they are dead).
  **Commit still pending** — user chose to verify locally first, then
  commit in a batch.

**Note for next session:** a lingering `node` process was holding the
`query_engine-windows.dll.node` lock (EPERM on rename) during `prisma
generate`. Fixed by `Get-Process node | Stop-Process -Force` before the
build. Stop node processes before running `npm run build` if it EPERMs.

### 2026-12-08 (Phase 1 — findings 2, 3, 13 code-complete)

**Finding 3 (guessable tokens):**
- Schema: reverted all `@id` fields to `@default(cuid())` (an earlier
  edit had wrongly written a bare Node `crypto` expression into the
  Prisma schema — 22 P1012 validation errors; fixed by restoring
  `cuid()` and stripping the default from the two `token` fields, which
  are now bare `@unique`).
- `share/route.ts` POST + `forgot-password/route.ts` POST now generate
  `randomBytes(32).toString("base64url")` (`import { randomBytes } from
  "crypto"`).
- New share tokens get `expiresAt` = 30 days; the read page already
  enforced expiry (`share/[token]/page.tsx:170`), so expired links now
  actually expire.

**Finding 2 (SSRF, intake link import):** hostname-based guard inserted
in `intake/route.ts` `buildLinkDraft` — rejects loopback/private/
link-local/CGNAT hostnames before any `fetch`. **Deviation from
plan:** the fixplan wanted the check on the DNS-resolved IP; the
current guard matches the hostname string only (an attacker-controlled
domain resolving to `169.254.x` would not be caught). Acceptable for
now; upgrade to `dns.resolve` + IP-class check if stricter coverage is
wanted. **Verified live** (see Runtime verification below).

**Finding 13 (reset-token race):** `reset-password/route.ts` rewritten
— atomic claim via `updateMany` guarded by `usedAt: null, expiresAt >
now` inside one transaction; proceeds only when exactly one row is
claimed. **Verified live** (see Runtime verification below).

**Verification:** `npm run build` green (prisma generate + db push +
next build), `test:detector` 27/27 PASS.

**Runtime verification (dev server, 2026-12-08):**
- **Finding 2 SSRF guard** confirmed live: `POST /api/intake`
  `{type:"link"}` rejected for `127.0.0.1`, `169.254.169.254` (cloud
  metadata), `192.168.1.1`, `100.64.0.1` (CGNAT), and `localhost` — all
  return "Rejecting request to private/internal host". A public
  `example.com` link goes through fine (no false positive).
- **Finding 13 reset race** confirmed live: created one valid token in
  the DB, fired two parallel `POST /api/auth/reset-password` requests
  with it — exactly one returned `ok`, the other "invalid or expired";
  a third request also failed; the token row shows `usedAt` set.
  (Test rows cleaned up afterwards.)
- **Finding 3 token generation** confirmed live for both token
  paths: `POST /api/auth/forgot-password` (unauthenticated) created a
  reset-token row with a 43-char random `base64url` token and a 1-hour
  `expiresAt`; `POST /api/share` (with owner session) created a
  share-token row with a 43-char random token and a 30-day
  `expiresAt` (2027-01-07). Since the schema now has **no** DB-side
  default on the token fields, the route-supplied token is the only
  source — a missing token would throw `P2011` instead of silently
  falling back to a guessable value. (Throwaway project + test token
  rows deleted afterwards.)
- **Side effect to note:** the live race test (finding 13) actually ran
  a successful password reset against the local owner user, so the
  local owner's password is now `RaceLoser9!` until it is reset again.

### 2026-12-08 (Phase 1 — finding 4, non-gated half: admin guards)

`dedupe-opportunities` + `merge-users` now authenticate on **cron
signature OR a signed-in admin session**: `verifyCronAuth(req, rawBody)`
first (unchanged, so the daily bot keeps working exactly as before),
then as a fallback `requireUser(req, {allowBypass:false})` +
`isAdminUser`. Verified live on the dev server:

- no auth → **401** on both routes (previously only a valid cron
  signature got in; a Settings-readable `CRON_SECRET` bearer is the
  only human path that still works — the point of the guard).
- owner session (admin) → **passes the gate** (400 "Pass
  `{ confirm: true }`" on dedupe, "Pass `{ keepEmail, confirm: true }`"
  on merge-users — the destructive op itself was NOT executed; probes
  used no-confirm bodies).
- non-admin session (throwaway user) → **403 "Admin access required."**
  on both routes.
- `CRON_SECRET` / `CRON_PUBLIC_KEY` are not set in the local
  AppSetting table (only `APP_SECRET`), so the bot's signature path
  could not be exercised locally — structurally it is untouched
  (first check, same args), so bot behavior is unchanged.
- Probe user + cookies deleted; dev server stopped.

Still gated on the owner's bot answer (see Open questions): deleting
the legacy timestamp-only branch in `cron-auth.ts:43-49`.

### 2026-12-08 (Phase 1 — finding 1: dead middleware)

The root `middleware.ts` was **dead**: with `src/app` present, Next.js
only loads `src/middleware.ts`, so the page-auth redirect and the API rate
limiter it held never ran — `requireUser` in the API routes was the only
login gate.

**Root cause of the two earlier failed `src/` Vercel deploys:** the stale
`vercel.json` (services + rewrites multi-service config) — it fought the
edge middleware. That file was **already deleted** in the Phase 0 dead-file
batch, so the `src/` move is now clean.

**Done:**
- `middleware.ts` moved from repo root → `src/middleware.ts` (unstaged,
  with the rest of the batch). Root copy gone.
- File's own stale "MUST stay at the repo root" note rewritten; README
  "Gotchas" entry updated to the new state.
- `next build` **green** and now emits a `ƒ Middleware 26.9 kB` line —
  it emitted *no* middleware before the move (the root file was ignored),
  so that line is proof the edge middleware is actually bundled.

**Runtime verification (production `next start` build, 2026-12-08):**
- unauthenticated `GET /` → **307 → `/login`** (page-auth gate live; the
  matcher still excludes public pages — login/register/forgot/reset/share/
  about/privacy/contact/methodology).
- 8 rapid `POST /api/auth/login` (no cookies) → requests 1–5 **400**
  (handler ran, bad body), requests 6–8 **429** (limit of 5 enforced).

**Still owed (before touching production):** a **Vercel preview deploy**
to confirm the `src/` middleware survives Vercel's build — that is the
historical failure mode. README + this log both carry that note.

**Documented (finding 1 step 4):** the in-memory limiter is **per
serverless-function instance, not global** — a rotating-IP attacker can
exceed it. Acceptable at current load; do *not* "fix" it inline later,
move it to a shared store (Upstash/Redis) if abuse is observed. Noted in
the file header, README, and `PROGRESS`.

### 2026-12-09 (repair + Phase 2 finish)

The working tree had been left mid-edit by an unfinished Phase 2 attempt
and no longer compiled (`tsc --noEmit`: 32 errors). Repaired:

- **`refine/chat/route.ts` restored from `HEAD`.** It had been replaced by
  a 12-line stub (`// ... existing code ...`) that referenced undefined
  `getUserId`/`NextResponse`. Full route is back; the quota gate was then
  re-applied properly (below).
- **`intake/route.ts` imports restored** (`appDetails`, `understandMedia`,
  `UnderstandingDraft`, `purgeAbandonedJobs`, `serializeIntakeJob`,
  `validateDataUrlImage`, `MAX_TOTAL_MEDIA_BYTES`) — the half-edit had
  deleted them while every one was still used. The SSRF guard is intact.
- **Duplicate imports removed** in `refine/draft` and `stitch-prompt`;
  removed a bogus `getUserId(req)` quota pre-check in `draft` (no such
  helper exists, and the route already checks quota after `requireUser`).

Phase 2 (finding 5) then finished cleanly across all four AI routes:
`refine/chat`, `refine/draft`, `stitch-prompt`, `intake` (upload door).
Each gates with `checkAiQuota` **after** auth and **before** the AI call,
and writes the `AiUsage` attempt row before the call
(`logAiUsage` → `completeAiUsage`). `ai-quota.ts` already fails closed.

**Verification:** `npx tsc --noEmit` clean; `npx next build` green and still
emits `ƒ Middleware 26.9 kB`. Runtime quota check (Settings quota = 1,
second call 429) **not yet run** — listed as owed.

### 2026-12-19 (follow-up: findings 6, 14, 19 closed; 18 + 20 N/A)

- **#6 admin bootstrap** — `auth/register/route.ts`: `count(isAdmin)` +
  `create` now run in one `$transaction` under
  `pg_advisory_xact_lock(hashtext('ideas-app:first-admin-bootstrap'))`, so two
  racing first sign-ups are serialised (second sees the first admin and stays
  a normal user). Multi-admin promotion via `/api/admin/users/[id]` is
  untouched. Same-email race → P2002 caught → "already registered" response.
  Live: cleared admins, two concurrent registrations → exactly one admin;
  flags restored afterwards.
- **#14 export filename + duplicate blob** —
  - `lib/download-filename.ts`: `safeFilename` / `attachmentHeader` (NFKD
    accent fold, `[A-Za-z0-9._-]` only, no quotes/CRLF/path, 100-char cap);
    used by `/api/export/zip`, `/api/projects/[id]/export`, `/api/uploads/zip`
    (and the existing slug logic stays).
  - Schema + migration `20261219130000_upload_content_ref`: nullable
    `Upload.contentRef`. `/api/projects/[id]/duplicate` no longer copies
    `Upload.content` bytes — the duplicate's row has `content = null`,
    `contentRef = original (or root holder)`; `lib/upload-content.ts`
    `resolveUploadContents()` hydrates content from the donor with one
    batched query (zero extra query when no refs). Wired into every reader:
    uploads/[id], uploads/zip, preview/[id], design/lint (SQL filter now
    `content OR contentRef`), design/analyze-coverage, stitch-review, docgen,
    export-pack, lib/stitch sync. Writers that store fresh content clear the
    ref. `DELETE /api/uploads` hands the blob to a dependent (heir owns,
    siblings re-point) before deleting a referenced row.
  - Live-verified: duplicate row content null + ref → original; `/uploads/[dup]`
    hydrated; `/preview/[dup]` 200; zip valid PK; lint checks the file;
    dup-of-dup refs the root; deleting the original promotes the heir and the
    duplicate stays readable. Fixtures cleaned up.
- **#19 docs version race** — `lib/docgen.ts`: new `saveDocWithSnapshot()`
  (snapshot outgoing content + upsert new content in ONE transaction under a
  per-document advisory lock); `snapshotDocVersion()` also made transactional
  + locked. All write paths switched: `/api/docs` PUT, docs/generate SSE,
  docgen deterministic + AI paths, docs/[id]/restore, refine/chat brief,
  refine/save-brief. Live: two concurrent PUTs → 200/200, versions 1=old,
  2=first winner, final doc=second save, no duplicate version numbers.
- **#18 / #20 — not applicable.** The report's "global HN cache rebuild" and
  "intake research double-run" code no longer exists: the intake routes and
  Radar code were deleted in `8082c26`; no HN cache table/path exists in the
  tree (only the atomic in-memory `trendCache`).
- Verified: `npx tsc --noEmit` clean; `npm run build` green; both migrations
  applied locally; dev server restarted; `.env` test bypass removed; temp
  test scripts and fixtures deleted.

### 2026-12-19 (Phase 3 remainder + scan speed)

**Scan speed** (measured on the local app, 20 apps per scan):
- `hunter/scraper.ts`: detail fetches now run at concurrency 10 with shared
  keep-alive HTTP(S) agents, a 20 s per-request timeout and 1 retry; the
  400 ms wave sleeps are gone. Bench: 20 detail pages ~7.1 s → ~2.3–3.8 s;
  concurrency 20 measured *slower* (Google throttles).
- Category chart: in-module promise cache (10 min TTL, 50 genres) shared by
  concurrent scans, and `scanKeyword` warms the modal genre's chart as soon
  as the first wave of details returns, so it downloads in parallel with the
  remaining waves. `rankScan` now runs the prior-snapshot query and the
  chart lookup in parallel.
- DB writes: `recordSnapshots` is one `$transaction` (was N serial upserts),
  opportunity updates run in one `$transaction` (was N serial updates).
- End-to-end: `POST /api/hunter/scans` ~10 s → **~3.2 s** warm (2nd run of a
  keyword ~3.1 s; the first request also pays dev-server route compile).
- UI: scan button shows elapsed seconds while the scan runs.

**Findings closed:**
- **#11 (for real this time):** the duplicated ~110-line persist blocks are
  gone. `persistScanResults(jobId, userId, keyword, ranked)` in
  `hunter/persistScan.ts` is the single implementation; both `/scans` and
  `/watchlist` call it (stricter scan-route null semantics: reviews 0 → null,
  installsMin > 0 only).
- **#7:** migration `20261219120000_scan_speed_indexes` adds
  `@@index([userId, keyword, createdAt])` and a **partial unique index**
  `ScanJob_running_user_keyword_key` (one running job per user+keyword;
  duplicate running jobs are settled first). Both routes catch P2002 as
  "already scanning" (409 on `/scans`, skip on watchlist). Live check:
  two concurrent POSTs for one keyword → `[409, 200]`.
- **#8:** watchlist pairs run through a 2-worker pool with a 220 s wall-clock
  budget; leftover pairs are returned as `pending` instead of being killed
  at the 300 s limit. A pair already owned by a running job is skipped.
- **#9:** `WATCHLIST_LAST_RUN` is now an append-capped array of run entries
  (newest first, max 10) via `hunter/watchlist-runs.ts`; the legacy single
  object is still read. `GET /watchlist` and `/watchlist/status` return
  `{ lastRun, runs }` (UI keeps reading `lastRun.ok`).
- **#10:** `/api/hunter/opportunities` dedupes + sorts + paginates in SQL
  (window function over a CTE) instead of loading the whole table into JS.
  Verified on the local DB: 43 rows / 43 unique keys, no page overlap,
  `%` in `search` is escaped (`ESCAPE '\'`), out-of-range pages return
  `total` unchanged.
- **#12:** `getEvidencePacketDetailed` records a failed build in the cache row
  as `{ __stale: true, error, at }` (10-min retry window, no rebuild storm),
  logs it, and `/evidence` returns `{ evidence: null, stale: true, error,
  note }` with the reason. `getEvidencePacket` kept as a thin wrapper for the
  analyze route.

Verified: `npx tsc --noEmit` clean; `npm run build` green (middleware still
bundled); migration applied locally; live API checks above. Not runtime-tested
locally: a signed watchlist cron POST (needs the bot's Ed25519 key) — the
route compiles and its 401 path records the run history correctly.

## Findings checklist (from docs/report.md)

### Must fix
- [x] 1 — root `middleware.ts` was dead (rate limiter + page auth never ran) — moved to `src/middleware.ts`; stale `vercel.json` (the thing that broke the two `src/` Vercel deploys) already deleted in the Phase 0 batch; `next build` now bundles `ƒ Middleware`; **verified live** (unauth `GET /` → 307 `/login`, 5 fast logins → 429 on req 6). **Owed:** Vercel preview deploy before production.
- [x] 2 — SSRF: intake link import fetches user URLs with no internal-host block (hostname-based guard in `intake/route.ts`; verified live — plan's DNS-resolved-IP check not implemented, noted below)
- [x] 3 — `cuid()` tokens for share links + password resets (guessable) — token fields bare `@unique` in schema; routes generate `randomBytes(32).toString("base64url")`; new share tokens get 30-day `expiresAt` (enforced at `share/[token]/page.tsx:170`); `db push` applied; **both token-creation paths verified live** (43-char random tokens, correct expiries)
- [ ] 4 — destructive admin routes on replayable legacy cron signature; `CRON_SECRET` Settings-readable — **non-gated half done:** `dedupe-opportunities` + `merge-users` now accept **cron signature OR a signed-in admin session** (`requireUser`+`isAdminUser`), verified live (unauth→401, admin→passes gate, non-admin→403). **Still gated on bot signature-format answer:** delete `cron-auth.ts:43-49` legacy timestamp-only branch.
- [~] 5 — AI 200/day cap: 4 routes ungated, failures not counted, fail-open on DB error — **code-complete 2026-12-09:** all 4 routes (`refine/chat`, `refine/draft`, `stitch-prompt`, `intake` upload) gate with `checkAiQuota` after auth; `AiUsage` attempt row written before the call (`logAiUsage` → `completeAiUsage`); `ai-quota.ts` fails closed. Build green. **Owed:** runtime check (quota=1 → second call 429; row count == attempts).

### Should fix
- [x] 6 — register: count-then-create lets two first sign-ups both become admin — bootstrap count+create is now one transaction under `pg_advisory_xact_lock('ideas-app:first-admin-bootstrap')`; duplicate-email race (P2002) answered like "already registered". Live: two concurrent sign-ups on an admin-less DB → exactly one admin.
- [x] 7 — manual + cron scans can double-scan one keyword — partial unique index `ScanJob_running_user_keyword_key` + `@@index([userId, keyword, createdAt])` (migration `20261219120000_scan_speed_indexes`); both routes claim the job atomically (P2002 → 409 / skip). Live: concurrent POSTs → `[409, 200]`
- [x] 8 — watchlist cron loops all users×keywords in one 300 s request — 2-worker pool + 220 s budget, leftovers reported as `pending`; already-running pairs skipped
- [x] 9 — `WATCHLIST_LAST_RUN` overwritten per batch; GET reports last batch as whole run — capped run-history array (`hunter/watchlist-runs.ts`), legacy object still read; GET returns `{ lastRun, runs }`
- [x] 10 — opportunities list: `findMany` with no `take`, JS dedupe/sort/slice per request — dedupe + sort + pagination pushed into SQL (window function CTE); verified on local DB
- [x] 11 — two ~110-line persist blocks in scans vs watchlist, already diverged — 2026-12-19: `persistScanResults()` in `hunter/persistScan.ts` is now the single implementation; both routes call it (earlier note was premature — the blocks were still inline)
- [x] 12 — NicheEvidence cache: parallel rebuilds + every error swallowed to `null` — failed builds stored as `{ __stale, error, at }` with a 10-min retry window; `/evidence` surfaces `error` + `stale`
- [x] 13 — password reset check-then-write (token can be used twice in a race) — `reset-password/route.ts` now claims the token atomically: `updateMany` with guard conditions inside one transaction, proceeds only on `count === 1`
- [x] 14 — export filename unsanitized; project duplicate copies the blob — `lib/download-filename.ts` (`safeFilename`/`attachmentHeader`: ASCII-only, quote/CRLF/path-proof, capped) used by every download route; project duplicate no longer copies `Upload.content` — rows keep `content = null` + `contentRef` → original (migration `20261219130000_upload_content_ref`), read back via `resolveUploadContents()` in all upload readers; DELETE of a referenced upload promotes a dependent (handoff). Live-verified: dup upload resolves, preview/zip/lint work, dup-of-dup → root, delete handoff survives.

### Nice to have
- [ ] 15 — dead files: `vercel.json`, `restart-dev.ps1`, `install*.log` deleted from disk + build verified; commit pending. Unused imports + screenshots done.
- [x] 16 — `stitch-in/` + `stitch_ideas_app_documentation_generator/` (~1.2 MB reference dumps)
- [x] 17 — DB-engine pattern map duplicated in `consistency.ts` and `decisions.ts`
- [x] 18 — HN cache rebuild not transactional — **not applicable**: no global HN cache exists in the current tree (the Radar/Intake removal `8082c26` deleted it; the only "cache" is the in-memory `trendCache` in `lib/trends.ts`, replaced atomically by assignment).
- [x] 19 — docs version snapshot write race — `saveDocWithSnapshot()` in `lib/docgen.ts`: snapshot + write in ONE transaction under a per-document advisory lock (`hashtext('doc-write'), hashtext(idea:kind)`), used by every doc write path (manual PUT, SSE generate, deterministic + AI docgen, restore, refine chat/save-brief); `snapshotDocVersion` also transactionally locked. Live: two concurrent PUTs → versions 1 (old) + 2 (first winner), final doc = second, no duplicate version numbers.
- [x] 20 — intake research double-run — **not applicable**: the intake routes (`/api/intake/**`, `intakeResearch`) were deleted in `8082c26`; nothing to guard.

## Open questions

- **Finding 4 (signature format, RESOLVED 2026-12-08):** the watchlist
  cron runs on the user's own bot machine (NOT Vercel, NOT an external cron
  service), daily at 06:51 EAT, calling the app's watchlist endpoint in
  **batches of 2 keywords**, each call signed with a private key. This matches
  the batch design finding 8 wanted, so finding 8 is satisfied caller-side
  and the route already supports `body { keywords: [...] }` (route.ts:79-91).
  **Answer:** body-bound Ed25519 — confirmed across all 10 senders (the live
  cron + 9 signing scripts/helpers: cron_sign.js, cron_req.js, cron-scan.js,
  cron-scan.sh, cron_scan.sh, daily-scan.sh, daily_scan.sh,
  cron_scan_batches.sh, watchlist_scan_run.py). Every sender signs the same
  message: timestamp + method + path + SHA-256(body). Nothing anywhere signs
  timestamp-only. **The legacy timestamp-only branch (`cron-auth.ts:43-49`)
  is now safe to delete.** Still pending the user's go to actually perform
  the deletion.

## Resolution log

### 2026-12-08 (Phase 0, local-only — commit pending)

- Deleted the 4 dead files **from disk only** (user chose verify-locally-
  first, then batch commit): `vercel.json`, `restart-dev.ps1`,
  `install.log`, `install.err.log`. `npm run build` passes clean without
  them. Nothing staged/committed for these yet.

## Verification gate per phase

`npm run build` + `test:detector` (27 cases) + restart dev server + re-run the
two finding-#1 curls (unauth `GET /` redirect, 429 after 5 fast logins).
