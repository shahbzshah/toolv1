# REPORTS.md — FIX-PACK-KILO execution reports

One section per task: root cause, files changed, commit, tests, live-test steps for Ziggy.

---

## TASK 1 — Docs pack must ship 18/18 (2026-12-24)

**Root cause**
- `src/lib/ai.ts` `chat()` read only `choices[0].message.content`; it never read `finish_reason`,
  `usage`, or `reasoning_content`, so a reasoning model that spent the whole reply budget on hidden
  thinking produced "returned an empty response" with no diagnostics. `chatStream()` (Regenerate/SSE)
  had no recovery at all.
- `src/lib/docgen.ts` sent one `chat()` call (`maxTokens: 3500`, 240 s) with no fallback model and no
  stub check, and saved whatever came back — a 22-word truncated spec was saved and counted "ready".
- Finish pack lived entirely in browser state (`src/app/docs/[ideaId]/page.tsx`): failures were React
  state only, a reload lost them, the `__abort__` early return left `genState` running (silent stop),
  and 240 s × 2 attempts could exceed the route's 300 s limit.

**Fix**
- `src/lib/ai.ts`: new `chatDetailed()` returns `{content, reasoning, finishReason, promptTokens,
  completionTokens, model, provider}` and logs one structured line per call
  (`[ai] provider=… model=… finish_reason=… prompt_tokens=… completion_tokens=… content_len=…
  reasoning_len=… ms=…`, no secrets/prompt text). `chat()` is now a thin wrapper over it.
  `aiErrorMessage` maps the new "truncated document" / "no usable text" errors.
- `src/lib/doc-health.ts` (new, pure): `isStubDoc` (rejects <100 words, unbalanced code fences, long
  mid-word line), `acceptReasoningAsDoc` (accepts reasoning only as a real markdown document — heading
  start, ≥100 words, never planning text), `sentenceSafeCut`, and `attemptPlan` — the recovery ladder:
  1) normal 3500 tokens, 2) 8192 + "final markdown only" nudge, 3) compact prompt (long kinds
  DATABASE_SCHEMA / API_SPEC / TASKS / SYNC_SPEC split into 2 parts), 4) optional fallback model
  (`DOCGEN_FALLBACK_MODEL` / `MEGAHAI_FALLBACK_MODEL` setting, only when different from the model in
  use). ≥3 attempts before a doc is marked failed.
- `src/lib/docgen.ts`: `generateDocContent()` runs the ladder with a deadline (`deadlineAt`),
  logs per failed doc, never saves a stub; `generateDocForIdea()` persists per-doc status via
  `markDocGeneration()` and accepts `deadlineAt`. `buildDocMessages()` gained a `compact` mode.
- New `DocGeneration` model + migration `20261224120000_docgen_runs` (unique `[ideaId, kind]`, status,
  attempts, error, updatedAt).
- New `src/lib/doc-pack.ts` + `POST/GET /api/docs/pack`: resumable Finish-pack runner (time budget
  240 s inside `maxDuration = 300`, per-doc status persisted, one automatic retry pass over docs that
  failed in the run). `GET` returns the persisted per-doc status.
- `src/app/api/docs/generate/route.ts`: stream path now rejects empty/stub output and falls back to the
  non-stream ladder (`{reset:true, token:…}` replaces the partial text); both paths write
  `DocGeneration` status.
- `src/app/docs/[ideaId]/page.tsx`: Finish pack loops `POST /api/docs/pack` until `done`, applies docs
  as they arrive, seeds failure reasons from persisted status on load, and always clears `genState`
  (`try/finally`) so the loop can't die silently. Regenerate handles the `reset` event.

**Files**: `src/lib/ai.ts`, `src/lib/doc-health.ts` (new), `src/lib/docgen.ts`, `src/lib/doc-pack.ts`
(new), `src/lib/constants.ts` (`toIdeaLike`), `src/app/api/docs/pack/route.ts` (new),
`src/app/api/docs/generate/route.ts`, `src/app/docs/[ideaId]/page.tsx`, `prisma/schema.prisma`,
`prisma/migrations/20261224120000_docgen_runs/migration.sql`, `scripts/docgen-recovery-test.mjs`
(new), `package.json`.

**Tests**: `npx tsc --noEmit` (exit 0); `node scripts/docgen-recovery-test.mjs` 22/22 pass;
`detector-test`, `design-pilot-test`, `stitch-link-test`, `engine-test` all pass.


