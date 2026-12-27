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

---

## TASK 8 — Minor list (one commit, 2026-12-24)

Every line of the pack's minor list, its root cause and fix:

1. **Platform selector "No platform set yet" while prompt/badge says Android/mobile**
   Root cause: the Design selector read only `Project.platform` (null on mind/crawler projects) while
   the badge read `StitchPrompt.platform`. Fix: `/api/stitch-prompt` now returns `promptPlatform`; the
   Design page falls back to `platformFromPrompt(promptPlatform)` for the selector (write-time
   persistence was added in T3, so a prompt save also stores the project platform).
2. **Feature list mutations between Refine/coverage/PRD — one canonical locked list**
   Root cause: coverage read `project.ideas orderBy createdAt desc take 1` (could be a draft/old row)
   while Docs/PRD/export used the approved idea. Fix: coverage now picks the approved (locked) idea
   first (newest updated, fallback newest); T4 made `createPrdProject`/`to-refine` store the cleaned
   list; refine chat already snapshots `IdeaVersion` before AI feature edits and a changed feature list
   re-marks PRD/brief stale via `idea.updatedAt`.
3. **Synthesis panel inconsistent — persist last score**
   Root cause: the review lived only in React state and vanished on reload. Fix: new
   `Project.designReviewAi` column (migration `20261224130000_design_review`); `/api/stitch-review`
   persists `{ review, alignmentScore, versionKey, at }` per design version; `stitch-prompt` GET
   returns it; the Design page seeds the scorecard from the persisted review per `versionKey`, so the
   last score survives reloads and version switches.
4. **Stale "press Scan Play Store" hint; card why-text truncation; opportunity 70 vs wedge 55 label**
   - Hint: `ideas/page.tsx` showed "press Scan Play Store" whenever a query was typed, even after a
     scan finished. Fix: track the just-scanned keyword + completed recent scans (`scanDoneForQ`) and
     suppress the hint/empty-state pointer for a keyword whose scan already completed.
   - Why-text: `.sc-icard-why` had a 2-line `-webkit-line-clamp`; now shows the full sentence block.
   - Labels: opportunity detail renamed "Composite score" → "Opportunity score", "Why it scores" →
     "Why the opportunity scores", and the wedge panel "Wedge score" → "Wedge score (keyword)".
5. **Search sources partly off-topic (Kilimall, Economy of Somalia)**
   Root cause: research web hits had no domain/title gate, so marketplace listings and
   encyclopedia/country-economy stat pages entered competitor research. Fix: new pure
   `src/lib/scout/source-filter.ts` — `isOffTopicSource` (marketplace/economy hosts always;
   encyclopedia hosts unless the facet uses the wiki tool), `isEconomyStatTitle` ("Economy of …",
   "GDP growth" pages), `filterResearchHits` (topic-overlap filter + relevance ranking). Wired into
   `research-agents.ts` web-hit collection.
6. **Refine link IDs in chat differ from actual URL IDs**
   Root cause: the model wrote `/refine/<invented-id>` links in prose. Fix: pure
   `src/lib/scout/links.ts` `sanitizeRefineLinks` replaces any refine link with the real `refineUrl`
   (or strips it when unknown); applied in the Home chat, the Room chat (render) and the Room message
   save path.
7. **Home pipeline strip leaks dev text "no digest on disk yet — run node src\run.mjs"**
   Fix: Home now says "Today's digest isn't ready yet — run a crawl to see fresh ideas";
   SourcesPanel copy no longer mentions "on this PC" (crawl line + crawl section).
8. **Chama Stitch project 404 not shared with signed-in Stitch account**
   Root cause (code-level, to confirm on prod data): Stitch projects belong to the Stitch account
   that owns the API key used at creation. `resolveStitchKey` prefers the user's own key and falls
   back to the app-level key; the key source was never recorded, so a project created with the
   app-level key is invisible in the user's signed-in Stitch account → 404. Fix: record
   `StitchPrompt.keySource` (`own` / `app`) on every generation/resume and return it from
   `/api/stitch/progress` (the existing unreachable-link message already names the key source and the

**Files**: `src/lib/scout/source-filter.ts` (new), `src/lib/scout/links.ts` (new),
`src/lib/scout/research-agents.ts`, `src/app/api/stitch-prompt/route.ts`,
`src/app/api/stitch-review/route.ts`, `src/app/api/stitch/progress/route.ts`,
`src/app/api/stitch/generate/route.ts`, `src/app/api/design/analyze-coverage/route.ts`,
`src/app/api/scout/rooms/[id]/messages/route.ts`, `src/app/stitch/[projectId]/[ideaId]/page.tsx`,
`src/app/rooms/[id]/page.tsx`, `src/app/page.tsx`, `src/app/ideas/page.tsx`,
`src/app/hunter/opportunities/[id]/page.tsx`, `src/app/globals.css`,
`src/components/scout/SourcesPanel.tsx`, `prisma/schema.prisma`,
`prisma/migrations/20261224130000_design_review/migration.sql`, `scripts/minor-fixes-test.mjs` (new),
`package.json`.

**Tests**: `npx tsc --noEmit` (exit 0); `node scripts/minor-fixes-test.mjs` 26/26 pass; full battery
re-run: docgen, prd, platform, features, stitch-progress, coverage, audit, detector, design, stitch,
stitch-merge, engine — all ALL PASS.

**Commit**: see git log (T8 commit).

**Live-test steps for Ziggy**
1. Fresh mind/crawler project → Design selector reflects the prompt platform (or project platform),
   no "No platform set yet" while the badge says Android/mobile.
2. Run Review my design → reload the page → the Synthesis Scorecard still shows the last score.
3. Search "duka" → scan once → the "press Scan Play Store" hint disappears. Idea cards show the full
   why sentence. Opportunity page labels Opportunity score vs Wedge score (keyword).
4. Scout chat: prose never shows a wrong `/refine/...` id (replaced with the real link).
5. Home shows no shell command text.
6. Chama project → `/api/stitch/progress` `keySource` shows which key created it.

---

## Final summary (deploy + live verification)

- Commits (main, pushed):
  - T1 `9ee0dcb` — Docs pack recovery ladder, telemetry, stub guard, resumable Finish pack
  - T2 `d2aae76` — PRD scoped template, non-goal honesty, regen from locked brief (pack first)
  - T3 `b1a642b` — platform persisted at write time, decisions auto-locked, docgen platform line
  - T4 `49cb08d` — crawler intake sanitizer + shared AI draft + sentence-safe pitch
  - T5 `6b6ba6a` — Stitch developing state, auto-poll to full import, fix sends paused
  - T6 `cdb810a` — coverage evidence index + synonym matcher, lint button fix names exact buttons
  - T7 `1e7ebcd` — one applicable-kinds denominator, auto audit refresh, honest export
  - T8 (this commit) — minor list
- Migrations: `20261224120000_docgen_runs` (DocGeneration), `20261224130000_design_review`
  (`Project.designReviewAi`, `StitchPrompt.keySource`) — applied by `prisma migrate deploy` on build.
- Deploy: **not verified from this machine** (no Vercel CLI/session here). Push to `main` is done;
  confirm the Vercel deployment is READY after the last commit, then run the live tests in
  `FIX-PACK-KILO.md` Final acceptance (fresh Play Store project + fresh crawler project) and the
  per-task steps above. If deploy fails, the likely place to look is type/lint in
  `src/app/stitch/[projectId]/[ideaId]/page.tsx` (largest client edit) — `npx tsc --noEmit` is clean
  locally.
- Not done here (needs prod access): regenerate PRD on zero / Chama / Duka / Dardo; read Chama's
  `keySource`; Vercel READY check.

   relink path). Prod check for Ziggy: Chama `cmy16b6kr0002set1k15r9ubz` → progress `keySource` +
   server log `[stitch/sync] linked project unreachable (key source: …)`. No key-order bug found (own
   key is already preferred); a project created with the app/workspace key must be relinked or
   regenerated with the user's own key.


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

---

## Round 2 — TASK 1: Docs still not 18/18 — `finish_reason=length` (2026-12-24)

**Root cause**
- The model is a reasoning model: `finish_reason=length` with 0 content chars means the whole reply
  budget was spent on hidden thinking. The ladder asked for 8,192 tokens at most (plan 2), split
  only on plan 3 with a **4,096** budget per part (a reasoning model still burns that on thinking
  about the whole document) and never compacted the prompt before the last attempt. API_SPEC failed
  all 4 attempts on Duka with `finish_reason=length`.
- `acceptReasoningAsDoc` rejected the hidden reasoning with no reason recorded anywhere, so a doc
  that really was written into `reasoning_content` (or cut by the same length cap) failed silently.
- Finish pack counted a saved doc as "not ready" whenever `isStubDoc()` flagged it or a stale
  `DocGeneration.status = failed` row existed. A ready FOLDER_STRUCTURE (tree tails end in a letter,
  and the doc had an old failure row) was re-generated and timed out — on a document that already
  existed.
- Split parts were joined with `"\n\n"` and never got the document's H1 title.

**Fix**
- `src/lib/doc-health.ts`
  - `attemptPlan`: long kinds (DATABASE_SCHEMA / API_SPEC / TASKS / SYNC_SPEC) now start at 8,192
    tokens, go **compact + 16,384 tokens (`MAX_REPLY_TOKENS`) + final-only nudge on attempt 2**,
    split into **3 sections** on attempt 3 (12,288 per part) and the fallback model also splits.
    `minIndex` drops the small plan when resuming a doc that was already length-capped. Other kinds
    keep the 3-step ladder (3,500 → 8,192 → compact 6,144) + fallback.
  - `SPLIT_PARTS` is now three explicit sections per long kind; `splitInstruction` names the exact
    part ("PART 1 of 3"); `stitchMarkdown(parts, title)` joins sections, drops a repeated H1 in
    later parts, collapses a repeated adjacent heading, and adds the H1 title when none of the
    parts had one.
  - `analyzeReasoning(text)` returns `{doc, reason}` — accepts a markdown document inside
    `reasoning_content` (heading may follow planning text), trims an incomplete tail (open code
    fence / half-written last line) instead of throwing the document away, and names every
    rejection (`empty`, `too-short`, `no-markdown-heading`, `planning-heading`, `too-few-words`,
    `stub`). `acceptReasoningAsDoc` is a thin wrapper.
  - `isUnfinishedStub()` (word count < 100) is the ready/not-ready rule for SAVED docs;
    `isStubDoc()` (still used for fresh AI output) no longer treats tree/table/bullet/path/file
    endings as a cut sentence.
  - `runRecoveryLadder(kind, plans, call, opts)` — pure orchestrator (plan → part → accept
    content/reasoning → reject stub → next plan), returns `{content, attempts, lastFinish,
    lastWords, firstError}`; each attempt record carries the rejection reason in `note`.
  - `isMaxTokensRejection(message)` detects a provider `max_tokens` cap so the call can clamp.
- `src/lib/docgen.ts`
  - `generateDocContent` runs `runRecoveryLadder` with a `call` closure over `chatDetailed`
    (compact messages cached, split instruction + nudge per plan, per-call timeout clamped to the
    deadline). A provider rejection of 16,384 is retried once at 8,192
    (`[docgen] max_tokens … rejected — retrying at 8192`).
  - Every rejected reasoning attempt is logged: `[docgen] reasoning rejected kind=… (plan N)
    reasoning rejected: <reason>`, on success and on failure; the failed-doc summary line includes
    each attempt's `note`.
  - `generateDocForIdea` reads the previous `DocGeneration.error` and passes `escalate: true` when
    it said `finish_reason=length` / `returned a truncated document`, so a resumed pack starts at
    the big-budget plan instead of repeating attempt 1.
- `src/lib/doc-pack.ts` — one rule for ready vs pending (`docIsReady`): stale PRD, empty content, or
  under 100 words. A saved doc of 100+ words is **never** regenerated by Finish pack, whatever a
  stale failure row says (the FOLDER_STRUCTURE timeout). `getDocPackStatus` uses the same rule, so
  the header/pack status agree.
- `src/app/api/docs/pack/route.ts` + `runDocPack` default: budget 270s (under the 300s maxDuration)
  so a long kind can run all three plans in one slice; leftover work resumes on the next loop round
  the Docs page already does.

**Files**: `src/lib/doc-health.ts`, `src/lib/docgen.ts`, `src/lib/doc-pack.ts`,
`src/app/api/docs/pack/route.ts`, `scripts/docgen-recovery-test.mjs`.

**Tests**: `npx tsc --noEmit` exit 0. `node scripts/docgen-recovery-test.mjs` 53/53 pass (new:
long-kind ladder shape, minIndex escalation, max_tokens clamp detection, API_SPEC reasoning
accepted + cut-tail trimmed + each rejection reason, full ladder simulation with a reasoning model
that only answers on the 3-section split, stitched markdown, stub never returned, FOLDER_STRUCTURE
doc never "unfinished", source guards for the logging/escalation/readiness rules). Full battery
(detector, prd, platform, features, stitch-progress, coverage, audit, minor, worker, color,
security, password, engine, stitch, stitch-merge, design, demand, seo, sitemap) — all ALL PASS.

**Live-test steps for Ziggy**
1. Duka Docs → **click Finish pack once**. Expect 18/18 in that one click (API_SPEC, TASKS,
   SYNC_SPEC included) with the audit current — no second click.
2. FOLDER_STRUCTURE stays as it is (no regeneration, no timeout spinner).
3. Server log: `[docgen] ok kind=API_SPEC …`, and if a reasoning reply is rejected the exact reason
   is printed (`[docgen] reasoning rejected kind=… reasoning rejected: <reason>`).


---

## Round 2 — TASK 2: Platform + locked decisions on EXISTING projects (2026-12-24)

**Root cause**
- `Project.platform` / `techDecisions` / `stackLock` were only written at write time (round 1:
  `save-brief`, `createPrdProject`, `to-refine`, stitch-prompt save). Projects created BEFORE that
  still had `platform = null` (or `"web"`), no decisions (0/7) and no stack lock — so Duka's Design
  page showed Android (from the Stitch prompt) while Docs fell back to "Web application", the
  "LOCKED TECHNICAL DECISIONS (MANDATORY)" block rendered empty and every new doc was free to pick
  its own database.
- `inferAppPlatform` / `platformFromPrompt` only knew Android/iOS as native; a Mac app (Dardo) read
  as "no signal", so its platform stayed null → "Web application".

**Fix**
- `src/lib/platforms.ts`
  - native signals now include Mac/macOS, "mac app", menu-bar app, desktop app, Windows app and
    `platformFromPrompt` maps macOS/desktop-app strings to native. Web wording still wins first.
  - `repairPlatform(evidence) → { platform, changed, source }`: null → derive (design prompt first
    `StitchPrompt.platform` / `promptText`, then idea+Refined Brief, then the locked stack);
    `"web"` while the design prompt says native (and the stack is not a Next.js/Vercel web lock) →
    repaired to `"mobile"`; `"mobile"` and agreeing values are kept. Nothing is flipped to web.
- `src/lib/decisions.ts` — `computeProjectRepair(input)` combines `repairPlatform`,
  `deriveDecisions(platform, briefText)` (the exact path brief save uses) + `mergeDecisions`:
  decisions are auto-locked only when **nothing** is locked yet (0/7); any existing user lock is
  kept verbatim; `stackLock` is filled from the platform only when it was empty.
- `src/lib/project-repair.ts` (new) — DB wrapper `repairProjectDefaults(ideaId)`: loads the idea,
  its project (platform, stackLock, techDecisions, StitchPrompt), the Refined Brief and features,
  builds one `briefText`, applies `computeProjectRepair` and writes only the fields that changed
  (idempotent no-op when the project already agrees). Never throws into the caller.
- Call sites: `GET /api/docs` (Docs page load — runs inside `Promise.all` before the page fetches
  `/api/projects/:id`, so the header, Locked Decisions panel and consistency check all read the
  repaired values on the first render) and both doc-pack entry points (`getDocPackStatus` and
  `runDocPack`) so Finish pack also starts — and generates the missing docs — with the repaired
  platform + locked decisions injected.

**Files**: `src/lib/platforms.ts`, `src/lib/decisions.ts`, `src/lib/project-repair.ts` (new),
`src/app/api/docs/route.ts`, `src/lib/doc-pack.ts`, `scripts/platform-decisions-test.mjs`.

**Tests**: `npx tsc --noEmit` exit 0. `node scripts/platform-decisions-test.mjs` 51/51 pass (new:
Mac/native signals, `repairPlatform` null/web/mobile/keep cases, Duka + Dardo repair plans,
0/7 → locked decisions via the same `deriveDecisions`, user locks + stack lock never overwritten,
already-correct project is a no-op, source guards for the Docs-load / pack-start calls). Full
battery re-run — all ALL PASS.

**Live-test steps for Ziggy**
1. Open Duka Docs (no click): header reads **Android + iOS native**, Locked Decisions shows locked
   values (was 0/7), one database (PostgreSQL) named. Reload — nothing is re-written (no-op).
2. Same on zero / Chama (Android) and Dardo (Mac): header is native, decisions > 0.
3. Click Finish pack once → the docs generated now name the same database/stack (no contradictions
   in the Consistency audit).


---

## Round 2 — TASK 3: Coverage must auto-refresh, not wait for the Analyze click (2026-12-24)

**Root cause**
- Coverage verdicts were persisted under `Project.coverageAi[versionKey]` with no record of WHAT
  they judged (which screens/features). The Design page only loaded them; nothing compared them
  with the current screens, so after screens were imported, synced or lint-fixed (in-place content
  update — same file name and timestamp) or after the feature list changed, the old verdicts stayed
  on screen (Duka/Dardo showed a stale 7/8) until Ziggy clicked "Analyze with AI". The client also
  persisted the results itself with a read-modify-write PATCH, so a concurrent update could clobber
  the map.

**Fix**
- `src/lib/coverage-match.ts`: `coverageSignature(features, screens)` hashes the feature list plus
  each screen's filename, timestamp AND content (an in-place edit counts as a change);
  `selectCoverageScreens(screens, versionKey)` is the one version-picking rule (requested batch,
  else newest, else "legacy").
- `src/app/api/design/analyze-coverage/route.ts`: uses `selectCoverageScreens`, computes the
  signature of exactly what it judged, and persists `coverageAi[versionKey] = { sig, at, results }`
  itself (reason text trimmed to fit the column — never a sliced JSON). Returns
  `{ results, sig, versionKey }`.
- `src/app/api/design/coverage-status/route.ts` (new, cheap GET, no AI): compares the stored
  `sig` with the live signature for the requested version and answers
  `{ fresh, sig, versionKey, screens, features, storedAt }`.
- `src/app/stitch/[projectId]/[ideaId]/page.tsx`:
  - loads both the new `{ results }` shape and the legacy index map from `coverageAi`;
  - `analyzeWithAi({ silent })` no longer PATCHes the project (the route persists), returns boolean
    and stays quiet on auto failures;
  - new effect: on Design load, on version switch, and after every uploads reload/refresh
    (`coverageTick` bumped in `loadUploads`, `refreshUploads` — sync, Stitch import, lint-fix
    generation, ZIP upload — and `uploadFile`) it asks `coverage-status`; when `fresh === false` it
    runs the analysis once for that screens snapshot (guarded per signature, never loops, never
    repeats on failure until something changes). The Analyze button still works manually.

**Files**: `src/lib/coverage-match.ts`, `src/app/api/design/analyze-coverage/route.ts`,
`src/app/api/design/coverage-status/route.ts` (new),
`src/app/stitch/[projectId]/[ideaId]/page.tsx`, `scripts/coverage-match-test.mjs`.

**Tests**: `npx tsc --noEmit` exit 0. `node scripts/coverage-match-test.mjs` 36/36 pass (new:
signature stability + change on re-import/edit/feature change/added screen, version selection
cases, source guards for server persistence, freshness comparison, auto-run and uploads-refresh
triggers). Full battery re-run — all ALL PASS.

**Live-test steps for Ziggy**
1. Open Duka Design (no click): coverage shows 8/8 (the stale 7/8 is replaced by an automatic
   analysis). Reload again — no analysis runs, verdicts stay (fresh signature).
2. Same on Dardo: 8/8 with no click.
3. Import/sync new screens or send lint fixes → the coverage audit refreshes by itself once the
   screens land; the Analyze button still re-runs on demand.


---

## Round 2 — final summary (2026-12-24)

- Commits (main, pushed):
  - R2-T1 — Docs pack: length-capped ladder (16k ceiling, compact early, 3-way split+stitch),
    reasoning accept logging, ready docs never regenerated
  - R2-T2 — Existing projects: repair platform (Mac/native signals) + auto-lock 0/7 decisions on
    Docs load and pack start
  - R2-T3 — Coverage auto-refresh: content signature, coverage-status check, server-side
    persistence, auto re-analysis on load / uploads refresh