---

## TASK 2 — PRD must match locked Refine features (2026-12-24)

**Root cause**
- The intake PRD is deterministic (`src/lib/scout/prd.ts`, no AI). `domainOf()` matched loose words
  (`expense|account|budget|statement|float|payment|invoice|ledger` → `ledger`) and `DOMAINS.ledger`
  literally contains `Import — drop a statement (PDF/CSV)…`, `POST /api/import`, "Statement parser",
  so zero / Chama / Duka got the bank-statement importer PRD. `writePrd` hardcoded the non-goal
  `- Paid billing / wallet / subscription tiers in v1` regardless of monetization and
  `- Native iOS / Android store apps (PWA first)` regardless of platform.
- `refine/save-brief` wrote `REFINED_BRIEF` and approved the idea but never regenerated the PRD, and
  the pack never treated a newer brief as a reason to redo the PRD.
- The PRD prompt (`constants.ts`) only asked for "functional requirements (numbered, grouped by
  feature)" — no verbatim locked-feature list, screens, or monetization alignment.

**Fix**
- `src/lib/scout/prd.ts`: `domainOf()` now classifies `ledger` only on explicit statement-import
  signals (`bank statement`, `statement import`, `import … statement`, `csv/pdf statement`,
  `sms … transactions`, `reconcile … statement`, `parse … statement`); quotes domain no longer
  matches bare `import`. Non-goals: the paid-billing non-goal only appears when no paid model is
  indicated; mobile platform swaps the "native apps" non-goal for a web-first one. `writePrd` accepts
  `features`, `targetAudience`, `monetization`, `platform` and lists locked features verbatim under
  "Key Features (locked — v1 MVP)" plus "Audience & Monetization".
- `src/lib/scout/project.ts`: `prdMarkdown`, `ensurePrdDoc`, `createPrdProject` accept/forward
  features, audience, monetization and platform (project creation stores `platform`).
- `src/lib/constants.ts`: PRD instructions now require: verbatim `Feature Requirements` (FR-n per
  locked feature), `Screens` matching design, `Monetization` matching Refine, and non-goals that never
  contradict locked features/monetization; explicitly forbids the statement-import template.
- `src/lib/doc-pack.ts`: a PRD older than the saved `REFINED_BRIEF` counts as not-ready (`queued`) and
  is regenerated **first** in the Finish pack, so every other doc builds on it.
- `src/app/api/engine/items/[id]/to-refine/route.ts`: passes features/audience/monetization/platform
  into `ensurePrdDoc` so the intake PRD already carries them.
- `src/app/docs/[ideaId]/page.tsx`: PRD is flagged stale when `REFINED_BRIEF` is newer than `PRD`
  (in addition to the idea-updated rule).

**Files**: `src/lib/scout/prd.ts`, `src/lib/scout/project.ts`, `src/lib/constants.ts`,
`src/lib/doc-pack.ts`, `src/app/api/engine/items/[id]/to-refine/route.ts`,
`src/app/docs/[ideaId]/page.tsx`, `scripts/prd-brief-test.mjs` (new), `package.json`.

**Tests**: `npx tsc --noEmit` (exit 0); `node scripts/prd-brief-test.mjs` 14/14 pass.

---

## TASK 3 — Platform + locked decisions must stick (2026-12-24)

**Root cause**
- `Project.platform` was only written by Hunter send-to-builder and the Design page switch.
  `createPrdProject` (mind chat, rooms, scout PRD) created projects without `platform`;
  `to-refine` left it `null` when the crawler item had no platform hint; the Stitch prompt's
  platform was never written back to the project. `docgen.ts` built `platformLine` only for
  `mobile`/`web`, returned `""` for null (model free to pick Next.js/Firebase), and its mobile line
  wrongly claimed "(this idea came from a Play Store scan)".
- Nothing auto-locked `Project.techDecisions` / `stackLock` on brief save, so the "LOCKED TECHNICAL
  DECISIONS (MANDATORY)" block in every doc prompt rendered empty (decisions 0/7) and docs drifted
  (PostgreSQL vs SQLite vs Firestore, Next.js vs RN vs Flutter, cloud vs on-device speech).

**Fix**
- `src/lib/platforms.ts`: `inferAppPlatform(text)` (mobile vs web signal scoring, null when
  ambiguous), `platformFromPrompt(promptPlatform)` (explicit web wording wins over "mobile browsers";
  mobile strings → mobile), `deriveStackLock(platform)` reusing `PLATFORM_STACKS`.
- `src/lib/decisions.ts`: `deriveDecisions(platform, briefText)` — one canonical model (PostgreSQL /
  Supabase backend / Supabase Auth / platform frontend / EAS or Vercel / sync from offline signal /
  speech only when voice is present, on-device when the brief is offline) and
  `mergeDecisions(existing, derived)` which never overwrites a user lock.
- `src/app/api/refine/save-brief/route.ts`: on brief save, resolves the platform (explicit project
  platform, else `inferAppPlatform(brief)`), writes `Project.platform` when it changed, auto-locks
  decisions via `mergeDecisions`, and sets `stackLock` from the platform only when it was empty. The
  Refined Brief text records the final platform.
- `src/lib/scout/project.ts`: `createPrdProject` resolves platform (arg, else inferred from the idea)
  and stores it on the project + PRD.
- `src/app/api/engine/items/[id]/to-refine/route.ts`: platform falls back to
  `inferAppPlatform(title + summary + pitch)` instead of `null`.
- `src/app/api/stitch-prompt/route.ts`: when the project has no platform, the prompt's own platform is
  persisted to `Project.platform` at save time.
- `src/lib/docgen.ts`: `platformLine` is always present and consistent: mobile = Android + iOS native
  (no Play-Store assumption), web = web application (never native), unknown = follow the locked stack;
  falls back to inferring the platform from `stackLock` + `frontend` decision. Locked decisions are
  parsed once and injected for every AI doc kind (PRD/BRD/MASTER_PROMPT included).

**Files**: `src/lib/platforms.ts`, `src/lib/decisions.ts`, `src/app/api/refine/save-brief/route.ts`,
`src/lib/scout/project.ts`, `src/app/api/engine/items/[id]/to-refine/route.ts`,
`src/app/api/stitch-prompt/route.ts`, `src/lib/docgen.ts`, `scripts/platform-decisions-test.mjs` (new),
`package.json`.

**Tests**: `npx tsc --noEmit` (exit 0); `node scripts/platform-decisions-test.mjs` 29/29 pass.


---

## TASK 4 — Crawler intake must not ship junk features (2026-12-24)

**Root cause**
- The HN adapter tags items `tags: ["hackernews", "show hn"]`. Engine `to-refine` falls back to
  `[wedge, ...tags]` → `cleanFeatureList`. `isTagLikeFeature` checked an exact `TAG_WORDS` set that
  had `"hacker news"`/`"show hn"` but not `"hackernews"`; any single word ≥6 chars passed → Dardo's
  Refine landed with "hackernews" + wedge as its 2 features.
- `refine/draft` refused whenever `features.length > 0`, so the Draft button never showed; audience
  fell back to `"General users"`; monetization to `null`; pitch was sliced at 320 chars mid-sentence
  (`pitchOf`) and 4000 chars (`to-refine`).

**Fix**
- `src/lib/scout/review-brief.ts`: sanitizer hardened — compact (space/punctuation-insensitive)
  matching against `TAG_WORDS`, a `SOURCE_LABEL_COMPACT` set + exported `isSourceLabel()` (hackernews,
  show hn, producthunt, github trending, reddit, techcrunch, indiehackers…), a template/filler
  rejection regex ("generic template text", "A generic …"), and pure `parseDraftReply()` (fenced or
  bare JSON, sanitized features, null on junk).
- `src/lib/refine-draft.ts` (new): shared `draftIdeaFromSource()` + `DRAFT_SYSTEM` (6–10 concrete
  features, specific audience and monetization derived from the source, no source labels, complete
  sentence pitch). Returns null on any failure / fewer than 4 real features.
- `src/app/api/refine/draft/route.ts`: uses the shared prompt; refuses only when ≥4 real (cleaned)
  features already exist, so a junk list can still be drafted.
- `src/app/api/engine/items/[id]/to-refine/route.ts`: when there is no panel review and fewer than 4
  real features, drafts 6–10 from the item content at creation; on draft failure stores an EMPTY
  feature list (never junk) so the Draft button shows. Audience default `"General users"` removed;
  pitch via `sentenceSafeCut`; `maxDuration = 120`.