- No schema changes, no migrations, no new UI, no secrets. Round 1 behaviour untouched:
  crawler intake, PRD regeneration, audit auto-update, export honesty, lint fix, coverage matcher
  all still pass their tests (full battery ALL PASS after each commit).
- Not verifiable from this machine (no prod DB / AI key here): the live Duka/Dardo/zero/Chama
  checks listed per task above. Ziggy live-retests Duka Docs with one Finish-pack click; Duka and
  Dardo Design open should show 8/8 coverage and the native header/decisions on Docs.

---

## Round 3 — TASK 1: SYNC_SPEC still dies `finish_reason=length` (2026-12-24)

**Root cause**
- SYNC_SPEC was the only doc still failing (`no usable text after 4 attempts
  (finish_reason=length)` on Duka). Its prompt was the largest: the full Approved Idea + full
  canonical features + full stack lock + full locked decisions + full Refined Brief (12k) + Stitch
  design prompt + condensed uploads, and the instructions asked for ~10 wide sections. A reasoning
  model spent the whole reply budget thinking about that prompt; the ladder only split this kind on
  attempt 3 and still sent whole-document requests on plans 1–2.
- The `[docgen] failed` summary logged finish_reason / content / reasoning length per attempt but
  not usage tokens, so the broken attempt could not be tied to the provider's budget use in one line.

**Fix**
- `src/lib/doc-health.ts`
  - `ALWAYS_SPLIT_KINDS = { "SYNC_SPEC" }`: SYNC_SPEC splits into **2 halves from attempt 1** — every
    plan is compact + split + final-only nudge (8,192 → 16,384 → 12,288 tokens; fallback model also
    split). No whole-document SYNC_SPEC request is ever made.
  - `SPLIT_PARTS.SYNC_SPEC` reduced to **two halves** (part 1: local DB/schema + outbox queue +
    conflict rules; part 2: deletes/tombstones, encryption/cache/background limits, offline UX +
    airplane-mode test plan), so `splitInstruction` now emits "PART 1 of 2" / "PART 2 of 2".
  - `LadderResponse` / `LadderAttempt` carry `promptTokens` + `completionTokens`, and the
    "accepted" record keeps the provider response so usage is not dropped.