- `src/lib/scout/project.ts`: `createPrdProject` (scout chat / rooms / Make PRD) drafts features when
  fewer than 4; audience/monetization filled from the draft; pitch via `sentenceSafeCut`; preferences
  always kept non-empty so the Draft button stays available. `api/scout/prd` and
  `api/scout/rooms/[id]/messages` raised to `maxDuration = 120`.
- `src/app/refine/[projectId]/[ideaId]/page.tsx`: "Draft idea from analysis" shows when features < 4.

**Files**: `src/lib/scout/review-brief.ts`, `src/lib/refine-draft.ts` (new),
`src/app/api/refine/draft/route.ts`, `src/app/api/engine/items/[id]/to-refine/route.ts`,
`src/lib/scout/project.ts`, `src/app/api/scout/prd/route.ts`,
`src/app/api/scout/rooms/[id]/messages/route.ts`, `src/app/refine/[projectId]/[ideaId]/page.tsx`,
`scripts/feature-sanitize-test.mjs` (new), `package.json`.

**Tests**: `npx tsc --noEmit` (exit 0); `node scripts/feature-sanitize-test.mjs` 20/20 pass;
`engine-test` 29/29, `stitch-merge-test` 46/46 still pass.

**Commit**: see git log (T4 commit).

---

## TASK 5 — Stitch waiting state (partial import UX) (2026-12-24)

**Root cause**
- `watchForGeneratedScreens` (stitch page) ran only after a 409-generating or a dropped connection,
  polled 25 s × 12 and **returned at the first arrival** — partial imports never continued to the
  full set. A successful send returned, imported whatever Stitch listed at that instant (often 1
  screen) and started no watcher.
- `/api/stitch/sync` mapped any upstream "has no screens yet" to `{ noScreens: true }` and the page
  toast said "No screens listed in Stitch yet…" even while a generation was in flight. The sync
  route also cleared `generatingAt` on the first partial import (killing the in-flight claim), and
  `/api/stitch/generate` cleared it the same way.
- Lint/coverage fix sends went to `edit_screens` with listed=0 → `STITCH_NO_SCREENS_TO_EDIT` 502
  dead-end while Stitch was still developing; buttons stayed enabled.

**Fix**
- `src/lib/stitch-progress.ts` (new, pure): `parseExpectedScreens` (from `StitchPrompt.screens`),
  `isGenerationFresh` (10-min window), `buildStitchProgress` → `{ linked, expected, imported,
  generating, remaining, developing, message }` with the exact "Stitch is developing screens… X of Y
  imported" wording and never "no screens listed" while developing.
- `GET /api/stitch/progress?projectId=` (new): prompted vs imported screens for the linked project's
  batch + live generation claim (`prompt.generatingAt` or a fresh `StitchGenerationJob` heartbeat).
- `src/app/api/stitch/sync/route.ts`: computes expected/imported after the import; keeps/refreshes
  `generatingAt` while `developing` (clears it only when complete); returns
  `{ developing, expected, importedTotal, progress }`; the "has no screens yet" branch returns
  `developing: true` when a generation is in flight instead of `noScreens`.
- `src/app/api/stitch/generate/route.ts`: keeps the in-flight claim when the generation returned
  fewer screens than prompted (partial import) and includes `developing/expected/progress` in the
  response; a fix send that hits `STITCH_NO_SCREENS_TO_EDIT` while a generation is fresh returns
  `409 { developing: true }` with "Stitch is still developing screens…" instead of a 502 dead end.
- `src/app/stitch/[projectId]/[ideaId]/page.tsx`: watcher polls every 30 s for up to 10 min and only
  stops when progress says not developing (never at the first screen); starts after **every**
  successful send, resume, partial manual sync and 409-developing; shows `genNotice` = progress
  message; fetches progress on load/prompt change; manual Sync toast says still developing (never
  "No screens listed") and dead-end wording only for a linked project with no generation running;
  lint / coverage / review "Send fixes to Stitch" buttons are disabled while developing with the
  reason in the title.

**Files**: `src/lib/stitch-progress.ts` (new), `src/app/api/stitch/progress/route.ts` (new),
`src/app/api/stitch/sync/route.ts`, `src/app/api/stitch/generate/route.ts`,
`src/app/stitch/[projectId]/[ideaId]/page.tsx`, `scripts/stitch-progress-test.mjs` (new),
`package.json`.

**Tests**: `npx tsc --noEmit` (exit 0); `node scripts/stitch-progress-test.mjs` 18/18 pass;
`stitch-link-test` 32/32 still pass.

**Commit**: see git log (T5 commit).

---

## TASK 6 — Coverage matcher + lint leftovers (2026-12-24)

**Root cause**
- `/api/design/analyze-coverage` cut each screen's text at 4000 chars, stripped every attribute
  (losing `aria-label`, `alt`, `placeholder`, `<title>`), sent no synonym guidance and relied entirely
  on the model — misses like expiry/perishable or on-device/Whisper were lexical gaps.
- Lint `button-without-name` was a real finding, but `buildLintFixPrompt` grouped by
  `severity|ruleId|suggestion`, named only screens (never the buttons) and its suggestion allowed
  "visible text OR aria-label OR title"; the fix prompt was sent once with no re-lint verification.

**Fix**
- `src/lib/coverage-match.ts` (new, pure): `buildScreenEvidence()` — full evidence index per screen
  (filename, `<title>`, h1–h6 headings, aria-label/alt/placeholder/title values, full visible text
  with a 12000-char cap); `renderScreenEvidence()`; synonym groups (expiry/perishable, local
  speech/on-device/Whisper/dictation, offline/local DB/SQLite, multi-currency/FX/KES/USD,
  PIN/biometric/fingerprint, alerts) + `matchFeatureDeterministically()` (whole-word matching so
  "pin" never hits "shipping"; misses carry every term searched).
- `src/app/api/design/analyze-coverage/route.ts`: deterministic synonym pass first (covered hits need
  no model and cite the matched terms + file); only the remaining features go to the AI with the
  full evidence index and the already-searched terms; every AI miss appends its searched-terms
  evidence; response items now carry `evidence` + `source` ("local" | "ai").
- `src/lib/design-lint.ts`: `sectionAt()` (nearest heading); `button-without-name` findings include
  the section in the message, the exact button snippet, and a suggestion that REQUIRES
  `aria-label="<action>"` (title alone no longer accepted).
- `src/app/stitch/[projectId]/[ideaId]/page.tsx`: `buildLintFixPrompt` lists each unnamed button
  individually (screen, line, section, exact `<button>` snippet) with the aria-label requirement;
  other rules still grouped. `sendLintFixesToStitch` re-runs lint after the import and retries ONCE
  with only the remaining unnamed buttons when the count did not improve.

**Files**: `src/lib/coverage-match.ts` (new), `src/app/api/design/analyze-coverage/route.ts`,
`src/lib/design-lint.ts`, `src/app/stitch/[projectId]/[ideaId]/page.tsx`,
`scripts/coverage-match-test.mjs` (new), `package.json`.

**Tests**: `npx tsc --noEmit` (exit 0); `node scripts/coverage-match-test.mjs` 22/22 pass;
`design-pilot-test` 26/26, `stitch-merge-test` 46/46 still pass.

**Commit**: see git log (T6 commit).

---

## TASK 7 — Audit + Export honesty (2026-12-24)

**Root cause**
- The consistency audit is computed on demand by `/api/docs/consistency` but the Docs page only ran
  it in `loadAll` — never after a single regenerate or a retry, so it stayed stale until Re-check.
- The export README only printed `checkConsistency` issues; when there were none it printed a flat
  "No contradictions detected…" and never listed missing required documents. The export page counted
  only blocking issues in its title/copy ("0 contradiction(s)") while gap issues existed, and said
  "Gaps are informational".
- Counting: the Docs index rendered all 19 `DOC_KINDS` rows with a `X / DOC_KINDS.length visible`
  label while the counter/audit/export use `applicableKinds` (17–19), and each surface built its own
  `ideaLike` shape (features string vs array).

**Fix**
- `src/lib/constants.ts`: `toIdeaLike(idea, project)` — one shared idea shape for every counting
  surface (accepts features string or array).
- `src/app/docs/[ideaId]/page.tsx`: index lists only `applicableDefs` (search filters within them),
  header shows `X / applicableDefs.length required` (no DOC_KINDS denominator); consistency re-runs
  after single regenerate and after a retry (Finish pack already re-runs via `loadAll`); Docs load
  always recomputes the audit.