- `src/lib/constants.ts` — SYNC_SPEC instructions capped to exactly 6 terse sections ("context
  summary, not every document repeated", one short paragraph/table each, no preamble/repetition).
- `src/lib/docgen.ts`
  - `buildDocMessages`: for SYNC_SPEC the context is a **summary** — title, pitch, capped features
    (25), audience, monetization, platform line, stack lock + locked decisions only. No Refined
    Brief, no Stitch design prompt, no uploaded screens.
  - temperature **0.3** for SYNC_SPEC (0.7 elsewhere), on both the recovery ladder and the stream
    path (`src/app/api/docs/generate/route.ts`).
  - per-attempt evidence log: `[docgen] attempts kind=… #1 accepted finish=stop usage=320/640
    content=… reasoning=…` (and `[ai] … finish_reason=… prompt_tokens=… completion_tokens=…
    content_len=… reasoning_len=…` remains per provider call); the failure summary line includes the
    same fields.

**Files**: `src/lib/doc-health.ts`, `src/lib/docgen.ts`, `src/lib/constants.ts`,
`src/app/api/docs/generate/route.ts`, `scripts/docgen-recovery-test.mjs`.

**Tests**: `npx tsc --noEmit` exit 0. `node scripts/docgen-recovery-test.mjs` ALL PASS (new:
SYNC_SPEC 2 halves + PART 1/2 of 2, compact+split+nudge from plan 1, every SYNC_SPEC plan splits,
instructions capped, usage tokens + finish_reason recorded on the attempt, source guards for the
summary prompt / 0.3 temperature / per-attempt usage log). Full battery re-run — all ALL PASS.

**Live-test steps for Ziggy**
1. Duka Docs → click **Finish pack once**. Expect **18/18** in that click (SYNC_SPEC generated from
   two short halves and stitched).
2. Server log shows `[docgen] attempts kind=SYNC_SPEC … #1 … finish=… usage=p/c … reasoning=…`
   per attempt; if a reply is still capped you can read finish_reason, usage tokens and reasoning
   length for each attempt from that line (plus the `[ai]` line per provider call).
3. Nothing else regenerated — already-ready docs stay untouched.

**Commit**: see git log (R3-T1).

---

## Round 3 — TASK 2: Speech must lock as N/A for non-voice apps (2026-12-24)

**Root cause**
- `deriveDecisions` only set `speech` when the brief matched a voice keyword, so a non-voice app
  (Duka, a stock-alert app) stayed at **6/7 locked** with speech undecided. The Decisions panel
  then offered the speech suggestions ("Cloud STT/TTS (Google Cloud)", "On-device STT/TTS") on a
  project with no voice feature.
- `computeProjectRepair` auto-locked decisions only when **0/7** were locked, so projects already
  auto-locked at 6/7 (Duka after round 2) were never topped up with the missing speech key.
- Detection counted any doc line containing "speech-to-text"/"STT"/"TTS" as a speech claim, even
  when the line said the app has **no** speech feature — so a non-voice doc could still show
  "Cloud STT/TTS (Google Cloud)" in the detected values.

**Fix**
- `src/lib/decisions.ts`
  - `NO_VOICE_DECISION = "None — no voice feature"` (added to the speech suggestions list).
  - `deriveDecisions`: **always** sets `speech` — voice apps still get the cloud/on-device choice
    (`On-device STT/TTS` when offline, else `Cloud STT/TTS (Google Cloud)`); every other app locks
    `"None — no voice feature"`. Voice keywords now also include `speak`/`stt`/`tts`.
  - `computeProjectRepair` uses `mergeDecisions(existing, deriveDecisions(platform, briefText))`
    exactly like brief save: existing user locks are kept verbatim, **missing** keys are filled —
    Duka's 6/7 becomes 7/7 with speech N/A.
  - `detectDecisions` / `mentionIsDismissed`: negated speech lines ("Speech-to-text is not
    included", "No speech-to-text or voice commands", "Google Cloud STT/TTS is not used",
    "no voice feature") are not counted as speech claims; a doc that genuinely names speech still
    flags against the N/A lock.
- No UI redesign: the Decisions panel reuses the existing 7-row grid and suggestion list.

**Files**: `src/lib/decisions.ts`, `scripts/platform-decisions-test.mjs`, `scripts/detector-test.mjs`.

**Tests**: `npx tsc --noEmit` exit 0. `platform-decisions-test` ALL PASS (non-voice → speech N/A on
mobile + web, voice still gets cloud/on-device, Duka repair 7/7, 6/7 project gains the missing
speech key with locks kept, user locks never overwritten, already-correct no-op).
`detector-test` ALL PASS (new: negated speech lines under the N/A lock → no claim; real speech
mention still conflicts; N/A lock agrees with neither cloud nor on-device). Full battery re-run —
all ALL PASS.

**Live-test steps for Ziggy**
1. Open Duka Docs (no click): Locked Decisions shows **7/7**, Speech mode locked to
   **None — no voice feature**; no Google Cloud speech suggestion/value anywhere.
2. Docs that mention speech only to say "not included / not used" no longer show a speech conflict.
3. If any old doc genuinely still names Cloud STT/TTS, the audit names that doc — **Fix now**
   regenerates it with the N/A decision.

**Commit**: see git log (R3-T2).

---

## Round 3 — TASK 3: Audit false positives (15 issues) — rejected alternatives, stack discipline, API auth/RLS (2026-12-24)

**Root cause**
- The detector only excused a non-locked technology when the SAME line also named the locked value
  (`overridden`) or carried "design label" wording. Docs that name Node.js + Express, Flutter or
  MongoDB to **reject or compare** them — "Flutter was rejected…", "MongoDB is not used…",
  "Node.js + Express is not needed…", a "Rejected alternatives" section, "Alternatives considered:
  …" — were still counted as stack claims, so the consistency audit reported 15 issues against the
  locked Supabase / React Native / PostgreSQL stack.
- `consistency.ts` `enginesIn()` bypassed the detector entirely (raw `ENGINE_TO_CANONICAL` regex),
  so even an excused MongoDB line still made the database-agreement check disagree across docs.
- The docgen prompts did not forbid naming non-locked technologies outside a rejected-alternatives
  section, and the API_SPEC prompt never required the auth header or an RLS section for a Supabase
  backend.

**Fix**
- `src/lib/decisions.ts`
  - Dismissal rule (shared): `rejectedLineFlags` marks lines inside a "Rejected alternatives" /
    "Alternatives considered" / comparison / not-used section and lines that open with a rejection
    label ("Rejected: …", "Alternatives considered: …"); `mentionIsDismissed` excuses a mention in
    its own clause when it is negated/compared ("not used", "instead of", "rather than", "unlike",
    "compared to", "vs", "no longer", "chosen over", "no …", "does not use …", "… is not needed /
    unnecessary / overkill / rejected / ruled out", "… (rejected)", "… were rejected" lists).
  - `detectDecisions` skips those mentions for every lock state (a rejected alternative is never a
    stack claim); genuine proposals still count and still conflict.
  - `techMentionsIn(content, patterns)` — the same dismissal-aware mention scan, exported.
- `src/lib/consistency.ts` — `enginesIn()` now calls `techMentionsIn(content, ENGINE_TO_CANONICAL)`,
  so the database-agreement and database-lock checks excuse exactly the same lines as the decision
  detector. Audit, export preview and zip README all call `checkConsistency` with the same lock, so
  the export contradiction count matches the audit by construction.
- `src/lib/docgen.ts` — system prompt now has **STACK DISCIPLINE**: name only locked-stack
  technologies; a non-locked technology may appear ONLY inside a section titled "Rejected
  alternatives" (one line each: name — why it was rejected), never as a proposal, recommendation or
  comparison in any other section. `stackLockBlock` and `techDecisionsBlock` carry the same exception.
  `STACK_SENSITIVE_KINDS` now includes `API_SPEC`, so Fix / Align regenerates it.
- `src/lib/constants.ts` — API_SPEC instructions require an **Authentication** section stating the
  protected-endpoint auth header (`Authorization: Bearer <access_token>`) and a **Row-Level Security
  (RLS)** section when the backend is Supabase (RLS on every table, per-table select/insert/update/delete
  policies, JWT → `auth.uid()` ownership, service-role-only operations), using only the locked stack.
- `src/app/docs/[ideaId]/page.tsx`, `src/app/export/[ideaId]/page.tsx`, `src/components/StackLockPanel.tsx`
  — `ALIGN_KINDS` kept in sync with `STACK_SENSITIVE_KINDS` (added `API_SPEC`).

**Files**: `src/lib/decisions.ts`, `src/lib/consistency.ts`, `src/lib/docgen.ts`,
`src/lib/constants.ts`, `src/app/docs/[ideaId]/page.tsx`, `src/app/export/[ideaId]/page.tsx`,
`src/components/StackLockPanel.tsx`, `scripts/detector-test.mjs`, `scripts/docgen-recovery-test.mjs`,
`scripts/audit-count-test.mjs`.

**Tests**: `npx tsc --noEmit` exit 0. `detector-test` ALL PASS (new: rejected-alternatives section,
comparison/negation sentences, genuine proposals still flag, engine extraction ignores rejected
MongoDB). `docgen-recovery-test` ALL PASS (new: STACK DISCIPLINE prompt wording, API_SPEC auth header
+ RLS + Supabase rules, API_SPEC stack-sensitive). `audit-count-test` ALL PASS (new: consistency uses
the detector dismissal rule; audit/export all call `checkConsistency`). Full battery re-run — all
ALL PASS.

**Live-test steps for Ziggy**
1. Open Duka Docs → Consistency audit: rejected/comparison mentions of Node.js + Express, Flutter and
   MongoDB no longer count; the count is **0** (or only real, named contradictions).
2. If a real contradiction remains, **Fix now** regenerates exactly the docs the audit names
   (API_SPEC included), with the locked stack and no non-locked technology outside a "Rejected
   alternatives" section.
3. Export page contradiction count equals the audit's count (same `checkConsistency` call).
4. Regenerated API_SPEC contains an Authentication section with `Authorization: Bearer <access_token>`
   and a Row-Level Security (RLS) section.

**Commit**: see git log (R3-T3).

---

## Round 3 — final summary (2026-12-24)

- Commits (main, pushed):
  - R3-T1 — SYNC_SPEC short summary prompt, 2-half split from attempt 1, temperature 0.3,
    per-attempt finish_reason / usage / reasoning-length logging
  - R3-T2 — Speech locks as "None — no voice feature" for non-voice apps; repair fills missing
    decision keys (Duka 6/7 → 7/7); negated speech mentions excused
  - R3-T3 — Detector + consistency audit excuse rejected alternatives/comparisons; stack-discipline
    prompt; API_SPEC auth header + RLS requirements; API_SPEC stack-sensitive for Fix/Align
- No schema changes, no migrations, no UI redesign, no new features, no secrets.
- Not verifiable from this machine (no prod DB / AI key): the live Duka checks per task above.
  Ziggy retests one Finish-pack click on Duka → 18/18, 7/7 decisions, audit 0 issues, export count
  matching the audit.

---

## Round 4 — TASK 1: Audit Fix must use the doc-health recovery ladder (2026-12-24)

**Root cause**
- The audit **Fix now** path (`fixDisagreements` in `src/app/docs/[ideaId]/page.tsx`, `fixNow` in
  `src/app/export/[ideaId]/page.tsx`) regenerated the docs named by the audit, but never asked for
  the strong recovery ladder: `DATABASE_SCHEMA` was regenerated with the normal plans and died
  `no usable text after 4 attempts (finish_reason=length)` — the same failure SYNC_SPEC had.
- Fix also added docs from the Decisions panel's `detected` values (`valueSources`) on top of the
  blocking issues, so 5 errors became **9 regenerated docs**; info/gap issues had no gate.
- The loop threw on the first failing doc (and on any 4xx), aborting the remaining docs and leaving
  the audit unchanged.

**Fix**
- `src/lib/doc-health.ts` — `attemptPlan(kind, { repair: true })`: the audit Fix ladder starts on
  the strongest rungs — compact prompt from attempt 1, **16,384-token ceiling**, long kinds split
  (DATABASE_SCHEMA/API_SPEC/TASKS: compact whole on plan 1, 3-section split on plan 2, split fallback
  model on plan 3; SYNC_SPEC: 2-half split at 16k from plan 1). Same `runRecoveryLadder` as Finish
  pack; stubs still rejected, reasoning still accepted only as a real doc.
- `src/lib/docgen.ts` — `generateDocForIdea` / `generateDocContent` accept `repair` and pass it to
  `attemptPlan`; previous length-cap escalation (`escalate` / `minIndex`) still applies.
- `src/app/api/docs/generate/route.ts` + `src/app/api/docs/align/route.ts` — read
  `body.repair === true` and pass it to `generateDocForIdea` (both routes Fix can call).
- `src/lib/audit-fix.ts` (new, pure) — `fixKindsFor(issues)`: unique doc kinds from **blocking**
  (error) issues only (info/gap notes never trigger AI regeneration, one doc regenerated once);
  `formatFixSummary(results)`: per-doc success count + named `Failed: KIND — reason` line.
- `src/app/docs/[ideaId]/page.tsx` + `src/app/export/[ideaId]/page.tsx` — Fix uses `fixKindsFor`,
  sends `repair: true`, runs one retry per doc, records a result for every doc (a failure is named
  and the rest continue), then re-runs the audit (`loadAll()` / `onRecheck()`) and shows the
  per-doc summary. No UI redesign — existing Fix card text/error/result lines only.

**Files**: `src/lib/doc-health.ts`, `src/lib/docgen.ts`, `src/app/api/docs/generate/route.ts`,
`src/app/api/docs/align/route.ts`, `src/lib/audit-fix.ts` (new),
`src/app/docs/[ideaId]/page.tsx`, `src/app/export/[ideaId]/page.tsx`,
`scripts/docgen-recovery-test.mjs`, `scripts/audit-count-test.mjs`, `REPORTS.md`.

**Tests**: `npx tsc --noEmit` exit 0. `docgen-recovery-test` ALL PASS (new: repair ladder shape for
long / SYNC_SPEC / normal / fallback, minIndex escalation, simulation where the compact whole-doc
attempt hits length and the split plan stitches a complete doc). `audit-count-test` ALL PASS (new:
5 errors with duplicate/info docs → unique blocking docs only; info-only → zero steps; per-doc
summary names failures + reasons; source guards for `repair: true`, route threading, per-doc
results without `throw`, re-run audit). Full battery re-run — all ALL PASS.

**Live-test steps for Ziggy**
1. Duka Docs → click **Fix now** once. Watch the step label: only docs named by error issues are
   regenerated (not 9), each via the repair ladder (compact + 16k, long kinds split).
2. If DATABASE_SCHEMA (or any doc) still fails, the pass continues and the Fix card names it:
   `Failed: DATABASE_SCHEMA — <reason>`. Docs stay 18/18 (a failed doc is never overwritten).
3. At the end the audit re-runs automatically; successful docs' errors disappear.

**Commit**: see git log (R4-T1).

---

## Round 4 — TASK 2: Detector — offline SQLite local cache + speech-None mentions (2026-12-24)

**Root cause**
- `enginesIn()` / the decision detector counted **any** SQLite mention as a database claim. A doc
  saying "PostgreSQL (Supabase) in the cloud + SQLite on-device local cache" produced a database
  set `{PostgreSQL, SQLite}` while a doc saying only "PostgreSQL" produced `{PostgreSQL}` — the
  database-agreement check then reported "Database differs across documents". `valueAgreesWithLock`
  also returned `true` for SQLite unconditionally, so a doc claiming SQLite as the primary database
  never flagged against a PostgreSQL lock.
- Under a `None — no voice feature` speech lock, N/A-style mentions ("Speech-to-text: N/A",
  "On-device STT: none", "STT/TTS: not applicable", "Speech-to-text is not a feature") were still
  counted as speech claims because the negation excusal did not recognise N/A / none verdicts.

**Fix**
- `src/lib/decisions.ts`
  - `isLocalSqliteLayerMention(line, at, len)`: SQLite with a local/on-device/cache/offline cue (and
    not claimed as the primary/cloud database) is the on-device layer of an offline-first design —
    excused in both `detectDecisions` and `techMentionsIn`.
  - `valueAgreesWithLock("database", "SQLite", locked)`: agrees only with a SQLite lock; a bare
    SQLite claim as the primary/cloud database disagrees with a PostgreSQL/Supabase lock.
  - `mentionIsDismissed`: recognises N/A / none / not-applicable verdicts in the clause around a
    mention (`Speech-to-text: N/A`, `On-device STT: none`, `STT/TTS: not applicable`) and
    "not a feature / not a requirement / not a choice" wording; rejected/negated mentions already
    excused. Speech locked `None` now flags only docs that genuinely propose STT/TTS.
- `src/lib/consistency.ts` — the foreign-engine check no longer exempts SQLite blindly: local-cache
  SQLite is filtered out by `techMentionsIn`, a primary/cloud SQLite mention survives and flags.
  Genuine on-device STT proposals still produce a blocking speech lock issue, so **Fix now**
  regenerates that doc through the Task-1 repair ladder with the lock applied.

**Files**: `src/lib/decisions.ts`, `src/lib/consistency.ts`, `scripts/detector-test.mjs`,
`REPORTS.md`.

**Tests**: `npx tsc --noEmit` exit 0. `detector-test` ALL PASS (new: offline combo has no SQLite
value and no conflict, local-cache-only line adds no database claim, primary/cloud SQLite still
flags, engine extraction drops local SQLite but keeps primary SQLite; N/A / none / rejected speech
mentions add no claim under the None lock; a stale doc genuinely proposing on-device STT still
flags with `valueSources` so Fix can target it; SQLite primary disagrees with a Supabase lock,
agrees with a SQLite lock). Full battery re-run — all ALL PASS.

**Live-test steps for Ziggy**
1. Duka Docs: docs describing "PostgreSQL (Supabase) + SQLite local cache" no longer show a
   database conflict.
2. Speech `None — no voice feature`: "no speech/voice feature", "N/A", "none", "rejected" lines no
   longer flag; a stale doc that genuinely proposes on-device STT is named by the audit and
   regenerated by **Fix now** with the lock applied.

**Commit**: see git log (R4-T2).

---

## Round 4 — TASK 3: MASTER_PROMPT endpoint info issues (7) → one grouped info note (2026-12-24)

**Root cause**
- The endpoint-agreement check pushed one `gap` issue per API_SPEC resource missing from
  MASTER_PROMPT (`/auth`, `/rest`, `/functions`, `/shops`, `/products`, `/stock_movements`, `/sync`
  → 7 separate issues). They were info severity but cluttered the audit and sat in the same list
  as errors, confusing the Fix path.

**Fix**
- `src/lib/consistency.ts` — all API_SPEC-only resources are reported as **one grouped `gap`
  (info) note**: `Endpoints defined in API_SPEC but not mentioned in MASTER_PROMPT: /auth, /rest, …
  Informational — the master prompt summarises the API surface.` It stays informational, so it
  never blocks and never triggers a Fix regeneration (`fixKindsFor` reads blocking issues only).
  `onlyInMaster` remains blocking — a real endpoint claimed by the master prompt with no API_SPEC
  definition is a contradiction.
- Audit, export preview and zip README all call the same `checkConsistency`, so the export
  contradiction count and other-audit-notes list match the audit (one grouped info at most).

**Files**: `src/lib/consistency.ts`, `scripts/audit-count-test.mjs`, `REPORTS.md`.

**Tests**: `npx tsc --noEmit` exit 0. `audit-count-test` ALL PASS (new: grouped endpoint note
present, no per-resource info loop, audit/export share `checkConsistency`). Full battery re-run —
all ALL PASS.

**Live-test steps for Ziggy**
1. Duka Docs → Consistency audit: the 7 endpoint notes collapse into **1 grouped info** line
   (or none when the master prompt mentions them). Fix now is no longer offered for that info note.
2. Export page → contradiction count equals the audit; the grouped note appears under other audit
   notes.

**Commit**: see git log (R4-T3).

---

## Round 4 — final summary (2026-12-24)

- Commits (main, pushed):
  - R4-T1 — Audit Fix uses the doc-health repair ladder (compact + 16k + split long kinds), only
    blocking-error docs regenerated (no info, no duplicate docs), per-doc failure isolation with
    named results, audit re-checked at the end
  - R4-T2 — Detector excuses SQLite as an on-device/local cache next to PostgreSQL (flags only
    primary/cloud SQLite); speech-None lock excuses N/A / none / rejected / "no speech feature"
    mentions and still flags genuine on-device STT proposals for Fix
  - R4-T3 — MASTER_PROMPT endpoint info issues grouped into one informational (gap) note; never
    blocks or triggers Fix; export matches the audit
- No schema changes, no migrations, no UI redesign, no new features, no secrets.
- Not verifiable from this machine (no prod DB / AI key): Ziggy retests Duka **Fix now** once —
  only error docs regenerate, DATABASE_SCHEMA completes via split/16k ladder, any failure is named
  per doc, audit re-checks at the end, docs stay 18/18, at most 1 grouped endpoint info note.

---

## Round 5 — TASK 1: Repair timeout must fit the ladder (2026-12-24)

**Root cause**
- Round 4's repair ladder gave normal kinds (ARCHITECTURE, BUILD_GUIDE) a 70s first attempt and a
  90s second attempt. The AI fetch's own `AbortSignal.timeout` fired first — the error surfaced as
  `The operation was aborted due to timeout` and the doc failed even though the ladder still had
  rungs and the route (`maxDuration = 300`) still had time. The overall repair deadline was the
  normal 240s, and a split plan could spend the whole remaining budget on its first part, starving
  the later parts.

**Fix**
- `src/lib/doc-health.ts`
  - `REPAIR_DEADLINE_MS = 285_000` (fits inside the 300s route cap, leaving room to save).
  - Repair plans resized to fit that budget: normal kinds (ARCHITECTURE/BUILD_GUIDE/…) are compact
    **+ 16,384 tokens from attempt 1** with a **180s** timeout, then **105s** for attempt 2 (185s
    more headroom than before); long kinds split (3 sections × 16,384 × 90s = 270s) from attempt 1;
    SYNC_SPEC splits 2 halves × 16,384 × 130s (260s); fallback model plans fit the same way.
  - `ladderCallTimeout()`: split parts share whatever budget remains evenly across the parts left
    (`remaining / partsLeft`, capped by the plan timeout) so an early part cannot starve later
    parts or the next rung.
  - `attemptSummary()`: one shared per-attempt telemetry formatter (plan, outcome, finish_reason,
    usage, content length, reasoning length, note).
- `src/lib/docgen.ts`
  - `generateDocContent` uses `REPAIR_DEADLINE_MS` for `repair` (240s otherwise) and calls
    `ladderCallTimeout` for every attempt.
  - No client fetch timeout exists to shorten (`apiFetch` has no abort); the server route stays
    `maxDuration = 300` and the repair ladder finishes within 285s.

**Files**: `src/lib/doc-health.ts`, `src/lib/docgen.ts`, `scripts/docgen-recovery-test.mjs`,
`REPORTS.md`.

**Tests**: `npx tsc --noEmit` exit 0. `docgen-recovery-test` ALL PASS (new: repair long/normal/
SYNC_SPEC/fallback plan shapes + timeouts, plan timeout sums ≤ 285s, per-part budget sharing,
simulation where a split rung fails and the next rung stitches a complete doc). Full battery re-run
— all ALL PASS.

**Live-test steps for Ziggy**
1. Duka Docs → **Fix now** once: ARCHITECTURE and BUILD_GUIDE now run compact+16k with a 180s
   first attempt and finish instead of aborting at 70/90s.
2. A split doc's parts share the remaining 285s budget (no early part exhausting the clock).
3. If a rung times out, the ladder still has time for the next rung; a doc never dies on abort while
   rungs remain within the budget.

**Commit**: see git log (R5-T1).

---

## Round 5 — TASK 2: Repair prompt must hard-enforce locked decisions (2026-12-24)

**Root cause**
- Round 4's regenerated FOLDER_STRUCTURE introduced NEW audit errors: `Render` vs locked `EAS`
  and `On-device STT` vs speech `None`. The repair prompt only carried the generic stack/decision
  blocks — it did not list the exact audit violations as a forbidden-as-choice list, and nothing
  validated the candidate before `saveDocWithSnapshot()` overwrote the good doc.
- The speech detector also matched bare `on-device` / `local` (so "on-device local cache" read as
  on-device STT), which would flag a SQLite-local-cache repair prompt.

**Fix**
- `src/lib/consistency.ts` — lock issues now carry structured `violation { key, locked, values }`
  (Render → hosting EAS; On-device STT/TTS → speech None; SQLite primary → database PostgreSQL) for
  the repair prompt; imports switched to relative `.ts` so the audit/guard are unit-testable.
- `src/lib/decisions.ts`
  - `detectLockViolations(content, locked)` — exact detector rule for a candidate document.
  - Speech patterns tightened: an on-device/local speech term is required for "On-device STT/TTS";
    bare "on-device local cache" no longer counts as speech; broad pattern matches STT/TTS/
    speech-to-text/text-to-speech/speech recognition only (plus dismissal rules).
- `src/lib/audit-fix.ts` — `forbiddenChoicesForKind(issues, kind)` derives the deduped
  forbidden-as-choice list from the blocking audit issues naming that doc.
- `src/lib/repair-guard.ts` (new, pure) — `checkRepairCandidate()` runs the detector on the
  candidate AND compares blocking audit issues before vs after: returns lock violations + any NEW
  blocking audit error (message multiset) so the candidate only ever shrinks the audit;
  `describeRepairRejection()` names each violation; `repairForbiddenChoices()` merges audit-issue
  values with the current doc's own detector violations.
- `src/lib/docgen.ts`
  - `buildDocMessages` accepts `repair` / `forbidden` / `repairFeedback` and injects a **HARD LOCK
    ENFORCEMENT — AUDIT REPAIR** block: locked decisions listed verbatim, an explicit FORBIDDEN AS A
    CHOICE list (e.g. `Render — FORBIDDEN as the Hosting / deploy choice (locked: EAS)`,
    `SQLite as the primary/cloud database — only the local/on-device cache is allowed`), and the
    previous rejected attempt's violations when retrying.
  - `generateDocForIdea` (repair only) loads the audit context, sends the forbidden list, validates
    the candidate with `checkRepairCandidate` BEFORE saving, retries once with the violation named
    as feedback, and if it still violates the lock or adds a new audit error **throws without
    saving** (previous doc kept).

**Files**: `src/lib/consistency.ts`, `src/lib/decisions.ts`, `src/lib/audit-fix.ts`,
`src/lib/repair-guard.ts` (new), `src/lib/docgen.ts`, `scripts/repair-guard-test.mjs` (new),
`scripts/docgen-recovery-test.mjs`, `package.json`, `REPORTS.md`.

**Tests**: `npx tsc --noEmit` exit 0. `repair-guard-test.mjs` (new, `npm run test:repair`) ALL PASS
(dirty FOLDER_STRUCTURE emits Render + On-device STT violations; forbidden list derived from issues
+ own doc; candidate with violations rejected, clean repair passes and shrinks the audit; candidate
introducing a new endpoint error rejected; SQLite local cache allowed vs primary SQLite violation;
endpoint info ≤1 grouped note; Duka SQLite shape has no database false error).
`docgen-recovery-test` ALL PASS (new guards: hard-lock prompt block + forbidden list, validation
before save with retry feedback, forbidden choices loaded from audit, attemptSummary fields). Full
battery re-run — all ALL PASS.

**Live-test steps for Ziggy**
1. Fix now on Duka: the regenerated FOLDER_STRUCTURE/ARCHITECTURE prompts list locked decisions
   verbatim plus Render / On-device STT/TTS as forbidden-as-choice.
2. If a regenerated doc still names a forbidden value or adds a new audit error, it is retried once
   with the violation named; if it still fails, the doc is not overwritten and the Fix card names it.
3. No new audit errors appear after Fix; audit errors only shrink.

**Commit**: see git log (R5-T2).

---

## Round 5 — TASK 3: Convergence + repeated-failure telemetry (2026-12-24)

**Root cause**
- A repair that failed on a doc reported only the raw error (or the abort text) with no attempt
  telemetry; a doc failing again on the next Fix run looked identical to the first failure, so the
  UI/report could not show that it failed twice or why.
- Convergence also depended on the candidate being rejected when it did not shrink the audit; that
  guard now exists (R5-T2), and the repair ladder now completes within budget (R5-T1).

**Fix**
- `src/lib/docgen.ts`
  - `generateDocContent` appends the shared `attemptSummary()` telemetry to every failure path
    (`… [attempts: #1 error finish=… usage=… content=… reasoning=… note="…"; …]`), including the
    transport/timeout error, truncated-doc and no-usable-text errors.
  - `generateDocForIdea` (repair only) reads the previous `DocGeneration` row (`status`, `error`,
    `attempts`): when the previous run **also failed**, the new failure message is prefixed
    `Repeated failure across Fix runs (previous: <previous reason>): …` and rethrown, and the
    combined reason is persisted on `DocGeneration.error` — the Fix card (`Failed: KIND — reason`),
    the Docs/Export failure reporting and the pack status all surface the exact reason plus attempt
    telemetry for the repeated failure.
  - Validation rejection (`Repair rejected for KIND (not saved — previous version kept): …`) also
    carries the combined attempt telemetry, so a doc that cannot satisfy the lock is named with
    its violations instead of being saved.
- No schema change: the existing `DocGeneration.error` / `attempts` columns carry the telemetry.

**Files**: `src/lib/docgen.ts`, `scripts/docgen-recovery-test.mjs`, `scripts/repair-guard-test.mjs`,
`REPORTS.md`.

**Tests**: `npx tsc --noEmit` exit 0. `repair-guard-test` ALL PASS (new: convergence — clean
FOLDER_STRUCTURE repair leaves 0 blocking errors on the Duka-shaped doc set; a partial fix that
swaps On-device STT for cloud STT is rejected under speech None). `docgen-recovery-test` ALL PASS
(new: failure telemetry appended + repeated failure marker + combined telemetry in the validation
rejection). Full battery re-run (incl. new `test:repair`) — all ALL PASS.

**Live-test steps for Ziggy**
1. Duka Docs → **Fix now** once: errors only shrink or clear (a locked-stack violation or new audit
   error rejects the candidate, retries once with the violation named, and never overwrites the
   doc); audit converges to 0 errors + ≤1 grouped endpoint info; docs stay 18/18.
2. Click Fix now again if needed: any doc that failed both runs is reported as
   `Failed: KIND — Repeated failure across Fix runs (previous: …): … [attempts: …]` with the exact
   finish_reason/usage/reasoning telemetry per attempt.
3. Export contradiction count matches the audit.

**Commit**: see git log (R5-T3).

---

## Round 5 — final summary (2026-12-24)

- Commits (main, pushed):
  - R5-T1 — Repair timeout fits the ladder: 285s repair budget inside the 300s route, compact+16k
    first attempt 180s + 105s second for normal kinds, split-from-attempt-1 for long kinds,
    `ladderCallTimeout` shares the remaining budget across split parts
  - R5-T2 — Repair prompt hard-enforces locked decisions: locked decisions verbatim + audit-derived
    forbidden-as-choice list; pre-save candidate guard (detector violations + new audit errors),
    one retry with the violation named, never saves a violating/new-error doc
  - R5-T3 — Convergence + repeated-failure telemetry: per-attempt telemetry appended to failures,
    `Repeated failure across Fix runs` with previous reason persisted/surfaced in UI/report
- No schema changes, no migrations, no UI redesign, no new features, no secrets.
- Not verifiable from this machine (no prod DB / AI key): Ziggy retests Duka **Fix now** once —
  ARCHITECTURE + BUILD_GUIDE complete, no new errors appear, audit 0 errors + ≤1 grouped info,
  docs stay 18/18.

---

## Round 6 — TASK 1: BUILD_GUIDE is a long kind: split + word cap (2026-12-24)

**Root cause**
- Round 5 live: BUILD_GUIDE regenerated as a **whole-document** repair request and produced 6,940
  words (`content=46052`, `reasoning=16119`), hitting `finish_reason=length` and failing the stub
  guard twice. Its instructions are 5,288 chars — twice the next-largest kind (RULES 2,662) — and
  the repair prompt had no output length cap, so the model wrote an exhaustive ~7k-word guide.

**Fix**
- `src/lib/doc-health.ts`
  - `LONG_SPLIT_KINDS` now includes **BUILD_GUIDE** (audit of instruction size + observed output:
    BUILD_GUIDE 5.3k instr chars / 6,940-word failure; every other kind ≤ 2.7k instr chars and
    MASTER_PROMPT/ARCHITECTURE completed cleanly in rounds 4–5; DATABASE_SCHEMA/API_SPEC/TASKS/
    SYNC_SPEC were already long kinds).
  - `SPLIT_PARTS.BUILD_GUIDE`: 3 sections — part 1 sections 1–6 (Workflow, Define, Research, AI Tool
    Choice, Environment Setup, Project Scaffolding); part 2 sections 7–11 (Documentation Set,
    Minimum Viable Docs, Giving AI Context, Build Loop, Vertical Slices); part 3 sections 12–16+
    (Structured Prompting, Testing, Review & Debug, Git Discipline, Deploy Pipeline, launch) with
    explicit ~900–1,200 words per part.
  - Repair plans now split BUILD_GUIDE on every rung (3 × 16,384 tokens × 90s = 270s ≤ 285s repair
    budget).
- `src/lib/docgen.ts` — the audit repair prompt carries a **LENGTH CAP (MANDATORY)**: BUILD_GUIDE
  `2,500–3,500 words total (about 900–1,200 words per part)`, other kinds `1,800–3,000 words total`
  — "complete every required section — complete sections over exhaustive detail; do not stop
  mid-section."

**Files**: `src/lib/doc-health.ts`, `src/lib/docgen.ts`, `scripts/docgen-recovery-test.mjs`,
`REPORTS.md`.

**Tests**: `npx tsc --noEmit` exit 0. `docgen-recovery-test` ALL PASS (new: BUILD_GUIDE in
LONG_SPLIT_KINDS, 3 split parts with PART 1/3..3/3 instructions, repair splits every plan at 16k,
3-part timing fits the 285s budget, repair prompt length-cap source guard). Full battery re-run —
all ALL PASS.

**Live-test steps for Ziggy**
1. Duka Docs → **Fix now**: BUILD_GUIDE is now generated in 3 concise parts (sections 1–6 / 7–11 /
   12–16) with a 2,500–3,500 word cap, so it finishes inside the output limit.
2. Audit: BUILD_GUIDE's SQLite-vs-PostgreSQL error clears (lock + validation enforced), leaving
   0 errors + the 1 grouped endpoint info; docs stay 18/18.

**Commit**: see git log (R6-T1).

---

## Round 6 — TASK 2: Stub guard must not reject huge near-complete docs blindly (2026-12-24)

**Root cause**
- `runRecoveryLadder` treated any `isStubDoc` result as a discard: a 6,940-word BUILD_GUIDE with a
  cut final line / open code fence was recorded `stub (6940 words)` and retried — with the **same
  whole-document 16k plan** on attempt 2 — so the model produced another 6,900-word cut doc and the
  doc failed after two identical attempts (`#1 stub finish=length …; #2 stub finish=length …`).
- Telemetry had no strategy field, so a repeated strategy could not be distinguished from a
  strategy change.

**Fix**
- `src/lib/doc-health.ts`
  - `LARGE_DOC_WORDS = 1500`; `salvageTruncatedDocument(content)` rescues a huge document that hit
    the length limit: drops the unfinished final section(s) at the last heading boundary (or trims
    an incomplete tail) while staying above `LARGE_DOC_WORDS`, validates with `isStubDoc`, and
    appends an honest truncation note (`> Note: the model reached its output limit; …`). A small
    cut stub is never salvaged.
  - `runRecoveryLadder`: when `isStubDoc` is true but `finish_reason === "length"`, tries salvage
    before rejecting; acceptance records `salvaged truncated doc: …`. A huge document accepted at
    the output limit also gets the truncation note. No blind discard → no identical retry.
  - **Strategy telemetry + strategy change**: `DocAttemptPlan.shorten` + `planStrategy(plan)`
    (`compact-whole`, `compact-split`, `…-short`, `…-fallback`); every `LadderAttempt` records its
    strategy and `attemptSummary` prints it, so telemetry proves e.g. `compact-split` → `compact-
    split-short`. Repair plans mark every second/fallback rung `shorten: true` and `docgen` appends
    `SHORTER_RETRY_NUDGE` ("write the SHORTEST complete version — every required section complete,
    1–3 concise sentences/bullets each, never stop mid-section"), so the second attempt always
    changes strategy (split → shorter; whole → shorter; fallback model also differs).
- `src/lib/docgen.ts` — appends `SHORTER_RETRY_NUDGE` to the payload when `plan.shorten`.

**Files**: `src/lib/doc-health.ts`, `src/lib/docgen.ts`, `scripts/docgen-recovery-test.mjs`,
`REPORTS.md`.

**Tests**: `npx tsc --noEmit` exit 0. `docgen-recovery-test` ALL PASS (new: huge cut doc is
salvaged and keeps sections + truncation note, small cut stub never salvaged, ladder accepts a
`finish=length` huge doc on attempt 1 with a salvage note and no second call, attempt telemetry
shows the strategy change, every consecutive repair plan across BUILD_GUIDE/DATABASE_SCHEMA/
SYNC_SPEC/ARCHITECTURE/PRD changes strategy, second repair plan is the shorter retry, shorter
nudge wired in docgen). Full battery re-run — all ALL PASS.

**Live-test steps for Ziggy**
1. Duka Docs → **Fix now**: BUILD_GUIDE's 3 split parts stay inside the length cap; if any huge
   finish=length doc still arrives, it is salvaged through the last complete section (with the
   truncation note) instead of failing blindly.
2. If a retry is needed, the telemetry shows a different strategy (`compact-split` →
   `compact-split-short`), never an identical repeat; the shorter retry targets concise complete
   sections.
3. Audit 0 errors + 1 grouped info, docs 18/18.

**Commit**: see git log (R6-T2).

---

## Round 6 — final summary (2026-12-24)

- Commits (main, pushed):
  - R6-T1 — BUILD_GUIDE is a long split kind (3 sections, 16k/90s each, fits 285s) + repair prompt
    word cap (2,500–3,500 words for BUILD_GUIDE, 1,800–3,000 for others; complete sections over
    exhaustive detail); audit of observed/instruction lengths recorded in code + REPORTS.
  - R6-T2 — huge finish=length docs are salvaged (trim to last complete section + truncation note)
    instead of blindly rejected; attempts carry strategy telemetry and every consecutive repair
    plan changes strategy (shorter retry / fallback), with the shorter-retry nudge wired in docgen.
- No schema changes, no migrations, no UI redesign, no new features, no secrets.
- Not verifiable from this machine (no prod DB / AI key): Ziggy retests Duka **Fix now** once —
  BUILD_GUIDE completes in 3 capped parts, audit 0 errors + 1 grouped info, docs 18/18.


---

## Fix Pack 7 — TASK 2: Stitch generation finishes or fails honestly (2026-12-25)

**Root causes**
- `importScreensFromStitch` / `listProjectScreens` / `editExistingScreens` trusted SDK
  `list_screens` only. On LinguaTeach the Stitch canvas had all 7 screens while `list_screens`
  returned only sign-in (or nothing), so auto-import landed 1/7 and Sync kept reporting
  "no screens listed yet" even though the design existed.
- `stitch/progress` counted uploads only from `prompt.generatedBatchId`; when that was missing it
  showed 0/N despite HTML files in `stitch-<projectId>`. Sync also refreshed/never cleared the
  `generatingAt` claim consistently, so the page could stick on 0/7 or falsely say nothing ran.
- The generation route's resume path marked the job `completed` after importing any partial set
  without checking `expected` — a dead 1/7 generation could never resume the remaining screens;
  the page watcher returned on `progress.linked` without checking missing screens or showing an
  error reason.
- Lint-fix sends ignored the `runAutoGenerate` outcome, so a rejected/partial edit was not
  reported honestly.

**Fix**
- `src/lib/stitch-canvas.ts` — pure `canvasScreenIds()` returns distinct `/screens/` ids from
  `screenInstances` in canvas order (ignores design-system/asset entries).
- `src/lib/stitch.ts` — `collectAllProjectScreens()` treats the canvas as source of truth:
  lists screens via SDK, then fetches every canvas screen id missing from the list with
  `get_screen`, preserving canvas order + listed extras. Used by `importScreensFromStitch`,
  `listProjectScreens`, `editExistingScreens`, and base `runOn` recovery, so import/sync/edit see
  every canvas screen (all 7 on LinguaTeach).
- `src/app/api/stitch/progress/route.ts` — counts HTML uploads across both
  `prompt.generatedBatchId` and canonical `stitch-<stitchProjectId>` (max) so the counter matches
  files.
- `src/lib/stitch-progress.ts` — dead-generation detector `deadGenerationMissing()`; partial
  non-generating message is honest: "Stitch has X of Y screens — N missing and no generation is
  running…". `src/app/api/stitch/sync/route.ts` returns `deadGeneration` + `missing`, persists
  canonical `generatedBatchId`, refreshes the claim while developing, clears it when complete or
  dead; catch-path never labels an expected-but-missing project as "no screens".
- `src/app/api/stitch/generate/route.ts` — resume path only marks completed when imported count >=
  prompted screens; dead/partial resume logs the gap and continues generation in the same linked
  project (one auto-resume path).
- `src/app/stitch/[projectId]/[ideaId]/page.tsx` — watcher detects incomplete non-developing
  state, auto-resumes once via `/api/stitch/generate`, then reports the exact missing count +
  reason (`setError` + warn notice); manual Sync shows the honest incomplete message. Lint-fix
  send awaits `runAutoGenerate` and reports failure or canvas-retained=false plainly (single retry
  still verified by re-lint); manual sync no longer says "Everything is already up to date" for
  incomplete projects.
- `scripts/stitch-progress-test.mjs` — dead-generation + honest missing-message tests.

**Files**: `src/lib/stitch.ts`, `src/lib/stitch-canvas.ts`, `src/lib/stitch-progress.ts`,
`src/app/api/stitch/sync/route.ts`, `src/app/api/stitch/generate/route.ts`,
`src/app/api/stitch/progress/route.ts`, `src/app/stitch/[projectId]/[ideaId]/page.tsx`,
`scripts/stitch-progress-test.mjs`, `REPORTS.md`.

**Tests**: `npx tsc --noEmit` exit 0; `node scripts/stitch-progress-test.mjs` ALL PASS (new
dead-generation + honest-message checks); `node scripts/stitch-merge-test.mjs` ALL PASS.

**Live-test steps for Ziggy** (NEW LinguaTeach project Design)
1. Send to Stitch (auto): canvas-driven import pulls all prompted screens (7/7), counter matches
   files, no manual Sync.
2. If generation stops partial: watcher auto-resumes once; if still short, it names X of Y and the
   missing count + "no generation is running" instead of a vague toast.
3. Lint fix send: either applies + re-lint verifies, or reports the exact failure reason.

**Commit**: R7-T2.

---

## Fix Pack 7 — TASK 5: Duplicate collapse + all canvas screens (2026-12-25)

**Root causes**
- `importScreensFromStitch` / `editExistingScreens` still listed via SDK `list_screens`-
  derived screens only in some paths; the canvas could hold all screens (LinguaTeach 7) while
  import missed them. (Task 2 introduced `collectAllProjectScreens`; this task wires duplicate
  handling to that full canvas list.)
- Duplicate-title cards ("Subscription Paywall" original + edited revision) collapsed by keeping
  the LAST canvas index without knowing which revision was edited; no re-read verification, so a
  no-op/failed PATCH was reported as collapsed. Import also selected one screen per title before
  downloading, so it had no evidence which card was newest.
- Lint-fix edit retarget did not reconcile a minted revision card that appeared as a duplicate
  after the retarget, and the returned screen list could still include duplicates or originals.

**Fix**
- `src/lib/stitch-canvas.ts` — `canvasScreenIds()`; `planCanvasDedupe({instances, titlesById,
  preferIds})` keeps the preferred/newest revision id per title, reports duplicate titles
  (`duplicates: [{title, keptId, removed}]`); `pickNewestScreenIds()` picks one id per title with
  preferred revision ids first, else last.
- `src/lib/stitch-merge.ts` — pure `chooseNewestDuplicate(candidates, existingContent)` ranks
  duplicate-title HTML candidates: best lint rank → more content (edited copy such as the $6.99
  plan line) → locally matching copy (no churn) → last canvas card.
- `src/lib/stitch.ts`
  - Snapshot import now downloads **every candidate** of a duplicate title, picks the newest
    revision with `chooseNewestDuplicate`, imports only that copy, and passes its id as
    `preferIds` to canvas collapse. Canvas dedupe is done AFTER selection with a verified PATCH
    (full body then compact; re-read confirms count + zero residual duplicate groups; retries 3×),
    returning `duplicates` titles even when the PATCH cannot be verified.
  - `retargetCanvasToRevisions` learns revision titles, patches, re-reads, runs verified duplicate
    collapse preferring revision ids (so a minted new card is collapsed onto the edited screen),
    and only reports `verified` when the canvas really shows one card per title pointing at the
    revisions.
  - `editExistingScreens` returns one screen per title preferring the minted revision ids (so
    local rows get the updated Paywall, not the original), and `canvasRetained=false` if the
    retarget/duplicate check did not verify.
  - Sync/import routes forward `canvasDedupe.duplicates`; Design page reports
    "Collapsed N duplicate canvas screens in Stitch (Title)" on import/sync and warns when Stitch
    still holds duplicate cards.
- `scripts/stitch-merge-test.mjs` — new tests for `canvasScreenIds`, preferred-revision dedupe +
  duplicate report, `chooseNewestDuplicate`, `pickNewestScreenIds`.

**Files**: `src/lib/stitch.ts`, `src/lib/stitch-canvas.ts`, `src/lib/stitch-merge.ts`,
`src/app/api/stitch/import/route.ts`, `src/app/stitch/[projectId]/[ideaId]/page.tsx`,
`scripts/stitch-merge-test.mjs`, `REPORTS.md`.

**Tests**: `npx tsc --noEmit` exit 0; `node scripts/stitch-merge-test.mjs` 53 passed / 0 failed
(ALL PASS); `node scripts/stitch-progress-test.mjs` ALL PASS.

**Live-test steps for Ziggy** (LinguaTeach Design)
1. Sync from Stitch: Design lists 7 screens, exactly 1 Subscription Paywall with the updated
   $6.99/mo plan, counter 7/7.
2. Stitch canvas shows 7 screen cards + 1 design system (duplicate Paywall removed); toast reports
   the collapsed duplicate title.
3. Send lint fixes: edit applies to all 7; if Stitch mints a new card the edit flow collapses it
   onto the edited revision and reports; a later Sync also collapses any leftover duplicate.

**Commit**: R7-T5.

---

## Fix Pack 7 — TASK 1: Refine auto-drafts Play Store features; brief saved only with >=4 (2026-12-25)

**Root causes**
- Play Store `send-to-builder` created the project/idea/PRD without drafting when the
  scorecard analysis carried no `mvp_scope.must_have` features (fresh Play Store scans do not),
  so Refine landed at 0 features and `prdMarkdown` wrote "features: n/a". Audience defaulted to
  `People searching for "<keyword>" apps on the Play Store`.
- `/api/refine/draft` re-implemented its own model call/parse instead of the shared
  `refine-draft` helper, and only filled blank audience fields (generic placeholders survived).
- Save brief (client buttons, deterministic save, chat ```brief save, save-brief route) accepted
  0 features.

**Fix**
- `src/app/api/hunter/opportunities/send-to-builder/route.ts` — when cleaned features < 4,
  calls shared `draftIdeaFromSource` on the full analysis + review brief; stores the drafted 6–10
  features, derived audience (replacing generic/blank audience; no more "People searching for X"
  default), monetization and PRD. `prdMarkdown` now receives features, audience, monetization and
  platform `mobile`, so PRD.md carries the canonical feature list. Route maxDuration 120s.
- `src/lib/refine-draft.ts` — prompt explicitly derives a specific audience from who has the
  complaints/market (never "General users" / "People searching for X"), maxTokens 3000 for 6–10
  features.
- `src/lib/scout/review-brief.ts` — pure helpers: `MIN_BRIEF_FEATURES = 4`, `parseFeatureList`,
  `needsFeatureDraft`, `isGenericAudience` (empty, General users, People searching for…, Users
  interested in…, To be sharpened in Refine).
- `src/app/api/refine/draft/route.ts` — uses shared `draftIdeaFromSource`; replaces generic
  placeholders for audience while preserving real wired pitch/audience/monetization; returns a
  real error when no usable 4+ feature draft comes back.
- Brief save blocked until >=4 concrete features everywhere:
  `src/app/api/refine/save-brief/route.ts` returns 400 with a clear message;
  `src/app/api/refine/chat/route.ts` refuses ```brief saves below 4 and appends a visible
  warning; `src/app/refine/[projectId]/[ideaId]/page.tsx` guards save/continue + deterministic
  save, disables the Save brief controls, shows an inline blocking warning, and promotes the
  Draft button to primary when features < 4.
- `scripts/feature-sanitize-test.mjs` — tests for helpers + generic audience cases.

**Files**: `src/app/api/hunter/opportunities/send-to-builder/route.ts`,
`src/app/api/refine/draft/route.ts`, `src/app/api/refine/save-brief/route.ts`,
`src/app/api/refine/chat/route.ts`, `src/lib/refine-draft.ts`,
`src/lib/scout/review-brief.ts`, `src/app/refine/[projectId]/[ideaId]/page.tsx`,
`scripts/feature-sanitize-test.mjs`, `REPORTS.md`.

**Tests**: `npx tsc --noEmit` exit 0; `node scripts/feature-sanitize-test.mjs` ALL PASS (new 4a–4h
helpers: MIN=4, needs draft <4/junk, JSON parsing, generic audiences rejected, real audience kept).

**Live-test steps for Ziggy** (fresh Play Store item → Make PRD)
1. Refine lands with 6–10 drafted concrete features and a specific audience (no "People searching
   for X"), PRD.md lists the same features, coverage denominator equals feature count.
2. If the AI draft fails, Draft idea from analysis is the primary button and Save brief is
   disabled/warned until >=4 features.
3. Save brief & continue works once >=4 features exist.

**Commit**: R7-T1.

---

## Fix Pack 7 — TASK 3: One applicable-kinds set + canonical 7 decision keys (2026-12-25)

**Root causes**
- Applicable-kinds were computed in several shapes: Docs page waited on the
  consistency endpoint (falling back to all 19 `DOC_KINDS` if it failed/timed out), the
  consistency/align routes parsed `features` themselves and built a separate `IdeaLike`, and
  `ideaText` treated a JSON feature string differently from a parsed array. A project whose
  feature text matched voice/offline on one path and not the other counted `17` vs `18`.
- `computeProjectRepair` only flagged a decision change when the number of decision keys grew.
  A stored 7-key object with wrong keys (`payments`/`email` instead of `speech`/`sync`) was
  parsed to its 5 canonical keys, merged to 7 canonical values, but `changed.decisions` stayed
  false when the count matched, so the canonical JSON was never written. The PATCH route also
  kept its own duplicate known-key list.

**Fix**
- `src/lib/constants.ts` — `ideaText()` normalizes `features` whether it is a JSON string or an
  array (same space-joined text), so `applicableKinds` gives the identical 17-core (+voice/offline
  → 18+) set from any caller. `toIdeaLike` remains the one shared shape.
- `src/app/api/docs/route.ts` — GET returns `applicableKinds` computed with
  `applicableKinds(toIdeaLike(idea, idea.project))` alongside `docs`; `src/app/docs/[ideaId]/page.tsx`
  consumes it on load, so the denominator is correct from first paint and no longer depends on
  the advisory consistency request.
- `src/app/api/docs/consistency/route.ts` + `src/app/api/docs/align/route.ts` — both use
  `toIdeaLike` / the shared `applicableKinds` (no local feature parse / separate idea shape).
- `src/app/share/[token]/page.tsx` — public share counts use the same applicable set
  (`applicableReady / applicableTotal`), not `DOC_KINDS.length`.
- `src/lib/decisions.ts` — `computeProjectRepair` compares canonical decision values AND
  detects raw non-canonical/unknown keys (`payments`, `email`, blank keys); repair rewrites the
  stored JSON to the canonical 7 keys
  (`database/frontend/backend/auth/speech/sync/hosting`), filling missing speech/sync and
  dropping extras without overwriting real user locks.
- `src/app/api/projects/[id]/route.ts` — PATCH `techDecisions` uses the single
  `parseTechDecisions` allow-list (canonical 7) instead of a duplicated key array.
- `scripts/platform-decisions-test.mjs` — tests 10a–10f.

**Files**: `src/lib/constants.ts`, `src/lib/decisions.ts`, `src/app/api/docs/route.ts`,
`src/app/api/docs/consistency/route.ts`, `src/app/api/docs/align/route.ts`,
`src/app/api/projects/[id]/route.ts`, `src/app/docs/[ideaId]/page.tsx`,
`src/app/share/[token]/page.tsx`, `scripts/platform-decisions-test.mjs`, `REPORTS.md`.

**Tests**: `npx tsc --noEmit` exit 0; `node scripts/platform-decisions-test.mjs` ALL PASS
(10a canonical 7 keys exactly, 10b payments/email dropped, 10c wrong 7-key set repaired to
canonical 7 with speech/sync + change flagged, 10d extras cleaned even with canonical 7 present,
10e JSON-string vs array features yield identical 17-core set, 10f voice feature yields 18 on
both shapes).

**Live-test steps for Ziggy** (NEW LinguaTeach project Docs)
1. Docs header/index/export/share show the same denominator (18 for an Android project with a
   voice/offline feature; 17 only when neither applies).
2. Locked decisions show 7/7 with keys database/frontend/backend/auth/speech/sync/hosting —
   payments/email never replace speech/sync and are stripped from stored JSON.
3. Export audit missing count uses the same denominator.

**Commit**: R7-T3.

---

## Fix Pack 7 — TASK 4: Finish pack attempts every missing doc; banner == audit missing (2026-12-25)

**Root causes**
- The Docs client loop broke out whenever a slice returned no newly generated docs
  (`!data.progressed && gen.length === 0`). A slice that only recorded the 2 failures (or deferred
  on time budget) after writing 7 docs stopped the whole click at 7/17, leaving 10 missing.
- `runDocPack` re-attempted previously failed docs at the head of every new slice and shared the
  270s budget; two slow failing docs could consume the slice and starve the remaining 8.
- Per-doc generation used the normal `generateDocForIdea` plan (single whole-doc requests, small
  ceiling) instead of the repair ladder (compact early, 16k ceiling, split long kinds).
- The banner was driven only by `status.failed` (2) instead of all non-ready/pending docs (10), so
  it said "2 docs failed" while the audit correctly showed 10 missing.

**Fix**
- `src/lib/doc-pack.ts`
  - `runDocPack` accepts `skipFailedKinds` (kinds that already failed earlier in THIS click) and
    filters them out of the work list; a fresh click sends none so persisted failures retry.
  - Work order puts never-attempted/missing docs BEFORE docs with a failed `DocGeneration` row
    (PRD still first when stale), so two failing docs never starve the rest.
  - `tryOne` calls `generateDocForIdea(..., { repair: true, deadlineAt })` — the same recovery
    ladder Fix now uses: compact prompt from attempt 1, 16,384-token ceiling, split BUILD_GUIDE /
    API_SPEC / DATABASE_SCHEMA / TASKS; the auto-retry pass still runs once per failed doc.
  - `done` is computed over non-skipped pending work (`workPending`), so skipped failed docs stay
    named in `remaining/status.failed` without keeping the loop spinning.
- `src/app/api/docs/pack/route.ts` — forwards validated `skipFailedKinds` from the request body.
- `src/app/docs/[ideaId]/page.tsx`
  - One click loops up to 36 slices; sends `skipFailedKinds` for kinds that failed earlier in the
    same click; keeps looping while `remaining` is non-empty even when a slice wrote 0 docs.
  - `pendingDocsFromPackStatus()` derives the banner/list from `status.kinds` (every non-ready
    doc), with the exact failure reason for failed docs and "Not generated yet — click Finish
    pack to generate it." for unattempted ones. Banner wording is now "N docs missing or not
    generated (X of Y ready)" and shows the same N as the audit's missing docs.
  - Pack GET on page load (reload/resume) also hydrates the full pending list once the pack has
    started (persisted `DocGeneration` rows), clearing it when nothing is pending.
- `scripts/docgen-recovery-test.mjs` — source-guard tests 8u–8y.

**Files**: `src/lib/doc-pack.ts`, `src/app/api/docs/pack/route.ts`,
`src/app/docs/[ideaId]/page.tsx`, `scripts/docgen-recovery-test.mjs`, `REPORTS.md`.

**Tests**: `npx tsc --noEmit` exit 0; `node scripts/docgen-recovery-test.mjs` ALL PASS (8u repair
ladder per doc, 8v skip/priority ordering, 8w route forwards skip list, 8x client loop keeps going
through failures and names every pending doc, 8y banner counts all non-ready docs).

**Live-test steps for Ziggy** (fresh LinguaTeach project Docs → one Finish pack click)
1. Every missing doc is attempted; API_SPEC/DESIGN_SYSTEM failures do not stop the remaining
   docs — the loop continues until all ready or all missing docs have exact reasons.
2. Banner count equals the audit missing count (e.g. 7/17 ready → banner lists all 10 missing;
   each failed one names its failure, time-deferred ones say not generated yet).
3. Reloading keeps the same pending/failed state; clicking Finish pack again retries persisted
   failures and resumes from the saved per-doc status.

**Commit**: R7-T4.

---

## BUILD-PLAN (Cline GitHub) — Task 1: GitHub-only login (2026-12-25)

**Starting state**
- Login/register pages exposed email + password forms; GitHub OAuth existed only for connecting a
  signed-in account to push exports. `/api/github/auth` required a session and requested only
  `repo`; callback only updated `GitHubConnection`.

**Fix**
- `prisma/schema.prisma` + `prisma/migrations/20261225160000_github_login/migration.sql` — User
  gains `githubId String? @unique`, `githubLogin String?`, `avatarUrl String?` (additive
  migration; existing rows untouched).
- `src/lib/github.ts` — `getGitHubProfile(token)` reads `/user` (id, login, avatar_url, email)
  and `/user/emails`, preferring the primary verified email; never returns/logs the token.
  `getGitHubLogin` kept for existing callers.
- `src/lib/github-login.ts` — `findOrCreateGitHubUser(profile)`:
  1. lookup by `githubId` (stable identity; renames update login/avatar),
  2. else lookup by lowercased GitHub email and LINK that existing user row (same id → all
     projects kept, never a duplicate account),
  3. else create user with GitHub email (or deterministic GitHub noreply address), random
     unusable password hash, verified timestamp. Conflict if email/GitHub id already belongs to
     a different account instead of hijacking. `linkGitHubProfileToUser()` for signed-in
     connect flow with the same conflict checks.
- `src/app/api/github/auth/route.ts` — `mode=login` starts OAuth without a session; default
  `mode=connect` still requires a session. State cookie binds `<nonce>.<mode>.<userId>`.
  Scopes requested once: `read:user user:email repo` (`allow_signup=true`), return-to validated
  and never bounced back to /login or /register. Missing OAuth config redirects to
  `/login?github=error` for login mode.
- `src/app/api/github/callback/route.ts` — login exchange resolves GitHub profile, finds
  links/creates the user, saves the token via existing `saveGitHubConnection` (encrypted),
  creates the normal session cookie (`createSessionToken` + `sessionCookie`, admin/non-admin TTL)
  and redirects to the return path. Connect mode requires the same session user id, links
  profile fields, saves token, redirects with `github=connected`. Error paths redirect to
  `/login?github=error&msg=…` (never leak token).
- `src/app/login/page.tsx` + `src/app/register/page.tsx` — only auth path is
  **Continue with GitHub** (`/api/github/auth?mode=login&returnTo=…`); email/password forms and
  forgot-password link removed; callback errors shown; legacy next/loginNext handling preserved.
  Email/password API routes remain intact server-side for admin/recovery.
- `scripts/github-login-test.mjs` — source guards for all of the above.

**Files**: `prisma/schema.prisma`, `prisma/migrations/20261225160000_github_login/migration.sql`,
`src/lib/github.ts`, `src/lib/github-login.ts`, `src/app/api/github/auth/route.ts`,
`src/app/api/github/callback/route.ts`, `src/app/login/page.tsx`,
`src/app/register/page.tsx`, `scripts/github-login-test.mjs`, `REPORTS.md`.

**Tests**: `npx prisma generate` OK; `npx tsc --noEmit` exit 0;
`node scripts/github-login-test.mjs` ALL PASS (1a–1m).

**Deploy / live test (Ziggy)**
- Deploy runs `prisma migrate deploy` (adds the three User columns + unique index).
- Fresh browser → /login → only Continue with GitHub → authorize (read:user user:email repo) →
  lands in app with own projects. Logout → login again → same user/projects.
- Existing Megah email/password account → Continue with GitHub using same email → same user id,
  all projects intact, GitHub connection stored. Export page should show GitHub connected (no
  second connect prompt).

**Commit**: BPC-T1.

---

## BUILD-PLAN (Cline GitHub) — Task 2: Export creates repo, copy + clone (2026-12-25)

**Starting state**
- Push flow existed (`/api/github/push` → `pushPackToGitHub`) but did not store the repo on the
  project for progress, and the result UI showed an input + generic "Copy" only. START_HERE did
  not tell the builder to tick TASKS checkboxes or commit+push each phase.

**Fix**
- `prisma/schema.prisma` + `prisma/migrations/20261225170000_project_repo/migration.sql` — Project
  gains `repoFullName`, `repoUrl`, `repoPushedAt` (additive, persisted at export).
- `src/lib/github.ts` — `PushResult` adds `repoFullName`; existing-repo lookup and new-repo create
  responses supply canonical `full_name`/`html_url`; repo creation only happens on 404, otherwise
  the same repo's default branch gets a new commit (never a duplicate repo).
- `src/app/api/github/push/route.ts` — derives the repo slug from project name when `repo` is
  omitted, pushes, then persists `repoFullName/repoUrl/repoPushedAt` (and status export) on the
  project as the idea owner. Uses the Token stored by GitHub login (Task 1), so no second connect
  step is needed for GitHub-login users.
- `src/app/export/[ideaId]/page.tsx` — section is **Export to GitHub** with one primary
  "Export to GitHub" button (private checked by default; toggle Public before push; repo name
  defaulted from project slug and prefilled from the project's saved repo on reload). Result shows
  the repo full URL as plain selectable text, **Copy repo link** button, the clone command
  `git clone <repoUrl>.git` in a code block with **Copy clone command** button, and Open on GitHub.
- `src/app/api/projects/[id]/route.ts` — GET returns repo fields (for prefill + later progress).
- `src/lib/start-here.ts` — builder contract now explicitly says: tick `docs/TASKS.md` checkboxes
  as tasks finish, append `REPORTS.md` after every phase, and commit + push after every phase
  (with exact `git add -A` / `git commit` / `git push` steps and note that unpushed work shows no
  Build Progress).
- `scripts/github-export-test.mjs` — source guards 2a–2g.

**Files**: `prisma/schema.prisma`, `prisma/migrations/20261225170000_project_repo/migration.sql`,
`src/lib/github.ts`, `src/app/api/github/push/route.ts`, `src/app/api/projects/[id]/route.ts`,
`src/app/export/[ideaId]/page.tsx`, `src/lib/start-here.ts`, `scripts/github-export-test.mjs`,
`REPORTS.md`.

**Tests**: `npx prisma generate` OK; `npx tsc --noEmit` exit 0;
`node scripts/github-export-test.mjs` ALL PASS; `node scripts/start-here-test.mjs` PASS.

**Deploy / live test (Ziggy)**
- After deploy/migration: Export page → Export to GitHub creates repo on the signed-in user's
  GitHub with full pack (START_HERE, REPORTS, TASKS, docs, design files); Copy repo link and
  Copy clone command work; `git clone` works. Re-export pushes a new commit to the SAME repo
  (no second repo) and updates the project's stored repo fields.

**Commit**: BPC-T2.

---

## BUILD-PLAN (Cline GitHub) — Task 3: Build progress in The Tool (2026-12-25)

**Starting state**
- No build-progress view or endpoint existed; projects list only showed the pipeline stage.

**Fix**
- `src/lib/build-progress.ts` (new, pure + cache):
  - `parseTasksProgress(md)` counts `- [ ]`/`- [x]` checkboxes and `## Phase N` sections →
    `progressPct = checked/total`, `phasesDone/phasesTotal` (phase done only when it has ≥1
    task and every task is checked). 3/10 → 30%.
  - `parseReportsProgress(md)` counts `## ` entries and extracts the LAST entry's heading,
    Status, and Built summary.
  - `summarizeBuildProgress(...)` combines tasks + reports + latest commit; `waiting` when
    no TASKS/REPORTS exist.
  - 60s per-process cache helpers (`readBuildProgressCache`, `readStaleBuildProgressCache`,
    `writeBuildProgressCache`, `clearBuildProgressCache`); stale entries kept for outage notes.
- `src/lib/github.ts` — `getGitHubFile(token, repoFullName, path)` via Contents API (base64
  decode; 404 → null) and `getLatestGitHubCommit(token, repoFullName)` via commits?per_page=1
  (empty-repo 409 → null; 404 propagates). Both use the requesting user's decrypted token.
- `src/app/api/projects/[id]/build-progress/route.ts` (new) — auth via
  `requireUser(..., {allowBypass:false})`; project lookup owner-scoped (`id + userId`); returns
  `{linked:false}` if no repo. Disconnected GitHub → 200 `{needsReconnect:true, error}` (never
  hides disconnect behind cache). Reads `docs/TASKS.md` (fallback `TASKS.md`), `REPORTS.md`,
  latest commit in parallel; success cached 60s. `?force=1` bypasses the cache (used by the
  card's Refresh). GitHub unreachable/token rejected → returns last-known cached state plus
  `ok:false`, `error`, `stale:true` (and `needsReconnect` on 401); never crashes the page/500.
- `src/components/BuildProgressCard.tsx` (new) — client card calls ONLY the server endpoint
  (never GitHub directly). Shows progress bar + %, checked/total tasks, phases done/total
  when parseable, latest commit message + time + sha, latest REPORTS.md entry summary, repo
  full URL link, Refresh button (`?force=1`), reconnect prompt on `needsReconnect`, waiting
  copy "Waiting for builder — clone the repo and tell your agent to read START_HERE.md", and
  the one-line contract "Progress only moves when your builder commits and pushes to this repo."
- `src/app/projects/page.tsx` — project card renders BuildProgressCard only when the project
  has `repoFullName` + `repoUrl` (persisted at export in Task 2); API already returns scalars.
- `src/app/api/github/push/route.ts` — clears the project's progress cache after a new export.
- `scripts/build-progress-test.mjs` (new) — parser/cache unit tests + source guards 3a–3p.

**Files**: `src/lib/build-progress.ts`, `src/lib/github.ts`,
`src/app/api/projects/[id]/build-progress/route.ts`, `src/components/BuildProgressCard.tsx`,
`src/app/projects/page.tsx`, `src/app/api/github/push/route.ts`,
`scripts/build-progress-test.mjs`, `REPORTS.md`.

**Tests**: `npx tsc --noEmit` exit 0; `node scripts/build-progress-test.mjs` ALL PASS
(3/10 tasks → 30%, phases 1/2, REPORTS latest entry, 60s cache hit/expiry/stale, guards 3l–3p).

**Deploy / live test (Ziggy)**
- Export a test project → /projects card shows Build Progress. Repo with TASKS.md + REPORTS.md →
  card shows % (3/10 → 30%), phases, last commit, latest REPORTS entry, full repo URL. Tick more
  tasks + push → Refresh (or after 60s) shows the new %. Missing TASKS/REPORTS → waiting copy.
  GitHub outage / disconnected → card keeps last known values + error note; no crash.

**Commit**: BPC-T3.

---

## BUILD-PLAN (Cline GitHub) — Task 4: Guardrails (2026-12-25)

**Starting state**
- OAuth scopes were `read:user user:email repo` (Task 1); token encrypted via
  `saveGitHubConnection`; Settings already showed connected @login + Disconnect, but Disconnect
  only deleted the local row (no GitHub revocation), progress endpoint had no rate-limit rule,
  and no guardrail tests existed.

**Fix**
- `src/lib/github.ts` — `revokeGitHubToken(token, clientId, clientSecret)` calls GitHub
  `DELETE /applications/{client_id}/token` with app Basic credentials + token in body (best
  effort; never logs/returns token; treats 404 as already revoked).
- `src/app/api/github/disconnect/route.ts` — for the signed-in user: best-effort remote
  revocation, then ALWAYS deletes the encrypted `GitHubConnection` row (token forgotten even if
  GitHub unreachable), clears all cached Build Progress state, returns `{ ok, revoked }` (no
  token). Export and Build Progress then show reconnect prompts; reconnect via GitHub login or
  Connect restores the connection.
- `src/lib/build-progress.ts` — `clearAllBuildProgressCache()` for disconnect.
- `src/lib/rate-limit.ts` — `BUILD_PROGRESS_RULE` (key `github-build-progress`, max 30/min)
  matched on `/api/projects/[id]/build-progress`; the endpoint's
  `requireUser(..., { allowBypass:false })` calls `enforceRateLimit` automatically, so repeated
  progress fetches 429 before touching GitHub.
- `src/components/settings/PersonalSettings.tsx` — GitHub card explains encrypted token +
  revocable Disconnect; disconnect shows busy state + ok/error notice (revoked vs deleted);
  keeps "Connected as @login" + Disconnect. Export page's disconnected state says Reconnect
  GitHub; Build Progress card shows Reconnect GitHub when `needsReconnect`.
- Guardrails confirmed: OAuth scopes remain minimal `read:user user:email repo` (no admin/org/
  workflow/delete scopes); tokens encrypted at rest (`encryptValue`), never returned in any JSON
  status/push/disconnect response; client components never call api.github.com (BuildProgressCard
  only calls our endpoint); export pack/START_HERE unchanged on secret rule; no AI provider/key
  names in new guardrail UI/code.
- `scripts/github-guardrails-test.mjs` (new) — guards 4a–4i.

**Files**: `src/lib/github.ts`, `src/app/api/github/disconnect/route.ts`,
`src/lib/build-progress.ts`, `src/lib/rate-limit.ts`,
`src/components/settings/PersonalSettings.tsx`, `scripts/github-guardrails-test.mjs`,
`REPORTS.md`.

**Tests**: `npx tsc --noEmit` exit 0; `node scripts/github-guardrails-test.mjs` ALL PASS (4a–4i);
entire test-script battery: 26/26 `*-test.mjs` scripts exit 0 (includes new `github-login-test`,
`github-export-test`, `build-progress-test`, `github-guardrails-test`, plus all prior suites).

**Deploy / live test (Ziggy)**
- Settings → Integrations: Connected as @login + Disconnect. Click Disconnect → notice says
  token revoked/deleted; Export page shows Reconnect GitHub; Build Progress card shows reconnect
  prompt; API progress returns `needsReconnect:true`. Click reconnect (or log in with GitHub
  again) → Export and Build Progress work again. Hammer progress >30/min → 429 with Retry-After.

**Commit**: BPC-T4.

---

## Hotfix — Prisma P3009 production deploy failure (2026-12-25)

**Root cause**
- `prisma/migrations/20261225160000_github_login/migration.sql` (and
  `20261225170000_project_repo/migration.sql`) were written by PowerShell `Set-Content -Encoding UTF8`,
  which in PowerShell 5 adds a UTF-8 BOM (`EF BB BF`). Postgres rejects the BOM at the start of the
  migration, so the first Vercel build after BPC-T1 failed and `_prisma_migrations` recorded
  `20261225160000_github_login` as failed → every later deploy fails early with Prisma **P3009**.
  Because the build stopped at migrate, the new login/register pages and Build Progress never went live.

**Fix**
- Stripped UTF-8 BOM from both migration files (verified first bytes now `2D 2D 20` / `-- `), and from
  `src/app/login/page.tsx` + `src/app/register/page.tsx` (same PowerShell write path; harmless).
- `scripts/deploy-migrate.mjs` (new) is now the deploy migration runner:
  1. fails fast if any `prisma/migrations/<name>/migration.sql` starts with a BOM;
  2. reads `_prisma_migrations` for failed rows (`finished_at IS NULL AND rolled_back_at IS NULL`);
  3. auto-resolves ONLY the two known failed migrations (`20261225160000_github_login`,
     `20261225170000_project_repo`) and ONLY after verifying their SQL is strictly additive/idempotent
     (`ADD COLUMN IF NOT EXISTS` / `CREATE UNIQUE INDEX IF NOT EXISTS`, no DROP/DELETE/UPDATE/INSERT),
     using `prisma migrate resolve --rolled-back <name>` (no schema/data deletion — just clears the
     failed migration marker so the idempotent SQL can re-run);
  4. refuses any other/unknown failed migration (manual inspection);
  5. runs `prisma migrate deploy`, which re-applies the fixed migration safely (idempotent IF NOT EXISTS).
- `package.json`: build = `prisma generate && node scripts/deploy-migrate.mjs && next build`;
  `db:migrate` uses the same runner. README deploy notes updated.
- `scripts/migration-bom-test.mjs` (new): BOM scan across all migrations, additive-validator tests
  (accepts fixed migrations, rejects DROP/DELETE/UPDATE/non-idempotent SQL), runner/build guards.

**Data safety**: no table/column/row is deleted; resolution marks the failed migration rolled-back and
the corrected migration only adds nullable columns + one unique index with IF NOT EXISTS.

**Tests**: `node scripts/migration-bom-test.mjs` ALL PASS (M1–M9); all 27 `scripts/*-test.mjs` exit 0;
`npx tsc --noEmit` exit 0.

**Commit**: HGFIX-BOM. **Deploy state**: pushed to main → Vercel auto-deploy runs the safe resolver and
migrate deploy; status to be confirmed READY via commit status API.



---

## Hotfix — Owner account admin + GitHub-login admin guard (2026-12-25)

**Problem**
- Megah's logged-in account had `User.isAdmin=false`, so Settings admin tabs (Admin → System vault,
  where `GITHUB_OAUTH_CLIENT_ID` / `GITHUB_OAUTH_SECRET` live) were inaccessible. `isOwnerEmail`
  only matched one hard-coded/`ADMIN_EMAIL` address, which did not match his logged-in account
  (old `the old owner-email account` account vs GitHub identity / GitHub noreply email).

**Fix**
- `src/lib/owner-identity.ts` (new, pure): owner identity hints — env
  `ADMIN_EMAIL`/`ADMIN_EMAILS`/`OWNER_EMAILS` + defaults `the old owner-email account`,
  `the GitHub noreply identity`; env `OWNER_GITHUB_LOGINS` + default `shahbzshah`.
  `isOwnerEmail`, `isOwnerGitHubLogin`, `isOwnerIdentity`.
- `src/lib/auth.ts` — `isOwnerEmail` now uses shared owner hints; `isAdminUser` still checks DB
  `isAdmin` flag first-class (so a promoted account is admin regardless of email).
- `src/lib/github-login.ts` — admin guard through every GitHub login branch:
  - existing by `githubId`: never demotes; if `isAdmin` or owner identity → keeps/sets `isAdmin=true`;
  - existing by email (link): keeps `isAdmin`; owner identity sets `isAdmin=true`;
  - new GitHub account: `isAdmin: isOwnerIdentity({ email, githubLogin })`;
  - raced P2002 path + `linkGitHubProfileToUser` (Connect flow): same preserve/promote guard.
  Never sets `isAdmin: false`; callback session TTL uses the updated `account.user.isAdmin`.
- `scripts/ensure-owner-admin.mjs` (new, runs in build after `deploy-migrate` and before `next build`):
  - selects owner accounts by hints (any account matching owner email or GitHub login, so both the
    old email account and the logged-in GitHub account can be promoted), else the account with the
    most projects (existing data owner), else single/oldest account;
  - updates ONLY `User.isAdmin=true` — no deletes, no project/row moves;
  - re-queries and verifies `allTargetsAdmin` AND project counts before/after equal
    (`projectsPreserved`), writes non-PII proof to `public/owner-admin-proof.json` on Vercel;
  - package build + `db:ensure-owner-admin` wired; README updated.
- `scripts/owner-admin-test.mjs` (new) — O1–O11: owner hints/env, target selection (owner email +
  GitHub login, ignores unrelated power user, most-projects fallback, oldest/single), build order,
  no destructive ops, GitHub login admin guards, Settings admin/system-vault access path.

**Data safety**: only `isAdmin` boolean changes on the owner's existing user row(s); projects/data
are read for verification only and never modified.

**Tests**: `npx tsc --noEmit` exit 0; `node scripts/owner-admin-test.mjs` ALL PASS (O1–O11).

**Commit**: HGFIX-OWNER-ADMIN. **Deploy state**: pending Vercel deploy; proof fetched from
`https://thetool.megahent.cv/owner-admin-proof.json` after READY.



### Owner admin promotion — verified proof (build `ebb2f12`)

Live proof `https://thetool.megahent.cv/owner-admin-proof.json` from Vercel build
`ebb2f1202ec183f084e15eae3396d8eae5d4918a`:
- `ok: true`, `allTargetsAdmin: true`, `projectsPreserved: true`
- `adminCountBefore: 1 → adminCountAfter: 2`, `promotedCount: 1`
- Target 1: `cmvej6w9` (`masked owner email`, matched `owner_email`) — `wasAdmin:true`, 34→34 projects.
- Target 2: `cmxnuqw7` (`masked owner email`, matched `owner_user_id`, created 2026-12-14, 1 project) —
  `wasAdmin:false → isAdminAfter:true`, 1→1 projects (Megah's logged-in account; owner email
  mismatch resolved).
- Full userCount 5; unrelated accounts untouched.
- Cleanup: temporary masked all-user diagnostics removed from the public proof; promotion script
  idempotent; deploy re-verified after cleanup.



---

## WIPE ORDER 2026-12-25 — fresh start, email signup/login, no hardcoded emails

Per `WIPE-ORDER.md` (Megah confirmed twice):
- **Wipe**: `scripts/wipe-prod-users.mjs` runs on production Vercel build once (guarded by
  `AppSetting` marker `WIPE_ORDER_2026_12_25`; preview/local/CI skip unless
  `WIPE_PROD_CONFIRM=1`). It truncates every public table except `AppSetting` (settings/secrets)
  and `_prisma_migrations` using one `TRUNCATE TABLE ... RESTART IDENTITY CASCADE`, verifies
  `User=0 / Project=0 / Idea=0` and `AppSetting` count unchanged, writes the marker, and writes
  non-PII `public/wipe-proof.json` for live proof.
- **Email auth restored alongside GitHub**: login page now has email + password form and
  "Continue with GitHub"; register page has name/email/password + "Continue with GitHub",
  using existing `/api/auth/login` and `/api/auth/register`. Existing register route bootstrap:
  advisory lock + `adminCount === 0` → first account created after wipe gets `isAdmin=true`.
- **Hardcoded personal identities removed**: deleted `src/lib/owner-identity.ts` and
  `scripts/ensure-owner-admin.mjs` (+ its test), removed owner hints/defaults from GitHub login,
  removed `ADMIN_EMAIL` fallback and all personal emails / GitHub noreply identities from
  `.env.example`, README, reports, memory notes, import-packs default, and tests. Admin identity
  is now DB `User.isAdmin` flag + optional `ADMIN_EMAIL` env only. `scripts/import-packs.mjs`
  requires explicit `--email`/`PACK_OWNER_EMAIL`.
- **Tests**: `scripts/wipe-prod-users` guards + `scripts/wipe-order-test.mjs` (W1–W12),
  `github-login-test` updated for both login options; all 28 `*-test.mjs` exit 0;
  `npx tsc --noEmit` exit 0.

**Wipe deploy commit**: pending push/deploy; live proof to be fetched from
`https://thetool.megahent.cv/wipe-proof.json` (expected `executed:true`, user/project/idea counts
0, settingsPreserved:true). One-time wipe scripts will be removed from build after proof capture.


### Wipe proof (deploy `35ec814`) + cleanup

Live `https://thetool.megahent.cv/wipe-proof.json` from deploy
`35ec8143a53371c55b8b743437329fbbd7b34acd`:
- `ok:true`, `executed:true`, `marker:"WIPE_ORDER_2026_12_25"`, `markerPresent:true`
- `wipedTableCount:34`, `keptTables:["AppSetting","_prisma_migrations"]`
- `countsBefore: { users:5, projects:70, ideas:70, appSettings:10 }`
- `countsAfter:  { users:0, projects:0, ideas:0, appSettings:10 }`
- `settingsPreserved:true`, `appSettingsAfterMarker:11` (settings/secrets kept; marker added)
- Vercel commit status for `35ec814`: `success :: Deployment has completed`
- Live `/login` (HTTP 200): email field + password field + Continue with GitHub.
- Live `/register` (HTTP 200): email + password + Continue with GitHub + first-account-admin note.

Cleanup (after proof capture): removed the one-time `scripts/wipe-prod-users.mjs` from the repo and
build command (`build` = `prisma generate && node scripts/deploy-migrate.mjs && next build`), so no
future deploy can wipe users again; marker remains in AppSetting. `wipe-order-test.mjs` now guards
W7–W13 (both login options, first-signup admin, zero personal emails, wipe script absent).
All 28 `*-test.mjs` exit 0; `npx tsc --noEmit` exit 0.



---

## LOGIN-UI-ORDER 2026-12-25 — split login/signup, rotating earth right

- New `src/components/EarthBackdrop.tsx`: right-side full-height earth panel with
  `public/earth-rotating.mp4` (`autoPlay muted loop playsInline`, centered `object-cover`, no
  controls, `aria-hidden`), dark blend into page background; respects
  `prefers-reduced-motion: reduce` by showing `public/earth.png` poster instead of playing video
  (starts on poster, switches to video only after matchMedia confirms motion is allowed).
- `src/app/login/page.tsx` + `src/app/register/page.tsx`: split layout — left 42% panel has
  TheTool branding + existing card/form (email, password, Sign in / Create account, Continue with
  GitHub, Create one, Forgot); right 58% EarthBackdrop full-height video. Mobile stacks Earth as
  top strip (`order-first h-44`) above form, form `flex-1`, no horizontal overflow. Dark/lime
  styling unchanged, no emoji.
- `scripts/login-ui-test.mjs` (L1–L8): assets, video attrs, reduced-motion poster branch, 42/58
  grid classes, mobile order, unchanged login controls, brand.
- Tests: `npx tsc --noEmit` exit 0; `node scripts/login-ui-test.mjs` ALL PASS.



---

## ADMIN-VERIFY-ORDER 2026-12-25 — admin email verified + permanent verify controls

1. **Prod DB mark**: `scripts/mark-admin-verified.mjs` runs in production build after
   `deploy-migrate` and before `next build` (preview/local/CI skip). It picks the
   earliest-created admin (`isAdmin=true`; sole-user fallback if no admin) and sets only
   `User.emailVerifiedAt = now` when null (never prints email, never touches other fields),
   verifies persistence, writes AppSetting marker `ADMIN_EMAIL_VERIFIED_2026_12_25` (one-time),
   and writes non-PII `public/admin-verify-proof.json` (target id prefix, `emailVerified:true`,
   timestamp, admin/user counts).
2. **Settings Personal — Resend verification**: `PersonalSettings.tsx` Profile shows an
   Unverified pill and, only when `!profile.emailVerified`, a **Resend verification email**
   button calling `POST /api/auth/verify-email/send`; shows sent/inbox or API error notice
   (e.g. Resend key unreadable) without hiding the control. `/api/me/profile` returns
   `emailVerified: !!user.emailVerifiedAt`.
3. **Admin users list — Mark verified**: overview API now returns `emailVerified` +
   `emailVerifiedAt`; Users table has a **Verified** column (Verified/Unverified pill) and a
   **Mark verified** button per unverified user (admin only). `PATCH /api/admin/users/[id]`
   accepts `{ markVerified: true }` behind `requireAdmin`, sets `emailVerifiedAt = now` if
   null, returns verified state, and keeps existing `{ isAdmin }` behavior untouched.
4. **LOGIN-UI-ORDER** implemented in same run (commit `10bc39f`): split auth layout, left
   form card, right 58% full-height rotating earth video (`earth-rotating.mp4`), mobile top
   strip, reduced-motion `earth.png` poster.
5. Tests: `scripts/admin-verify-test.mjs` (V1–V8), `scripts/login-ui-test.mjs` (L1–L8), all
   `*-test.mjs` exit 0, `npx tsc --noEmit` exit 0.
6. **Deploy state**: admin-verify build commit pushed; live proof to be fetched from
   `https://thetool.megahent.cv/admin-verify-proof.json` + `/login` layout proof, then
   REPORTS updated with exact proof.



### ADMIN-VERIFY-ORDER ADDITION (22:17) — Make admin / Remove admin

- Admin users list per-user action labels are **Make admin** / **Remove admin** (admin only);
  `PATCH /api/admin/users/[id] { isAdmin }` keeps self-demotion blocked and adds an explicit
  **last-admin guard**: when removing admin from an admin and `adminCount <= 1`, returns 400
  "Cannot remove the last admin." Existing env-owner guard kept. `scripts/admin-verify-test.mjs`
  V6/V7 updated (labels + last-admin/self guards). `npx tsc --noEmit` exit 0; V1–V8 ALL PASS.
- Commit: ADMIN-VERIFY-ORDER addition (folded in final deploy).



### ADMIN-VERIFY + LOGIN-UI live verification (final functional deploy `9cdeeb2`)

**Admin email verified proof** — live `https://thetool.megahent.cv/admin-verify-proof.json`:
```json
{
  "ok": true,
  "executed": true,
  "marker": "ADMIN_EMAIL_VERIFIED_2026_12_25",
  "commit": "9cdeeb290d0fd634b7637dfa01ab9575297b528e",
  "checkedAt": "2026-12-25T19:32:29.169Z",
  "targetIdPrefix": "cmy3553q",
  "matchedBy": "first_admin",
  "wasVerified": false,
  "emailVerified": true,
  "emailVerifiedAt": "2026-12-25T19:32:29.085Z",
  "adminCount": 1,
  "userCount": 1,
  "markerPresent": true,
  "profileEmailVerifiedApi": true
}
```
- Vercel commit status `9cdeeb2`: **success — Deployment has completed**.
- Live logged-in browser (`/settings?tab=profile`): Profile shows **Verified** pill, admin tabs
  (Overview, Users, Projects, System vault, Diagnostics) visible, Resend verification button not
  shown (already verified); full email not recorded.
- Live `/settings?tab=admin-users`: Users table shows **Verified**, **Remove admin** action,
  Reset user password panel; Admin tabs accessible.
- Permanent controls in code: Personal unverified → **Resend verification email**
  (`POST /api/auth/verify-email/send`); Admin users unverified → **Mark verified**
  (`PATCH /api/admin/users/[id] { markVerified: true }`, `requireAdmin`, sets `emailVerifiedAt`);
  Admin **Make admin** / **Remove admin** with self-demotion + last-admin guards.

**Login UI proof (real browser 1600×1083)**
- `/login`: split grid 42%/58%, earth video rect `x=672,w=928,h=1083` (full height, right 58%),
  email field rect `x=147,w=378` on left, password field + Sign in + Continue with GitHub present.
- Video: `src=/earth-rotating.mp4`, `paused:false`, `readyState:4`, `muted:true`, `loop:true`,
  `controls:false`, `object-fit:cover`, `object-position:50% 50%`; poster `/earth.png` exists
  and is used for `prefers-reduced-motion: reduce`. Assets live: video 200 `video/mp4` 3,056,251 B;
  poster 200 `image/png` 280,741 B.
- `/register`: split 42%/58%, email/password/GitHub + first-account-admin note live.
- `login-ui-test.mjs` L1–L8 ALL PASS; `admin-verify-test.mjs` V1–V8 ALL PASS;
  all 30 `*-test.mjs` exit 0; `npx tsc --noEmit` exit 0.

**Commits**: `0cce9c5` (LOGIN-UI-ORDER), `ac7c127` (ADMIN-VERIFY-ORDER), `9cdeeb2`
(Make/Remove admin addition), plus this REPORTS proof commit.



---

## FIX 2026-12-26 — Research chat → Refine CTA with context + labeled dock

**Problem**: Research answers never emit the `{title, idea}` PRD JSON block (by design), so Home
had no result bar/CTA after findings or after the user approves ("am okay with this"). The bottom
dock also rendered done/locked steps as unlabeled icons, so users could not see the next step.

**Fix**
- `src/lib/scout/refine-handoff.ts` (pure):
  - `isApprovalIntent()` catches "am okay with this", "sounds good", "let's build it", etc.
  - `looksLikeResearchAnswer()` detects research answers (sources/agents or findings markdown).
  - `buildRefineHandoff()` extracts title from the research request, idea pitch from the latest
    findings, audience (`Who it's for`/audience/aimed-at lines), monetization/pricing signals,
    feature bullets from feature/MVP sections (skips competitor/gap bullets), and full transcript
    + source titles/URLs as Refine context.
  - `mergeRefineHandoff()` merges the optional AI draft (preferred when it has 6+ features) with
    extraction and guarantees **6–10 concrete MVP features** and a non-generic derived audience.
- `src/app/api/scout/refine/route.ts` (new): auth-gated `POST /api/scout/refine` accepts the chat
  thread, drafts with `draftIdeaFromSource` (AI; falls back deterministically), merges handoff,
  creates Project + **approved** Idea + PRD via `createPrdProject` with features/audience/
  monetization/research context, returns `refineUrl` (+ features/audience). Refine opens prefilled
  and Save brief works (approved idea, ≥4—actually 6–10—features).
- `src/app/page.tsx`:
  - Under the anchored research/approval answer: primary **`Refine this idea →`** button + secondary
    **`Keep researching`** (focuses composer). Hidden on small talk and on already-created results.
  - Persistent **`Next: Refine`** bar (`sc-next-bar`) directly above the composer whenever research
    findings/approval exist; sends full thread incl. sources to `/api/scout/refine`, routes to
    `refineUrl`, shows inline error on failure.
- `src/lib/pipeline-dock.ts` + `src/components/AppHeader.tsx`: dock step labels are now visible for
  active, done and locked states (Ideas, Refine, Design, Docs, Export); locked steps expose title +
  aria-label + `data-lock-reason` explaining **why** locked and **what unlocks** them (e.g. Design
  unlocks after Refine by saving the refined brief; Docs after Design; Export after Docs); dock is
  `overflow-x-auto max-w-[calc(100vw-2rem)]` so labels never overflow.
- `src/app/globals.css`: `sc-next-bar` / refine CTA styles + mobile (≤640px) full-width button
  wrapping so no overflow.
- `scripts/research-refine-test.mjs` (R1–R12): approval/research detection, deterministic title/
  audience/monetization/context extraction, 6–10 features guarantee, draft merge/cap 10, dock
  labels + lock reasons/unlock hints, under-answer CTA + Keep researching, persistent Next: Refine
  bar above composer, endpoint handoff wiring, approved idea + Save brief readiness, dock visible
  labels/data attrs, mobile CSS guards.

**Tests**: `npx tsc --noEmit` exit 0; all 31 `scripts/*-test.mjs` exit 0 (incl.
`research-refine-test` ALL PASS).

**Deploy / live proof**: one commit pushed; Vercel READY + live screenshot/DOM proof captured after
deploy (fresh research chat → approval CTA → one click Refine with 6–10 prefilled features /
derived audience → Save brief; dock labels + lock tooltips).



### Follow-up quality fix — deterministic audience fallback

Live test of the fresh research flow (Habit Tracking Apps for Busy Parents) created 7 features +
approved idea + Save brief, but with AI drafting unavailable the deterministic audience fallback
matched the gap bullet "Not built for chaotic schedules". Fixed: positive audience patterns skip
"not built for…" clauses, and when no audience heading exists the audience derives from the
research request/title (`Habit Tracking Apps for Busy Parents` → "Busy Parents who need habit
tracking apps"). Regression test R3b added; `research-refine-test` ALL PASS; `npx tsc --noEmit`
exit 0. Commit: follow-up on top of `1ab2b64`.

---

## FIX-HUNTER-REVIEW-502 (2026-12-26) — review panel 502 loop, fallback, single-flight, clean error card, settings password forms

**Problem**: `POST /api/hunter/opportunities/[id]/review` answered 502 over and over (AI provider
error path, old `route.ts:224`). The client kept firing panel POSTs (no single-flight lock, double
clicks + re-renders), the user saw only console errors and no clean UI state, and the Settings
password inputs sat outside a `<form>` (Chrome "Password field is not contained in a form" DOM
warning).

**Fix**
- `src/lib/ai-retry.ts` (new, pure — no runtime imports, unit-testable):
  - `isRetryableAiError(err)`: transient errors (timeouts, empty/truncated replies, 408/425/429/5xx,
    network) are retryable; a bad key (401/403), a dead model (404/410), a bad request (400) or
    missing config (`AIConfigError`) are not.
  - `pickFallbackTarget({provider, model, sharedKeyOn, hasSharedKey})`: pinned MegahAI model → the
    auto-routing model `auto`; a workspace/personal OpenAI-compatible endpoint → the shared MegahAI
    key with `auto` **only while Shared AI key is ON** (a shared key is never used while it is OFF).
- `src/lib/ai.ts`:
  - `AIConfigError` now sets `name = "AIConfigError"`; `AiTarget` + `ChatCallOpts.target` let one
    call skip `resolveAi()` and go to an explicit provider/model; `chatDetailed` uses
    `opts.target ?? resolveAi(...)`.
  - `fallbackTarget(userId)` (resolves the one fallback hop), `chatWithFallback(messages, opts)`
    (chat + one retry on the fallback target, never retrying `AIConfigError`), and
    `aiErrorRetryable(err)` re-exporting the pure policy.
- `src/lib/scout/idea-review.ts`: the panel's own retry ladder now retries **on the fallback
  target** — each specialist's 2nd attempt (still bounded concurrency 3, so the panel stays inside
  `maxDuration`), the lead synthesis retry (`askLead(2600, 48000, alt)`) and the revise re-plan
  retry (`ask(2200, 48000, alt)`).
- `src/app/api/hunter/opportunities/[id]/review/route.ts` + engine twin
  `src/app/api/engine/items/[id]/review/route.ts`:
  - Revise path (`answers` → lead re-plan): a provider failure no longer returns a hard 502 when a
    review is on record — it returns `200 { review: prev, cached: true, revised: false, error:
    <human reason>, retryable }` so the screen keeps the cached review. Without a cached review the
    response is `502 { error, retryable }` (the only 502 left).
  - SSE panel error event now carries `retryable` next to the human reason; the 409 / AI-access
    gates return `retryable: false`.
- `src/components/review/useIdeaReview.ts`:
  - **Single-flight**: an `inFlight` ref drops any run/answer/retry started while one request is
    open (double click / re-render can never fire two panel POSTs). Exactly three endpoint calls
    exist (cached GET, panel POST, answers POST) and no timer or loop re-fires a request.
  - Independent `run`/`answer` failures set `error` + `errorRetryable`; a cached review is always
    kept on screen (`if (j?.review) setReview(j.review)` before judging the error); `retry()` repeats
    the last failed action (run or the same answers) once, manually.
- `src/components/review/TeamReviewPanel.tsx` + both pages (`hunter/opportunities/[id]`,
  `engine/[id]`): the plain red paragraph became an inline **error card** (`role="alert"`,
  `data-testid="review-error-card"`): error icon, "The review panel couldn't finish", the human
  reason, a hint ("Nothing retries on its own…" / "Pressing Retry won't help until that is fixed in
  Settings → AI"), "Your last review below is unchanged." when a review is cached, and a **manual
  Retry review** button (disabled while busy).
- Settings password inputs wrapped in real `<form>`s (submit = the previous button click, Enter now
  works, `name` + correct `autocomplete`): `AdminSettings.tsx` reset-user-password, `PersonalSettings.tsx`
  change-email, delete-account confirm, AI key, Stitch key, and the Stitch "Connect Stitch" dialog in
  `src/app/stitch/[projectId]/[ideaId]/page.tsx`. `ChangePasswordCard.tsx` already used a form.
- `scripts/review-retry-test.mjs` (new, `npm run test:review`): R1 retryable classification, R2
  fallback-target selection, R3–R4 AI layer + panel retry wiring, R5–R6 cached-review response +
  retryable flag (both routes), R7 single-flight / no retry loop, R8 error card + Retry wiring, R9
  every `type="password"` input inside a `<form>` across all four files.

**Tests**: `npx tsc --noEmit` exit 0; local `next build` succeeded (`BUILD_ID` written); all 32
`scripts/*-test.mjs` exit 0 (incl. new `review-retry-test` ALL PASS).

**Deploy / live proof**: one commit on `main`; Vercel READY verified, then live test on
`/hunter/opportunities/cmy3vzwgp00ii1219gdhh1ysv` (review panel run: succeeds or one clean error
card with manual Retry, cached review stays visible, no 502 spam in the console/network).

### Live test result (2f710ce, Vercel READY) + follow-up

- Live `POST /api/hunter/opportunities/cmy3vzwgp00ii1219gdhh1ysv/review` runs on the deployed build:
  revision 2, 3, 4, 5 all **succeeded** (SSE 200, "Reviewed just now · revision N"), zero console errors.
- Forced 502 (page-world fetch stub returning `{error, retryable:true}`) → **one** inline error card,
  `role="alert"`, text "The review panel couldn't finish … MegahAI returned an error (502) … Nothing
  retries on its own — press Retry to send one more run. Your last review below is unchanged.", the
  cached review (revision 3) stayed on screen, no request fired for 15 s afterwards (no auto-retry),
  and the manual **Retry review** button sent exactly one real POST (`POST …/review -> 200`).
- Single-flight: three clicks in the same task produced exactly **1** `POST …/review`
  (`document.documentElement[data-ziggy-review-posts]="1"`).
- Follow-up found by the live check: the Settings → System vault secret rows
  (`type={s.secret ? "password" : "text"}`) were still outside a form (6 password fields, 0 forms on
  `/settings?tab=admin-system`). Wrapped each secret row in a `<form>` (Enter/Save = the existing
  save action, `name` = the setting key) and extended `review-retry-test` R9 to also match dynamic
  password `type={…"password"…}`. `npx tsc --noEmit` exit 0; `review-retry-test` ALL PASS.



---

# BUILD-PLAN-CLINE-REPO-IMPORT — Import existing GitHub repos

Plan: `BUILD-PLAN-CLINE-REPO-IMPORT.md` (boss decisions: docs + redevelop, PR-branch only, private repos included).

## REPO-IMPORT T1 — My Repos list (2026-12-27)

**Commit**: `882b065` — REPO-IMPORT T1: My Repos list.

**What changed**
- `src/lib/github-repos.ts` (new, pure): `mapRepoRow` / `mapRepoRows` whitelist the twelve fields the list shows
  (`fullName, name, owner, private, description, language, defaultBranch, pushedAt, htmlUrl, archived, fork, size`) and drop
  everything else from GitHub's payload (permissions, clone URLs, counts); `filterRepos` (multi-term, name/description/language),
  `parseNextPage` (Link header `rel="next"`), `prettifyRepoName` (repo slug → project name).
- `src/lib/github.ts`: new `listGitHubRepos(token, page)` — `GET /user/repos?per_page=100&sort=pushed&affiliation=owner,collaborator,organization_member`
  with `cache: "no-store"`, returning the rows plus the next page parsed from GitHub's `Link` header (`gh()` drops headers).
  Same auth/headers as `gh()`; the token never leaves the server.
- `src/app/api/github/repos/route.ts` (new): `GET /api/github/repos?q=&page=`. Real session required
  (`requireUser(req, { allowBypass: false })`). No connection (or GitHub 401 on the stored token) → `200 { needsReconnect: true }`
  (same convention as build-progress), never a 500. No `q` → one page + `nextPage`; with `q` → scans up to 3 pages and filters
  server-side (the endpoint has no text filter). 403 → honest rate-limit message (429), other GitHub errors → 502 with the reason.
  Owner-scoped `Project` lookup marks `imported`, `projectId`, `ideaId` per repo (only this user's imports count).
- `src/lib/rate-limit.ts`: new `github-repos` bucket (30/min) covering `/api/github/repos/**` (list, and the import/analysis/PR
  endpoints added in later tasks).
- `src/app/repos/page.tsx` (new): search box (debounced, resets to page 1), private/public pill, archived/fork pills,
  language dot + name, "last push <ago>", branch, **Imported ✓** badge with **Open project** (→ `/docs/<ideaId>`) or **Import**,
  honest loading (skeleton state), empty (no repos / no search hit + Clear search), error (with Retry) and reconnect states
  (Connect GitHub → `/api/github/auth?returnTo=/repos`). Previous/Next pagination.
- `src/components/AppHeader.tsx`: **My Repos** nav item in the desktop sidebar and the mobile drawer (same pattern as Build Progress).
- `scripts/repo-import-test.mjs` (new, `npm run test:repos`): fixture-driven mapping/filter/pagination/naming tests plus source
  guards (real session, needsReconnect, paginate+filter, owner-scoped import marks, `cache: "no-store"` + affiliation, rate-limit
  bucket, page affordances, nav in both places).
- `package.json`: `test:repos` script.

**Verified**
- `node scripts/repo-import-test.mjs` → 29 checks, **ALL PASS** (`exit 0`).
- `npx tsc --noEmit` → exit 0.
- Not verified live: GitHub OAuth connection + a real `/user/repos` call need Megah's connected account (no `.env`/DB locally);
  the fetch itself is the documented GitHub endpoint with the user's own token. Live step for Ziggy: open **My Repos** →
  private + public repos listed, search filters, badge state correct.


## REPO-IMPORT T2 — Import repo → Project (2026-12-27)

**Commit**: `885f4` (short) — REPO-IMPORT T2.

**What changed**
- `prisma/schema.prisma`: `Project.importedAt DateTime?` (set only for imported repos) + `Project.defaultBranch String?` (the PR base).
- `prisma/migrations/20261227090000_repo_import/migration.sql`: additive, idempotent (`ADD COLUMN IF NOT EXISTS`), **no BOM**
  (first bytes `2d 2d 20`), passes `isSafeAdditiveMigration()` and the BOM migration test.
- `src/lib/repo-import.ts` (new, pure): `planRepoImport(repo, existing, now)` decides reuse vs create and builds the project draft
  (prettified name, `status: "docs"`, `repoFullName/repoUrl/repoPushedAt`, `importedAt`, `defaultBranch`, import context in
  `preferences`) + the one idea draft (title = repo name, pitch = repo description or `Imported from GitHub: owner/repo`,
  `features: "[]"`, `status: "approved"`); `reuseImportPayload(existing)` builds the idempotent re-import response.
- `src/lib/github.ts`: `getGitHubRepo(token, fullName)` — `GET /repos/{owner}/{repo}` through `gh()` (404 propagates as GitHubError);
  `src/lib/github-repos.ts`: `isValidRepoFullName` (rejects traversal / extra path segments).
- `src/app/api/github/repos/import/route.ts` (new): `POST { fullName }`. Real session; owner-scoped idempotency lookup
  (`repoFullName` case-insensitive + `importedAt not null`) → returns the existing project (`existing: true`, 200) and never
  duplicates; otherwise verifies the repo with the user's token, creates Project + Idea, returns `docsUrl` (`/docs/<ideaId>`),
  `refineUrl`, `exportUrl` (201). Honest errors: 400 bad name, 409 no connection (`needsReconnect`), 401 dead token
  (`needsReconnect`), 404 repo not reachable, 429 GitHub rate limit, 502/500 otherwise. Nothing is pushed to GitHub here.
- `scripts/repo-import-test.mjs`: Task 2 fixtures (create mapping, pitch fallback, private context, idempotent reuse, reuse without
  idea, owner/repo validation) + source guards (session, idempotency key, `getGitHubRepo`, no push call, error mapping, schema
  fields, migration additive + BOM-free).

**Verified**
- `node scripts/repo-import-test.mjs` → **ALL PASS** (`exit 0`, 47 checks).
- `node scripts/migration-bom-test.mjs` → **ALL PASS** (`exit 0`).
- `npx prisma generate` regenerated the client; `npx tsc --noEmit` → exit 0.
- Build Progress link verified by construction: import writes `repoFullName`/`repoUrl` on the Project, which is what
  `GET /api/projects/[id]/build-progress` reads (`linked: true`).
- Not verified live: `prisma migrate deploy` against the shared DB and a real import (no DB/`.env` locally). Migration is
  additive-only and was checked with the repo's own safe-migration validator.


## REPO-IMPORT T3 — Repo analysis snapshot (2026-12-27)

**Commit**: `4ca6d85` — REPO-IMPORT T3: repo analysis snapshot.

**What changed**
- `src/lib/repo-analysis.ts` (new, pure): `parseTree`, `summarizeFolders` (skips node_modules/.next/dist…),
  `detectEntryPoints`, `parseManifest` (package.json / requirements.txt / pubspec.yaml / composer.json / go.mod /
  Cargo.toml), `detectPackageManager`, `detectStack` (languages + manifest deps + tree signals), `redactSecrets`
  (PEM blocks, AWS keys, ghp_/github_pat_/xox*/sk-/AIza/Bearer, `*_SECRET|TOKEN|PASSWORD|API_KEY=…`), `countTodos`,
  `readmeHeadings` / `missingReadmeSections`, `buildRepoBrief` (assembles the stored brief; reuses
  `parseTasksProgress` + `parseReportsProgress` from `build-progress.ts`), `briefToPrompt` (compact factual prompt text).
- `src/lib/repo-snapshot.ts` (new, server): `buildRepoSnapshot(token, repo)` — metadata + languages + recursive tree
  (`?recursive=1`) + last 20 commits + key files ONLY from `KEY_FILE_PATHS` (`.env` is never fetched; its presence is
  recorded), **bounds: 200 KB per key file, 400 KB total read, 3000 tree entries**; every fetched string and commit
  message goes through `redactSecrets` before it is stored; `parseRepoBrief` reads the JSON defensively.
- `src/lib/github.ts`: `getGitHubLanguages`, `getGitHubTree` (parseTree), `listGitHubCommits` (20, empty repo → []).
- `src/app/api/github/repos/analysis/route.ts` (new): `GET ?projectId=` returns the stored brief (or `imported:false`);
  `POST { projectId }` rebuilds + stores it. Owner-scoped (`where: { id: projectId, userId }`), real session, honest
  409/401/404/403/429 errors, never pushes.
- `prisma/schema.prisma` + `prisma/migrations/20261227100000_repo_brief/migration.sql`: `Project.importBrief String? @db.Text`
  (additive, `ADD COLUMN IF NOT EXISTS`, BOM-free).
- `src/components/RepoAnalysisPanel.tsx` (new) + `src/app/docs/[ideaId]/page.tsx`: "Imported repo analysis" panel on the
  Docs page (stack chips, files, docs found, tasks checked, CI/tests/TODO facts, top folders, entry points, recent commits,
  honest notes, **Refresh analysis**) — self-hides for Tool-created projects.
- `scripts/repo-import-test.mjs`: Task 3 fixtures (tree parsing/truncation, folder summarisation, entry points, 4 manifest
  formats, stack detection, secret redaction, brief build with tasks/reports/facts/notes, prompt has no secret, `.env`
  never in the key-file list) + guards (bounds constants, redaction before use, owner-scoped route, additive migration,
  Docs page wiring).

**Verified**
- `node scripts/repo-import-test.mjs` → **ALL PASS** (`exit 0`).
- `node scripts/migration-bom-test.mjs` → **ALL PASS**; `npx prisma generate` ok; `npx tsc --noEmit` → exit 0.
- Not verified live: a real repo read against GitHub (needs Megah's connected token + DB). Live step for Ziggy: import a
  real repo → Docs page shows the analysis panel → **Refresh analysis** re-reads it; a private repo with `.env` shows
  "secrets file present" and no secret value anywhere.


## REPO-IMPORT T4 — Reverse documentation (2026-12-27)

**Commit**: `7eafb8a` — REPO-IMPORT T4: reverse docs.

**What changed**
- `src/lib/repo-docs.ts` (new, pure): `reverseMarker` / `hasReverseMarker` / `applyReverseMarker` (idempotent
  `> **Reverse-engineered from existing repo <owner/repo> on <date> — verify before trusting.**`), `repoDocsContext`
  (prompt block: "this app ALREADY EXISTS" + brief facts + required marker + no invention), `deriveStackLock`,
  `deriveTechDecisions` (only what the manifests actually pin: frontend/backend/database/auth — absent keys stay absent),
  `mapRepoDocPathToKind` (docs/PRD.md, TECH_SPEC→TECHNICAL_SPEC, PRD_v2→PRD, aliases), `planRepoDocImport` (longest
  document wins per kind; other paths reported as duplicates; unmapped reported), `gapAnalysisSection` (facts only),
  `appendGapSection` (idempotent), `finalizeImportedDocContent`.
- `src/lib/repo-analysis.ts`: `parseManifestEntries` (name + version spec) + `pinnedVersions`; brief manifests now carry
  `pinned: ["next@14.2.0", …]` so the gap section can list pinned versions without claiming they are outdated.
- `src/lib/docgen.ts`: `buildDocMessages` injects the repo block + marker into every doc prompt for imported projects;
  `generateDocForIdea` finalizes content deterministically on BOTH paths (AI and the deterministic DECISIONS doc):
  marker always, gap section on TASKS. Repair validation still runs before saving.
- `src/app/api/github/repos/docs/route.ts` (new): `POST { projectId, packOnly? }` — owner-scoped; builds the brief if
  missing; reads `docs/*.md` (≤20 files, ≤200 KB each, redacted) and saves each as its canonical doc through
  `saveDocWithSnapshot` **only when the project has no doc of that kind yet** (existing → `skippedExisting`, never
  overwritten); derives `stackLock`/`techDecisions` only where the project has none; then runs `runDocPack` (existing
  Finish-pack runner, same 18-doc contract, same AI gate). `packOnly: true` = follow-up slices for the client loop.
  Reads GitHub only — no push, no write.
- `src/components/RepoAnalysisPanel.tsx`: **Generate docs from repo** button — loops the pack slices, reports
  "N docs imported from the repo, X/Y docs ready".
- `scripts/repo-import-test.mjs`: Task 4 tests (marker format + idempotency, prompt context content, stack/decision
  derivation incl. "no fake auth", path→kind mapping, import plan with duplicate handling, gap facts, idempotent gap
  append, TASKS-only gap) + guards (docgen wiring on both paths, owner-scoped no-overwrite route, pack reuse + AI gate,
  no GitHub writes, derived values never overwrite user edits, panel action).
- `scripts/docgen-recovery-test.mjs`: test 8o's saved-variable literal updated from `result.content` to `finalContent`
  (same invariant: validated before saving).

**Verified**
- `node scripts/repo-import-test.mjs` → **ALL PASS** (`exit 0`).
- **Every** `scripts/*-test.mjs` → exit 0 (full sweep, incl. `docgen-recovery-test`).
- `npx tsc --noEmit` → exit 0.
- Finish-pack contract: imported projects go through the same `runDocPack` (applicable kinds, 18-doc banner) — no
  parallel doc system was added.
- Not verified live: an actual doc generation run against a real imported repo (needs Megah's token + DB + AI key).


## REPO-IMPORT T5 — Redevelop: new phases + PR export (2026-12-27)

**Commit**: `3c6866c` — REPO-IMPORT T5: Export as Pull Request.

**What changed**
- `src/lib/repo-pr.ts` (new, pure): `prBranchName` (`thetool/docs-<yyyymmdd-hhmm>`, UTC), `planPrAction` (open PR →
  same branch, merged/closed/none → fresh branch: duplicate-PR guard), `readTasksProgress`, `appendRedevelopPhases`
  (existing TASKS text kept verbatim, new phase numbered max+1, features → tasks + tests/docs/commit tasks;
  no features → TASKS untouched), `appendReportsEntry` (append-only), `buildPrReportEntry`, `buildPrBody`
  (`PR_TITLE` = "TheTool: documentation + redevelop plan").
- `src/lib/github.ts`: **one** Git Data write path — internal `commitFilesToRef` (blobs → tree → commit → ref move →
  verify) now used by BOTH `pushPackToGitHub` (default branch) and the new `pushFilesToBranch` (PR branch; creates the
  branch from the base HEAD when missing, refuses `branch === baseBranch`, never `force: true`). Added
  `openOrGetPullRequest` (422 "already exists" → returns the open PR instead of erroring) and `getPullRequest`
  (open / merged / closed).
- `src/app/api/github/repos/pr/route.ts` (new): `POST { ideaId, tool? }` — imported projects ONLY (Tool-created projects
  keep direct push); builds the export pack, merges the repo's own `docs/TASKS.md`/`TASKS.md` with the new redevelop
  phases (path preserved; pack copy dropped when the repo keeps TASKS at the root), appends ONE `REPORTS.md` entry to
  the existing file, counts new vs updated files from the repo tree, pushes ONE commit to the PR branch, opens/reuses
  the PR, stores `lastPrUrl/lastPrNumber/lastPrBranch`, clears the build-progress cache. Never calls
  `pushPackToGitHub` — the default branch is untouched by construction.
- `prisma/schema.prisma` + `prisma/migrations/20261227110000_repo_pr/migration.sql`: `Project.lastPrUrl/lastPrNumber/
  lastPrBranch` (additive, `ADD COLUMN IF NOT EXISTS`, BOM-free).
- `src/lib/build-progress.ts` + `/api/projects/[id]/build-progress` + `BuildProgressCard.tsx`: payload carries
  `pr { number, url, state, branch }`; state refreshed from GitHub on a fresh read (fail-soft), card shows
  "PR #n open — review & merge" / merged / closed with the PR link.
- `src/app/export/[ideaId]/page.tsx`: **Export as Pull Request** (only for imported projects, which no longer show the
  direct-push form) with the branch/base explanation, result line (new/updated files, appended tasks) and the PR link.
- `scripts/repo-import-test.mjs`: Task 5 fixtures (branch name, duplicate-PR guard open vs merged, TASKS merge + numbering
  + checked-task preservation + no-scope/no-TASKS cases, REPORTS append, PR body) + guards (single push implementation,
  no force, PR route never calls the default-branch push, schema+migration, Export page gate, Build Progress PR state).
- `scripts/github-export-test.mjs`: 2a literal updated (`git/refs/heads/${branch}` — the ref move now lives in the shared
  helper); same invariant.

**Verified**
- `node scripts/repo-import-test.mjs` → **ALL PASS**; **every** `scripts/*-test.mjs` → exit 0.
- `npx prisma generate` ok; `npx tsc --noEmit` → exit 0.
- Not verified live: a real PR against a real repo (needs Megah's token + DB + generated docs). Live step for Ziggy:
  imported project → Export → **Export as Pull Request** → PR appears, `main` unchanged, merge it, then **Refresh** on
  Build Progress shows "PR #n merged".


## REPO-IMPORT T6 — Guardrails + live proof (2026-12-27)

**Commit**: `e91523b` — REPO-IMPORT T6: guardrail locks.

**What changed**
- `scripts/repo-import-test.mjs`: per-endpoint guards for all five `/api/github/repos*` routes — real session only
  (`requireUser(req, { allowBypass: false })`), owner scoping (`auth.user.id` in every query), **token never in a
  response** (comments stripped before the check), `needsReconnect` on auth failures; rate-limit bucket covers every
  repos path with a numeric cap + window; 404 answers name the real cause ("can't see" / "isn't reachable"); rate-limit
  answers carry the retry hint.

**Verified locally**
- `node scripts/repo-import-test.mjs` → **ALL PASS** (`exit 0`).
- Every `scripts/*-test.mjs` → exit 0.
- `npx tsc --noEmit` → exit 0.
- `npx next build` → **succeeded** (all routes compiled, incl. `/repos` 3.39 kB and the five API routes).
- Guardrail audit: 5/5 endpoints `requireUser(req, { allowBypass: false })`, `auth.user.id` present in each, no
  `token:` key in any response, `GITHUB_REPOS_RULE` = 30 requests/min per IP covering `/api/github/repos/**`.
- Live site probe `HEAD https://thetool.megahent.cv/` → 200 (serving the previous build: T1–T6 are local, not pushed).

**Live proof checklist (needs Megah's connected GitHub + a deploy; NOT run — no credentials/DB in this environment)**

| # | Step | Status |
|---|---|---|
| 1 | Connect GitHub (Settings/Export) | not run live — OAuth connect flow unchanged |
| 2 | `/repos` lists private + public repos | not run live (fetch itself is `GET /user/repos` with the user token, `cache: "no-store"`) |
| 3 | Import a real repo | not run live |
| 4 | Analysis panel shows stack | not run live |
| 5 | Generate docs | not run live |
| 6 | Build Progress shows the repo | not run live (reads `repoFullName` written at import) |
| 7 | Export as PR | not run live |
| 8 | PR appears on GitHub, `main` untouched | not run live (branch push refuses `baseBranch`; no `pushPackToGitHub` call in the PR route) |
| 9 | Merge PR manually → Refresh Build Progress moves | not run live |

Steps for Ziggy: connect GitHub → **My Repos** → import a repo → Docs page shows **Imported repo analysis** → **Generate
docs from repo** → Build Progress lists it → Export page → **Export as Pull Request** → PR on GitHub, default branch
unchanged → merge → **Refresh** on Build Progress → "PR #n merged" + new %, committed tasks, new REPORTS entry.


---

# BUILD-PLAN-CLINE-GOOGLE-TRENDS — Google Trends idea source

Plan: `BUILD-PLAN-CLINE-GOOGLE-TRENDS.md` (RSS-only route approved by Megah 2026-12-27).

## TRENDS T1 — Spike + source adapter (2026-12-27)

**Commit**: `513f359` — TRENDS T1: Google Trends source adapter.

**Spike record (run from this machine, 2026-12-27)**
| Route | Result |
|---|---|
| `GET trends.google.com/trending/rss?geo=KE` | **200**, 21.8 KB, 10 `<item>`s (`ht:approx_traffic` 100+…`, `pubDate`, `ht:news_item`) |
| `GET trends.google.com/trending/rss?geo=US` | **200**, 19.7 KB, 10 items |
| `GET trends.google.com/trends/api/dailytrends?…&geo=KE\|US` | **404** (endpoint retired) |
| `GET trends.google.com/trends/api/explore` (widget JSON) | **429** on the first call (no cookies / datacenter IP) |

**Decision (approved)**: RSS only. Consequence stated honestly: the RSS carries an approximate-traffic **bucket**
(200+, 1K+…), not a percentage — so the growth label is derived from this app's own stored history
(New / Rising / Breakout / Falling / Steady; "Breakout" = ≥2.5× the previous bucket). No percentage is ever invented.

**What changed**
- `src/lib/engine/trends-parse.ts` (new, pure): `parseTrendsRss` (queries, geo, `ht:approx_traffic`, `pubDate`, dedupe),
  `parseDailyTrendsJson` (documented legacy shape, unused), `trafficBucket` ("1.5K+" → 1500), `growthLabelFor`,
  `strongestGrowth`, `trendAppAngle` (junk filter: sports fixtures / celebrity / news / lottery / weather dropped;
  app-shaped kept; everything else borderline → AI only), `trendExploreUrl` (geo-less so cross-geo dedupe works),
  `readGeoCache`/`writeGeoCache` (6h TTL, stale-but-readable), circuit breaker (`registerTrendsFailure`: 429/403 → 24h
  pause, 3 failures in a row → 15 min; auto-resumes; `registerTrendsSuccess` resets), `mergeTrendMetrics`
  (history points deduped per date+geo, capped at 14, growth from history).
- `src/lib/engine/trends.ts` (new, server): kill switch (`GOOGLE_TRENDS_ENABLED` setting → env, default ON), geos
  (`GOOGLE_TRENDS_GEOS`, default KE,US, max 6), per-geo 6h cache, circuit persisted in `AppSetting`
  (`GOOGLE_TRENDS_CIRCUIT`), fail-soft `collectTrends` (stale on failure, never throws), borderline queries classified
  by the model (max 5/run, cached 7 days, no user → dropped), one item per query across geos, `trendsStatus()` for admin.
- `src/lib/engine/sources.ts`: catalog entry `google-trends` ("Google Trends", RSS, enabled by default) + the
  boss-approved-exception note.
- `src/lib/engine/adapters.ts`: `case "google-trends"` (lazy import so pure tests stay alias-free).
- `src/lib/engine/idea.ts`: Trends items are demand signals — accepted by the idea filter, platform defaults to "both".
- `src/lib/engine/score.ts`: `google-trends` source weight 16 (boost by growth label lands in T2).
- `src/lib/settings.ts`: `GOOGLE_TRENDS_ENABLED` + `GOOGLE_TRENDS_GEOS` admin settings (env-backed).
- `scripts/google-trends-test.mjs` (new, `npm run test:trends`): RSS + legacy JSON fixtures, bucket parsing, growth
  labels, junk filter (real queries from the KE/US feeds), cache TTL / stale, circuit pause + auto-resume, history merge
  (dedupe, cap, corrupt input) + source guards.
- `scripts/engine-test.mjs`: registry now expects 13 sources (12 + google-trends).

**Verified**
- `node scripts/google-trends-test.mjs` → **ALL PASS**; every `scripts/*-test.mjs` → exit 0; `npx tsc --noEmit` → exit 0.
- Spike fetch is real network output (table above).


## TRENDS T2 — Ideas inbox + scoring (2026-12-27)

**Commit**: `1d83c04` — TRENDS T2: Trends in the Ideas inbox.

**What changed**
- `src/lib/engine/score.ts`: `trendGrowthBoost` (Breakout 18 > "+200%" 14 > Rising 12 > "+100%" 10 > New 8 >
  Steady 4 > Falling −2; percentage strings supported for a richer feed), `trendGeoBoost` (KE / any KE geo +4),
  Trends items decay over **7 days** (recency linear over 7 instead of 14) so a week-old spike sinks; the boost is
  added to the final score (still clamped 0–100).
- `src/lib/engine/sync.ts`: for `google-trends` the stored `metrics` are read back and today's buckets are merged with
  the history **before** scoring (`mergeTrendMetrics`), so the growth label and its boost reflect the real day-over-day
  jump; the same query across geos/days stays ONE `EngineItem` (canonical explore URL) with its history appended.
- `src/lib/ideas/types.ts`: `FeedSource`/`FeedCounts` gain `trends`, `FeedItem.badge`, new **Google Trends** chip.
- `src/app/api/ideas/feed/route.ts`: trends items map to the `trends` chip, label `Google Trends · KE/US` (from stored
  `metrics.geos`), and carry `badge` = growth label.
- `src/app/ideas/page.tsx`: the badge renders **loud** for Breakout (`▲ Breakout`, same emphasis as Top pick) and quiet
  for other labels, with a tooltip stating it comes from stored daily traffic buckets (not a percentage).
- `scripts/google-trends-test.mjs`: Task 2 fixtures — boost ordering, geo boost, score ordering
  (Breakout > Rising > Steady), KE vs US delta, 7-day decay curve, bounded score, canonical-hash dedupe, cross-geo/day
  history merge, plus guards (sync merges before scoring, inbox chip/label/badge, loud Breakout).

**Verified**
- `node scripts/google-trends-test.mjs` → **ALL PASS**; every `scripts/*-test.mjs` → exit 0; `npx tsc --noEmit` → exit 0.
- Not verified live: a real crawl run with Trends items (needs the DB + a connected run).


## TRENDS T3 — Refine demand proof (2026-12-27)

**Commit**: `d2527e7` — TRENDS T3: Refine demand proof.

**What changed**
- `src/lib/trend-context.ts` (new, pure): `trendFactFromMetrics` (growth label, geos, traffic bucket, stored bucket
  points, explore URL — from real stored metrics only) and `formatTrendContext` (the prompt block: query, geos, growth
  label, latest bucket, dated bucket history, explore link, and the rule "never state a percentage or growth number
  that is not written here"). **No data → empty string**, so prompts say nothing about trends instead of inventing one.
- `src/lib/engine/trend-demand.ts` (new, server): `lookupTrendDemand(userId, query)` — stored `EngineItem` first, then
  one polite `collectTrends` (6h geo cache), 10-minute lookup cache; honest statuses `ok | no-data | paused | disabled`
  with plain-English notes; `related` is always `[]` because the public RSS carries no related queries (stated in the
  UI instead of faking them).
- `src/app/api/trends/demand/route.ts` (new): `GET ?q=` (real session, 400 on missing q, 30/min bucket) + rate-limit
  rule in `src/lib/rate-limit.ts`.
- `src/components/TrendDemandPanel.tsx` (new) + `src/app/refine/[projectId]/[ideaId]/page.tsx`: **Demand · Google
  Trends** panel under Product Identity — growth badge (Breakout loud), geo pills, traffic bucket, a tiny bucket-history
  sparkline (real points), explore link, and a **Check demand** keyword box with honest no-data / paused / off states.
- `src/app/api/refine/chat/route.ts`: the trend block is appended to the Refine chat context (real numbers only).
- `src/app/api/engine/items/[id]/to-refine/route.ts`: a Trends item carries the demand block into `project.preferences`
  (read by Refine chat AND by every generated doc — the PRD cites geo + dates), Metrics added to the item select.
- `scripts/google-trends-test.mjs`: Task 3 fixtures (fact build, empty/no-data excludes, block content, no invented %,
  percentage-style label formatting) + guards (chat injection, to-refine preferences, panel mount + Check demand box,
  honest states, endpoint auth + rate limit).

**Verified**
- `node scripts/google-trends-test.mjs` → **ALL PASS**; every `scripts/*-test.mjs` → exit 0; `npx tsc --noEmit` → exit 0.
- Not verified live: the panel against a real trending keyword and a real PRD citing it (needs DB + AI key).


## TRENDS T4 — Hunter badge + Auto-Pilot spike alerts (2026-12-27)

**Commit**: `faeb4e9` — TRENDS T4: Hunter trend badge + Trend spike cards.

**What changed**
- `src/lib/engine/trends-parse.ts`: `trendBadgeForKeyword` (matched against STORED trend items only; only `Breakout`
  or `Rising` earns a badge; loudest label wins; keyword-in-query matches allowed) and `selectTrendSpikes` (Breakout
  only, deduped by query, KE-first ordering then score, hard cap 3/day).
- `src/app/api/engine/trends/spikes/route.ts` (new): `GET` the Auto-Pilot "Trend spike" cards from today's stored
  trend rows (fetchedAt ≥ 24h, take 50, score order) — **no live Trends call**, fail-soft `{ spikes: [] }`, respects the
  kill switch.
- `src/app/api/ideas/feed/route.ts` (Hunter): loads the user's stored trend items once (14 days, 120 rows), then badges
  Play Store opportunities whose keyword is rising/breakout — bounded to **20 keyword lookups per feed call**, fail-soft.
  The badge reuses the existing `badge` field so the inbox renders Rising quietly and Breakout loudly.
- `src/app/feed/page.tsx`: **Trend spikes** section above the feed (Breakout pill, geo pills, query, summary) with
  one-tap **Refine this idea** → the existing `/api/engine/items/[id]/to-refine` handoff (`buildThis`).
- `scripts/google-trends-test.mjs`: Task 4 fixtures (badge match/no-badge for steady+falling, substring match, loudest
  wins; spike selection: only Breakout, max 3, KE first, dedupe, cap can't be raised, no-breakout → none) + guards
  (spikes endpoint cached-only + fail-soft; feed page card + handoff; Hunter bounded lookup).

**Verified**: `node scripts/google-trends-test.mjs` → ALL PASS; every `scripts/*-test.mjs` → exit 0; `tsc --noEmit` → 0.
**Not verified live**: a real crawl producing a Breakout card and a keyword badge (needs DB + a run).


## TRENDS T5 — Guardrails + live proof (2026-12-27)

**Commit**: `d8afbfd` — TRENDS T5: guardrails.

**What changed**
- `src/lib/engine/trends-parse.ts`: `trendSourceNotice({enabled, paused, reason})` — "" when healthy;
  "Google Trends paused (rate limit) — other sources unaffected. It resumes automatically."; the repeated-failure
  variant; "Google Trends is off (kill switch) — its items are hidden; other sources unaffected."
- `src/app/api/engine/trends/status/route.ts` (new): signed-in status line for the Sources panel.
- `src/app/api/admin/trends/route.ts` (new): admin-only (`isAdminUser`, 403 otherwise) status — on/off, geos, paused +
  resume time, last HTTP status, per-geo cache (last fetch time, item count, fresh/stale).
- `src/components/settings/AdminSettings.tsx`: **Google Trends** group in the System vault (source on/off +
  geos list via the existing encrypted settings) and a **Google Trends source · status** card (On / Paused / Off pill,
  geos, HTTP status, resume time, per-geo last fetch, and the "pauses 24h on 429/403, resumes automatically" note).
- `src/components/scout/SourcesPanel.tsx`: shows the paused/off notice above the source list.
- Kill switch hides the source cleanly: `/api/ideas/feed` skips `google-trends` rows when off; `/api/engine/items`
  excludes it from the Auto-Pilot feed (and an explicit `source=google-trends` request answers an honest empty page
  with `sourceDisabled: true`); the spikes endpoint already returns `[]`; the adapter already fetches nothing.
- `scripts/google-trends-test.mjs`: Task 5 fixtures (notice wording for healthy / rate-limit / repeated-failure / off;
  **simulated 429**: paused immediately, still paused at 23h, auto-resumed at 24h) + guards (status + admin routes,
  Admin Settings group + card, Sources panel notice, kill-switch filters in inbox + feed, per-geo catch + paused branch).

**Verified**
- `node scripts/google-trends-test.mjs` → **ALL PASS**; every `scripts/*-test.mjs` → exit 0.
- `npx tsc --noEmit` → exit 0; **`npx next build` → succeeded** (all routes compiled).
- Live probe `HEAD https://thetool.megahent.cv/` → 200 (old build — T1–T5 are local, not pushed).

**Live proof checklist — NOT RUN (no GitHub token, DB or production deploy in this environment; every step below needs Megah's live session)**

| # | Step | Status |
|---|---|---|
| 1 | Crawler run shows Trends items in the inbox with `Google Trends · KE/US` + growth badge | not run live |
| 2 | A breakout idea (Breakout badge loud) reaches Refine | not run live |
| 3 | Refine Demand panel shows the numbers and the PRD cites the trend (geo + date) | not run live |
| 4 | Hunter opportunity shows a trend badge for a rising keyword | not run live |
| 5 | Auto-Pilot Feed shows a Trend spike card (max 3/day, KE first) | not run live |
| 6 | Kill switch off (Settings → Admin → System vault → `GOOGLE_TRENDS_ENABLED=off`) hides the source cleanly | not run live (code path tested) |
| 7 | Simulated 429 pauses the source for 24h without breaking the crawl | circuit proven in the unit test; live run not done |


---

## FIX — "My Repos" nav icon rendered as `_2` (2026-12-27)

**Commit**: `17f2d1a` — My Repos nav icon fix.

**Root cause**: the nav item used the Material Symbols ligature `inventory_2`, and the self-hosted
`/fonts/material-symbols-outlined.woff2` subset has **no ligature for it** — the browser fell back to drawing the raw
text, so the sidebar showed `inventory_2` clipped to `_2` next to the label. Measured live in Brave on
`https://thetool.megahent.cv/login`: `inventory_2` laid out at **60px** at 24px font (raw text) while real icons lay out
at ~24px.

**Verified in the same live run** (all icons used across the 11 tasks, plus the nav): `inventory`, `folder_open`, `hub`,
`storage`, `source`, `deployed_code`, `widgets`, `download`, `code`, `folder`, `monitoring`, `bookmarks`, `workspaces`,
`merge`, `trending_up`, `folder_off`, `open_in_new`, `alt_route`, `call_merge`, `insights`, `bar_chart`, `task_alt`,
`history`, `policy`, `speed`, `toggle_on`, `note_add`, `auto_awesome`, `drive_folder_upload` → 24px (real glyphs).
**Only `inventory_2`** (and unused `pull_request`) are missing.

**Fix**: both nav spots (desktop sidebar + mobile drawer) now use `inventory`. Added a guard to
`scripts/repo-import-test.mjs` so `inventory_2` cannot come back. `scripts/repo-import-test.mjs` → ALL PASS,
`npx tsc --noEmit` → exit 0.


---

## FIX — Google Trends inbox empty (junk filter dropped every RSS title) (2026-12-27)

**Commit**: `b537854` — FIX: Google Trends inbox empty (rebased onto `c6a5a32`).

**Root cause**: the Google Trends junk filter was absolute. Real RSS days are often 100% celebrity/sport/news
(`diego forlan`, `hull city vs liverpool`, `chadwick boseman`, …), so `trendAppAngle` dropped every title and the source
produced **0 items** — an empty Trends inbox even though the fetch itself worked.

**Fix (top-3-per-geo fallback, scored low)**
- `src/lib/engine/trends-parse.ts`: new pure `selectTrendEntries(entries, { accepted, accept, maxWeakPerGeo })` —
  app-shaped (and AI-accepted borderline) entries **always** pass as normal (`weak: false`); each geo then keeps its
  **top 3** remaining entries in Google's own feed order as weak fallbacks. `TRENDS_WEAK_PER_GEO = 3`, `trendEntryKey`.
- `src/lib/engine/trends.ts`: `collectTrends` uses it; a weak item gets `metrics.weak = 1`, tag `news spike`, summary
  "… · news spike — weak app angle", and its growth label is still stored (real data) but not badged. An item surfaced as
  weak in one geo and app-shaped in another is **not** weak (any real sighting wins).
- `src/lib/engine/score.ts`: `isWeakTrendItem` + `TREND_WEAK_MAX_SCORE = 10` — weak items take `raw − 30` clamped to
  ≤ 10, so **every** real app-shaped trend (≥ ~12 even a week old) ranks above them; app-shaped trends score exactly as
  before (growth + KE boost + 7-day decay untouched).
- `src/lib/engine/sync.ts`: the `weak` flag survives the history merge (`merged.weak = …`).
- `src/app/api/ideas/feed/route.ts`: weak → badge **"News spike — weak app angle"** (app-shaped keep the growth badge);
  weak rows are excluded from the Hunter trend-badge lookup.
- `src/app/api/engine/trends/spikes/route.ts`: weak rows never become "Trend spike" cards.
- `src/lib/trend-context.ts` + `src/lib/engine/trend-demand.ts`: a weak spike yields **no** demand-proof fact (never
  cited in a PRD / Refine prompt); "Check demand" says plainly that the keyword only appeared as a news spike.
- `src/app/ideas/page.tsx`: the badge tooltip explains the weak label ("kept so the inbox never goes empty, scored low").
- `scripts/google-trends-test.mjs`: **all-junk RSS fixture (6 KE + 6 US real junk titles) → 3 items per geo, weak,
  top-of-feed order, 6 dropped**; app-shaped entries stay normal and list first; AI-accepted borderline counts as
  app-shaped; `maxWeakPerGeo: 0` restores strict mode; weak score ≤ 10 and below app-shaped (also a week-old app-shaped
  trend still beats a fresh weak spike); weak → no demand fact; guards for the badge text, sync flag, spikes/Hunter
  exclusion.

**Verified**
- `node scripts/google-trends-test.mjs` → **ALL PASS**; every `scripts/*-test.mjs` → exit 0; `npx tsc --noEmit` → exit 0;
  `npx next build` → succeeded.
- Live proof (after deploy, Brave, signed-in session on https://thetool.megahent.cv, 2026-12-27):
  `POST /api/engine/sync { sourceKeys: ["google-trends"] }` → run `ok`, **found 7 · inserted 6 · updated 1 · analyzed 1**.
  `GET /api/engine/items?source=google-trends` → **7 items = 1 app-shaped + 6 weak** (3 weak for KE, 3 for US).
  `GET /api/ideas/feed` → `counts.trends = 7` (all 347). Inbox rows: `bank` (Google Trends · KE) badge **New**,
  score **signal 59**; the 6 news spikes (`sam elliott`, `elizabeth hurley christmas photo`, `truck`,
  `president of the democratic republic of the congo`, `hezbollah`, `kenya meteorological department`) badge
  **News spike — weak app angle**, score **signal 10** each — every app-shaped trend ranks above them.
  (One `engineSourceRun` row is left `running` from my first probe, whose page-eval was cut at 30s after the items
  were already written; the next run completed `ok` and the count stayed 7 — no duplicate items.)


---

## ENGINE — stale `engineSourceRun` cleanup + reaper guard (2026-12-27)

**Commit**: `c6c6282` — ENGINE: stale-run reaper.

**Finding (step 1 — the row I flagged was NOT stuck)**
Grepped the live runs API (`GET /api/engine/runs`) on the signed-in session:

| id | source | startedAt | status | end state |
|---|---|---|---|---|
| `cmy5r1xf2000e104c6200echy` | google-trends | 2026-12-27T11:13:00.015Z | **ok** | finished 11:15:11 · found 7 · inserted 6 · updated 1 · analyzed 1 |
| `cmy5r4s0p001c104ccqrkx8tn` | google-trends | 2026-12-27T11:15:12.986Z | **ok** | finished 11:16:03 · found 7 · updated 7 · analyzed 3 |

The probe's client-side abort (my 30 s page-eval cut) did **not** kill the serverless function — it kept running and wrote its
run row through to `ok` (that row is the one that inserted the 6 weak items + updated `bank`). So **no row was marked
failed**: overwriting a correct `ok` record with `error` would have falsified the audit trail and contradicted the 7
items it actually wrote. Global stuck check (admin report) confirms `stuckCount: 0` across all users.

**Guard (step 3)**
- `src/lib/engine/reaper-policy.ts` (new, pure): `STALE_RUN_MS = 15 min`, `STALE_RUN_NOTE`
  ("Run left \"running\" over 15 minutes — marked failed by the stale-run reaper; superseded by the next sync."),
  `isStaleRunningRun(run, now, staleMs)` — status must be "running" AND started strictly more than 15 min ago.
- `src/lib/engine/reaper.ts` (new): `reapStaleEngineRuns({ userId?, note?, now?, staleMs? })` → `findMany` stuck ids →
  `updateMany` **status "error", error = note, finishedAt = now** (rows kept, never deleted), returns
  `{ reaped, ids, stuckRemaining }`; fail-soft (a reaper error logs and returns zeros — it can never break a sync).
  `listStuckEngineRuns()` = read-only report (id, userId, sourceKey, startedAt, ageMinutes).
- `src/lib/engine/sync.ts`: `syncUserEngine` now calls `await reapStaleEngineRuns({ userId, now: opts.now })` **before**
  `ensureEngineConfigs` / before any `prisma.engineSourceRun.create` — so every sync self-heals.
- `src/app/api/admin/engine-runs/reap/route.ts` (new, admin-only via `isAdminUser`, 403 otherwise):
  `GET` → `{ thresholdMs, note, stuckCount, stuck[] }` (read-only), `POST` → runs the reaper now
  (optional `{ note }`) → `{ ok, reaped, ids, stuckRemaining }`.

**Verification (step 4, live)**
- `GET /api/admin/engine-runs/reap` → `{ stuckCount: 0, stuck: [], thresholdMs: 900000 }` — **zero rows stuck
  "running" older than 15 min** (all users). `POST` → `{ reaped: 0, ids: [], stuckRemaining: 0 }` (nothing to reap).
- Fresh `POST /api/engine/sync { sourceKeys: ["google-trends"] }` → run `cmy5s6y0w000eb1c5aviyagxj`
  **status ok** · found 7 · inserted 5 · updated 2 · analyzed 3 · `running` rows afterwards: **0**.
- Inbox check right after: **12** trends items, **12 distinct queries** (no duplicates) — 1 app-shaped `bank`
  (KE, score 58.6) + 11 news-spike fallbacks (score 10). The count is 12 rather than 7 because Google's RSS rotated
  between runs: this run's 7 = 3 weak KE + 3 weak US + `bank` (2 updated + 5 new queries); the earlier run's weak items
  stay until dismissed. Dedupe verified by 12 distinct titles.

**Tests / build (step 5)**
- `scripts/engine-test.mjs` → **41 passed, 0 failed** (new: threshold = 15 min; stale boundaries incl. exactly-15-min
  and missing/garbage/ISO `startedAt`; ok/error rows never reaped; note wording; reaper called BEFORE
  `engineSourceRun.create`; updateMany + status/error/finishedAt and no delete; fail-soft; admin-only route).
- Every `scripts/*-test.mjs` → exit 0; `npx tsc --noEmit` → exit 0.
- Deploy: pushed `c6c6282`, `GET /api/admin/engine-runs/reap` returned **401** unauthenticated right after (route live),
  then 200 from the signed-in admin session → Vercel deploy of `c6c6282` is serving.