- `src/app/api/export/preview/route.ts`: uses `toIdeaLike`; `docs` limited to applicable kinds;
  returns `missing` (labels) and `counts { applicable, present, missing, stale, contradictions }`.
- `src/lib/export-pack.ts`: README.txt now states `Contradictions found: N` (exact list, blocking),
  notes other audit issues, and `Missing required documents: M` with each missing doc marked
  `(NOT in this pack)` — no bare "No contradictions" sentence when gaps exist.
- `src/app/export/[ideaId]/page.tsx`: checklist reports contradictions AND gaps together
  (`N contradiction(s) and M other audit issue(s)`), detail lists every issue, pill shows both counts;
  the "Gaps are informational" line now says missing docs and contradictions are listed and the
  pack is incomplete until fixed (download still allowed).

**Files**: `src/lib/constants.ts`, `src/lib/export-pack.ts`, `src/app/api/export/preview/route.ts`,
`src/app/export/[ideaId]/page.tsx`, `src/app/docs/[ideaId]/page.tsx`,
`scripts/audit-count-test.mjs` (new), `package.json`.

**Tests**: `npx tsc --noEmit` (exit 0); `node scripts/audit-count-test.mjs` 18/18 pass.

**Commit**: see git log (T7 commit).

**Live-test steps for Ziggy**
1. Finish pack on any project → Consistency audit is already current (no Re-check click needed).
2. Docs header, Finish-pack button and export preview all show the same denominator (e.g. 18/18).
3. Export with a missing doc / contradiction → checklist lists exact missing docs + contradictions;
   downloaded README.txt states the counts and lists the missing docs.


**Live-test steps for Ziggy**
1. Duka Stock Alert: Analyze with AI → expiry/perishable feature covered (matched "expiry"/"best
   before" in the stock screen); coverage reaches 8/8.
2. Dardo: local speech covered via on-device/Whisper/dictation; coverage 8/8. Any remaining miss
   shows "Searched: …" in its reason.
3. Dardo lint fix: "Send lint fixes to Stitch" names every unnamed button; after import lint
   re-runs automatically and retries once if any button is still unnamed.


**Live-test steps for Ziggy**
1. Fresh Send to Stitch (auto): UI shows "Stitch is developing screens… X of Y imported" and keeps
   updating without clicking Sync; all prompted screens land in one go.
2. While developing, lint/coverage/review fix buttons are disabled and their tooltip names the
   waiting state.
3. Clicking Sync while developing never says "No screens listed in Stitch yet"; once complete, the
   toast says "All N screens imported."


**Live-test steps for Ziggy**
1. Fresh Hacker News item → Send to Refine: features are 6–10 concrete capabilities, none is
   "hackernews" / "show hn" / "generic template text"; audience + monetization are specific; pitch is
   full sentences.
2. Fresh GitHub item → same check.
3. Force a draft failure (no AI key) → Refine opens with an empty feature list and the "Draft idea
   from analysis" button visible.

**Commit**: see git log (T3 commit).

**Live-test steps for Ziggy**
1. Fresh project from mind/crawler → open Design: platform selector shows the detected platform (not
   "No platform set yet"); prompt badge agrees.
2. Save the brief in Refine → open Docs: header shows Android + iOS native (or Web application to
   match), Locked Decisions shows the derived values, no 0/7.
3. Finish pack → run Consistency audit: 0 stack contradictions; every doc names the same database.


**Commit**: see git log (T2 commit).

**Live-test steps for Ziggy**
1. Save the brief in Refine on zero / Chama / Duka / Dardo → open Docs: PRD shows "May be outdated".
2. Click Finish pack: PRD regenerates first; check every locked feature appears verbatim, there is no
   Import/Ledger/statement-import section, and non-goals don't contradict the monetization.
3. Fresh statement-import idea still gets the Import/Ledger template (scope not removed, just scoped).

**Commit**: (filled after commit)

**Live-test steps for Ziggy**
1. Fresh Play Store project → Finish pack once. Expect one click reaching 18/18 (or 17/17), button
   never stuck on "Generating…", no second click.
2. If a doc fails, its card shows the reason; reload the page — the failure is still listed and the
   next Finish-pack click resumes from there.
3. Server logs show one `[ai] …` line per call and `[docgen] failed kind=…` only for genuinely failed
   docs (no secrets, no prompt text).
