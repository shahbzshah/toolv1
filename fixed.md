# fixed.md — fix plan for FIX-PACK-KILO.md

Status: **plan only, no code changed yet.** Written against HEAD `31e8296`.
Scope: the 8 tasks in `FIX-PACK-KILO.md`, exact scope only. One commit per task, pushed, Vercel READY,
report appended to `REPORTS.md` (task, root cause, files, commit, tests, live-test steps).

Rules kept from the pack: read before change, root-cause fixes, no UI redesign, no secrets in
code/commits/logs, standalone users connect their own Git/key/data, never stall on a blocked task.

---

## 0. How this plan was checked

Read: `FIX-PACK-KILO.md`, `src/lib/ai.ts`, `src/lib/docgen.ts`, `src/app/api/docs/generate/route.ts`,
`src/app/api/docs/route.ts`, `src/app/api/docs/consistency/route.ts`, `src/app/docs/[ideaId]/page.tsx`,
`src/lib/constants.ts`, `src/lib/decisions.ts` (exports), `src/app/api/refine/save-brief/route.ts`,
`src/app/api/refine/draft/route.ts`, `src/app/api/scout/prd/route.ts`, `src/lib/scout/prd.ts`,
`src/lib/scout/project.ts`, `src/lib/scout/review-brief.ts`, `src/app/api/engine/items/[id]/to-refine/route.ts`,
`src/app/api/stitch/sync/route.ts`, `src/app/api/stitch/generate/status/route.ts`,
`src/app/stitch/[projectId]/[ideaId]/page.tsx` (send/watch/fix prompts), `src/app/api/design/analyze-coverage/route.ts`,
`src/lib/design-lint.ts`, `src/app/api/stitch-review/route.ts`, `src/lib/export-pack.ts`,
`src/app/api/export/preview/route.ts`, `prisma/schema.prisma`, `src/app/page.tsx` (dev-text line).

Commands:
- `npx tsc --noEmit`
- `npm run test:detector`, `test:design`, `test:engine`, `test:stitch`, `test:stitch-merge`, `test:color`,
  `test:sitemap`, `test:security`, `test:worker`, `test:demand`, `test:seo`, `test:password`
- new scripts added by this plan (§4) via `node scripts/<name>.mjs`

---

## 1. Root causes found (evidence → why it fails)

| # | Symptom | Root cause in code |
|---|---|---|
| T1 | Empty response, stubs counted ready, pack dies at 6/18, 29–36 min | `ai.ts` `chat()` sends `max_tokens` and reads only `choices[0].message.content` (lines 275–284). It never reads `finish_reason`, `usage`, or `reasoning_content`. A reasoning model that spends the budget on hidden thinking returns empty content → retried once with `min(base*2, 8192)` then thrown as "returned an empty response". Nothing logs model/finish_reason/tokens/content length. `chatStream()` (the Regenerate/SSE path) has **no** recovery at all. `docgen.ts:372` always calls `chat()` with `maxTokens: 3500`, `timeoutMs: 240_000`, no fallback model, no stub check, no compact/split variant — and `generateDocForIdea` saves whatever comes back, so a 22-word truncated doc is saved and counted ready. Finish pack lives entirely in browser state (`docs/[ideaId]/page.tsx:536-566`): `failedDocs` is React state only; the `__abort__` branch (line 556) returns **without** `setGenState(null)`, leaving the button stuck disabled with no error; a reload loses progress → second click needed. `generateSingle` can run 240 s × 2 attempts inside a route with `maxDuration = 300`, so the platform can cut the request. |
| T2 | PRD is a statement-import template, outdated, contradicts monetization | Intake PRD is **deterministic** (`src/lib/scout/prd.ts`, no AI): `domainOf()` matches loose words (`expense|account|budget|statement|float|payment|invoice|ledger` → `ledger`), and `DOMAINS.ledger` literally contains `Import — drop a statement (PDF/CSV)…`, `POST /api/import`, "Statement parser". `writePrd` hardcodes non-goal `- Paid billing / wallet / subscription tiers in v1` (line 223) regardless of monetization. `createPrdProject` writes that PRD at creation; `refine/save-brief` writes `REFINED_BRIEF` + sets idea approved but never regenerates PRD and never touches `idea.updatedAt`, so the "May be outdated" rule never fires on brief save. The PRD prompt (`constants.ts:22-27`) does not demand a verbatim locked-feature section, screens list, or monetization alignment. |
| T3 | "Web application" header on Android/Mac, decisions 0/7, contradictions | `Project.platform` is only set by Hunter send-to-builder (`"mobile"`) and the Design page switch (`PATCH /api/projects/[id]`). `createPrdProject` (mind chat, rooms, scout PRD) creates `Project` **without** `platform` (`project.ts:126-132`); `to-refine` leaves it `null` when the item has no platform hint. `docgen.ts:187-192` builds `platformLine` only for `"mobile"`/`"web"` and returns `""` for null (model free-wheels to Next.js/Firebase/SQLite); the mobile line also says "(this idea came from a Play Store scan)", wrong for mind/crawler. Nothing auto-locks `techDecisions`/`stackLock` on brief save. `techDecisionsBlock` is injected for all AI kinds (`docgen.ts:214-215`) but renders `""` when the object is empty. |
| T4 | Dardo landed with 2 junk features ("hackernews") | HN adapter tags items `tags: ["hackernews", "show hn"]` (`lib/engine/adapters.ts:74`). `to-refine` falls back to `featureSource = [source.wedge, ...source.tags, ...tags]` → `cleanFeatureList` (`review-brief.ts:45`). `isTagLikeFeature` uses `TAG_WORDS`, which has `"hacker news"`, `"show hn"`, `"github"`, `"reddit"` but **not** `"hackernews"`; any single word ≥6 chars not in the set passes → "hackernews" becomes an MVP feature. With <4 real features no draft is requested (`refine/draft` refuses when `features.length > 0`), so no Draft button appears. Audience defaults to `"General users"` (`to-refine:119`), monetization to `null`. Pitch is cut mid-sentence by `pitchOf()` slicing at 320 chars (`project.ts:41-47`) and `slice(0,4000)` in to-refine. |
| T5 | 1 screen imported, "No screens listed" toast, fix sends dead-end | `watchForGeneratedScreens` (`stitch page:667-709`) runs only on a 409-generating or network drop, polls 25 s × 12, and **stops at the first arrival** (`if (arrived > 0) { …; return; }`) — partial imports never continue to the full set. A normal successful send returns, imports whatever Stitch listed at that instant (often 1 screen) and starts no watcher. `sync` route maps any upstream "has no screens yet" to `{ ok: true, noScreens: true }` (line 104-107) without checking `generatingAt`; the page toast says "No screens listed in Stitch yet…" (line 908-909). Coverage/lint fix sends go through `/api/stitch/generate` edit mode, which fails `STITCH_NO_SCREENS_TO_EDIT` when `list_screens` is still empty (route line 527) — a dead end while Stitch is mid-generation. Buttons are not disabled during generation/partial import. |
| T6 | Coverage misses visible content; button-without-name survives lint fix | `design/analyze-coverage/route.ts` cuts each screen's text at **4000 chars** (line 122), strips all attributes (losing `aria-label`, `alt`, `placeholder`, `<title>`), sends no synonym guidance and relies 100% on the model (temp 0.1) — misses like expiry/perishable or on-device/Whisper are lexical gaps. Only 20 uploads are read (`take: 20`). Lint `button-without-name` (`design-lint.ts:248-263`) is a real finding for icon-only buttons, but `buildLintFixPrompt` (`stitch page:1118-1145`) groups by `severity\|ruleId\|suggestion`: it names screens, never the specific buttons, and the suggestion allows "visible text **or** aria-label **or** title" — Stitch returns buttons still unnamed, and nothing re-runs lint to verify or retry. |
| T7 | Audit stale, export claims 0 contradictions, 19 vs 18 | Audit is computed on demand (`/api/docs/consistency` reads live docs; no persistence, no "changed since last audit" marker) and the Docs page only calls `loadConsistency()` in `loadAll` — never after `generateAll`/`retryDoc`/`regenerateOne`, so it stays stale until Re-check. Export `README.txt` consistency section prints only `checkConsistency` issues and otherwise says "No contradictions detected…" without listing **missing** docs; export page wording "gaps are informational" is not tied to counts. Counting: the index always renders all 19 `DOC_KINDS` rows (`visibleKinds.length / DOC_KINDS.length`, groups 5/5/9) while the counter/audit use `applicableKinds(idea)` (18) — and each surface builds its own `ideaLike` (features string vs array, category), so denominators can disagree. |
| T8 | Minor list | (1) Design page prints `"No platform set yet"` (`stitch page:1928`) from `Project.platform` while the badge/prompt reads `StitchPrompt.platform` → same write-time gap as T3. (2) Features are read from different places (`project.ideas orderBy createdAt desc take 1` in coverage vs approved idea in docs vs `REFINED_BRIEF` text) — no single locked accessor. (3) Synthesis Scorecard keeps `review` only in component state (`stitch page:2588+`); gate score and review score are two unrelated numbers, neither persisted. (4) `src/app/page.tsx:237` prints dev text `"no digest on disk yet — run node src\run.mjs"`; `SourcesPanel.tsx:75` prints "run the crawler on this PC"; scan hint not conditioned on completed scans; card why text goes through `oneLine()` truncation; opportunity score (0–100) vs wedge score (0–100) labels are ambiguous. (5) `lib/scout/research-agents.ts` `wikiHits()` returns Wikipedia hits and `websearch.ts` (SearXNG) returns marketplace/shopping hits (Kilimall etc.) with no facet filter or relevance gate for competitor research. (6) Scout chat/rooms return the real `created.refineUrl` in `meta`, but assistant text can echo model-written `/refine/...` links with guessed IDs. (7) Chama Stitch 404: Stitch projects are scoped to the Stitch account owning the API key; `resolveStitchKey` prefers the user's key else the app key (`lib/stitch.ts:97`) and the key used is never recorded. A project created with the app/workspace key is invisible in the user's signed-in Stitch account → 404. Needs prod confirmation of which key source created Chama's project, then fix key selection/surfacing. |


---

## 2. Shared groundwork (build once, reused by several tasks)

1. **AI call telemetry + recovery primitive** — `src/lib/ai.ts`
   - Add `chatDetailed(messages, opts)` returning `{ content, finishReason, usage, reasoning, model, provider }`; keep `chat()` as a thin wrapper so existing callers don't change.
   - Log one structured line per call (no secrets, no prompt text): `[ai] provider=… model=… attempt=… finish_reason=… prompt_tokens=… completion_tokens=… content_len=… reasoning_len=… ms=…`.
   - Read `choice.message.reasoning_content ?? choice.message.reasoning` defensively.
2. **Doc health helpers** — new `src/lib/doc-health.ts` (pure, testable with node):
   - `isStubDoc(text)`: word count < 100, or truncated (ends mid-word / unbalanced code fence), or no `#` heading for doc kinds that must start with one. Never saves a stub.
   - `acceptReasoningAsDoc(reasoning)`: only when it contains a real markdown doc (level-1 heading + ≥100 words + not a meta/planning preamble). Never save thinking text.
   - `sentenceSafeCut(text, max)`: cut at last sentence terminator (used by pitch/quoting fixes in T4).
3. **Platform + decisions helpers** — `src/lib/platforms.ts`, `src/lib/decisions.ts`
   - `inferAppPlatform(text) → "mobile" | "web" | null` (shared by scout/engine/refine).
   - `deriveDecisions(platform, brief) → TechDecisions` and `deriveStackLock(platform)` (reuse the Design switch's stack constants so one source of truth).
   - `mergeDecisions(existing, derived)`: only fills keys that are empty; never overwrites a user lock.
4. **One canonical feature accessor** — new `src/lib/locked-features.ts`
   - `getLockedIdea(ideaId)` → approved idea (fallback newest) + parsed `features[]`; used by coverage, PRD, docs, export.
   - `getApplicableKinds(ideaLike)` remains `applicableKinds` in `constants.ts`; every surface builds `ideaLike` through one shared `toIdeaLike(idea, project)` so denominators match (T7).
5. **DB migration** (`prisma/migrations/…_docgen_runs`):
   - New model `DocGeneration { id, ideaId, kind, status ("queued"|"generating"|"ready"|"failed"), attempts Int, error String?, updatedAt, @@unique([ideaId, kind]), @@index([ideaId, status]) }`.
   - `StitchPrompt`: `keySource String?`, `expectedScreens Int?` (T5/T8).
   - `Project`: `designReviewAi String?` (persisted last synthesis/review JSON keyed by versionKey, same pattern as `coverageAi`) (T8).
   - `Document`: no new column needed — staleness stays `idea.updatedAt` vs `document.updatedAt`; T2 makes sure brief save/PRD regen touch them.
6. **Server-side doc pack runner** — new `src/lib/doc-pack.ts` + `POST /api/docs/pack`
   - Processes doc kinds in a loop with a **time budget** (≤ 240 s per call, `maxDuration = 300`), persisting `DocGeneration` status per kind before/after each doc; stops cleanly and returns `{ done, remaining[], failed[] }`.
   - Per-doc ladder: attempt 1 (3500 tokens) → attempt 2 (8192, "final markdown only") → attempt 3 (compact/split prompt for DATABASE_SCHEMA/API_SPEC/TASKS/SYNC_SPEC) → attempt 4 (fallback model if `DOCGEN_FALLBACK_MODEL`/`MEGAHAI_FALLBACK_MODEL` setting exists). ≥3 attempts before `failed`.
   - Stub guard runs before save; a rejected stub retries, never overwrites a good previous version.
   - At pack end: one auto-retry pass over `failed` docs, then return.
   - Client (`generateAll`) calls `/api/docs/pack` in a loop until `done`, renders persisted failures with their `error` on the card, and resumes after reload from `DocGeneration` rows. `chatStream`/Regenerate path reuses the same ladder (stream first; on empty/short, fall back to non-stream ladder).


---

## 3. Execution plan (ordered, one commit each)

### T1 — Docs pack ships 18/18 (commit 1)
Root cause: §1 T1. Files: `src/lib/ai.ts`, `src/lib/doc-health.ts` (new), `src/lib/doc-pack.ts` (new),
`src/lib/docgen.ts`, `src/app/api/docs/pack/route.ts` (new), `src/app/api/docs/generate/route.ts`,
`src/app/docs/[ideaId]/page.tsx`, `prisma/schema.prisma` + migration.
Steps:
1. `chatDetailed` + telemetry log line in `ai.ts` (keep `chat()` signature). Read `finish_reason`, `usage`, `reasoning_content`.
2. `doc-health.ts`: `isStubDoc`, `acceptReasoningAsDoc`, `sentenceSafeCut`. Rule: reasoning accepted only as a real markdown doc; stubs <100 words rejected and retried.
3. `docgen.ts`: replace the single `chat()` call with the ladder helper (deadline-aware timeouts, e.g. 90 s + 90 s + 90 s under 280 s); call `isStubDoc` before `saveDocWithSnapshot`; optional compact prompt (`buildDocMessages(ideaId, kind, { compact: true })` trims design context and splits DATABASE_SCHEMA/API_SPEC/TASKS/SYNC_SPEC into part 1/part 2 then joins); fallback model from Settings when configured. Log per failed doc: kind, model, finish_reason, usage tokens, content length, reasoning length.
4. `api/docs/pack/route.ts` + `lib/doc-pack.ts`: resumable pack run with `DocGeneration` upserts, time budget, auto-retry of failed docs once at end. `api/docs/generate` writes the same `DocGeneration` rows so single retries stay in sync.
5. Docs page: `generateAll` loops `/api/docs/pack` until `done`; `failedDocs` seeded from `DocGeneration` on load (persisted failure reason shown on card); fix the `__abort__` early-return to always clear `genState` (try/finally); never require a second click. Keep all existing copy/styling.
Tests: new `scripts/docgen-recovery-test.mjs` (mock `fetch`: empty content with `finish_reason:"length"` → ladder escalates; reasoning-only response rejected unless real markdown; stub detection; 3-attempt minimum; fallback model used when set). Existing `test:security`, `test:worker`, `test:design` still pass; `npx tsc --noEmit`.
Acceptance: fresh Play Store project Finish pack → 18/18 (or 17/17) in one click, no silent stop, failure reasons visible, reload resumes.

### T2 — PRD matches locked Refine features (commit 2)
Root cause: §1 T2. Files: `src/lib/scout/prd.ts`, `src/lib/scout/project.ts`, `src/app/api/refine/save-brief/route.ts`,
`src/lib/constants.ts` (PRD instructions), `src/lib/docgen.ts` (regenerate hook), `src/app/docs/[ideaId]/page.tsx` (stale badge for PRD).
Steps:
1. Scope the template: `domainOf` only returns `ledger` on explicit statement/import signals (`bank statement`, `statement import`, `import statement`, `csv/pdf statement`, `sms transactions`); expense trackers go to `generic`. Make `- Paid billing / wallet / subscription tiers in v1` conditional on the brief's monetization (never contradict paid/freemium/subscription).
2. `save-brief`: after writing `REFINED_BRIEF`, touch `idea.updatedAt` and mark PRD stale; regenerate PRD from locked features/pitch/audience/monetization (call `generateDocForIdea(ideaId,"PRD")` inside a short budget; on AI failure keep template + leave PRD flagged stale so Finish pack regenerates it first).
3. PRD prompt (`constants.ts`): mandatory sections — "Feature Requirements" listing every locked feature verbatim as `FR-n`, "Screens" matching Design screens, monetization section matching Refine, and "Non-goals must never contradict locked features or monetization".
4. Finish pack order: regenerate PRD first if `REFINED_BRIEF.updatedAt > PRD.updatedAt`; Docs index badges use that comparison.
5. One-off regeneration for the 4 test projects (zero, Chama, Duka, Dardo) after deploy: run via a small admin-gated script or the Docs Regenerate button; verify each feature verbatim + no Import/Ledger template + no monetization contradiction.
Tests: extend `test:detector`/new `scripts/prd-brief-test.mjs` (domain scoping, non-goal rule, PRD prompt contains mandatory sections).
Acceptance: 4 projects regenerated; every locked feature present; no template leakage; no contradiction.

### T3 — Platform + locked decisions stick (commit 3)
Root cause: §1 T3. Files: `src/lib/platforms.ts`, `src/lib/decisions.ts`, `src/lib/scout/project.ts`,
`src/app/api/engine/items/[id]/to-refine/route.ts`, `src/app/api/refine/save-brief/route.ts`,
`src/app/api/stitch-prompt/route.ts`, `src/app/api/projects/[id]/route.ts`, `src/lib/docgen.ts`, `src/app/docs/[ideaId]/page.tsx`.
Steps:
1. Write-time platform: `createPrdProject` accepts/sets `platform` (from arg, engine hint, or `inferAppPlatform`); `to-refine` falls back to `inferAppPlatform(title+pitch+summary)` instead of `null`; `stitch-prompt` save and Design switch write `Project.platform` when it is null (prompt platform → project); `save-brief` derives platform from brief text if still null.
2. Auto-lock on brief save: `techDecisions = mergeDecisions(existing, deriveDecisions(platform, brief))` (database, frontend, backend, auth, speech, sync, hosting as applicable); `stackLock` set from `deriveStackLock(platform)` only when empty. Docs shows them locked (existing DecisionsPanel/StackLockPanel).
3. `docgen.ts` platformLine: correct wording for mobile (no "Play Store scan" assumption), web, and explicit "both"; guaranteed non-empty (fallback from locked stack). Verify `techDecisionsBlock` + `stackLockBlock` reach every AI kind (PRD/BRD/MASTER_PROMPT included) — add a message-builder test.
4. Docs header `targetLabel` reads `Project.platform` first (already does; now populated at write time).
Tests: new `scripts/platform-decisions-test.mjs` (infer, derive, merge-never-overwrites, stack lock); `npx tsc --noEmit`.
Acceptance: fresh Android project pack says Android everywhere; one database named across all docs; consistency audit 0 stack contradictions.


### T4 — Crawler intake must not ship junk features (commit 4)
Root cause: §1 T4. Files: `src/lib/scout/review-brief.ts`, `src/lib/refine-draft.ts` (new, extracted from `api/refine/draft`),
`src/app/api/refine/draft/route.ts`, `src/app/api/engine/items/[id]/to-refine/route.ts`, `src/lib/scout/project.ts`,
`src/lib/scout/prd.ts`, `src/app/refine/[projectId]/[ideaId]/page.tsx` (Draft button visibility).
Steps:
1. Sanitizer: normalize tags (strip spaces/punct, lowercase) before matching; add every engine source key/label (`hackernews`, `hacker news`, `show hn`, `producthunt`, `product hunt`, `github trending`, `indiehackers`, `techcrunch`, `theverge`, `wired`, `angellist`, `appstore`, `googleplay`, `news`, `reddit`), plus reject generic template phrases ("generic template text") and single-word non-action labels. Export `isSourceLabel`. New `scripts/feature-sanitize-test.mjs` (must reject "hackernews", accept "Offline expense logging with local SQLite").
2. `lib/refine-draft.ts`: shared `draftIdeaFromSource({ title, summary, context, sourceKey, platform })` → `{ features[6-10], pitch, targetAudience, monetization }` using the same system prompt quality as the Play Store draft; hardened JSON parse; returns null on failure (never throws into creation). Update `/api/refine/draft` to use it (keep response shape + preservation rule).
3. `to-refine` (and `createPrdProject` when features are missing/junk): call the shared draft with item content (analysis + review brief) when `cleanFeatureList` yields <4 features; store drafted features/audience/monetization. On draft failure store `features: []` (never junk) and set preferences so Refine shows the Draft button.
4. Refine Draft button: visible when `features.length === 0` **or** `< 4` after sanitize (stop the "already has features" dead end for junk lists); route may run when features are junk (<4).
5. Pitch never cut mid-sentence: `pitchOf`, `firstSentences`, `to-refine` pitch slice use `sentenceSafeCut` (no mid-word/mid-sentence cut, no dangling ellipsis without a full sentence).
Tests: `feature-sanitize-test.mjs` (above) + case in `test:engine` for HN/GitHub to-refine-style feature source.
Acceptance: fresh HN + GitHub items land in Refine with 6–10 concrete features, derived audience/monetization, full-sentence pitch, no source-label feature; draft failure shows Draft button.

### T5 — Stitch waiting state (commit 5)
Root cause: §1 T5. Files: `src/app/api/stitch/sync/route.ts`, `src/app/api/stitch/generate/route.ts`,
`src/app/api/stitch/progress/route.ts` (new), `src/app/stitch/[projectId]/[ideaId]/page.tsx`, `prisma/schema.prisma` (`expectedScreens`, `keySource`).
Steps:
1. Progress endpoint: `{ linked, expected (screens JSON length / expectedScreens), imported (uploads in generated batch / current project), generating (generatingAt fresh or job status generating), lastBatchAt }`.
2. Sync route: when upstream says "has no screens yet" and a generation is in flight (prompt.generatingAt within window or job generating) return `{ ok: true, developing: true, imported, expected }` — never `noScreens`. Keep `noScreens` only for linked projects with no in-flight generation.
3. Page watcher: start automatically after **every** send (not just 409/network drop); poll progress/sync every 30 s for up to 10 min; keep importing until `imported >= expected` or Stitch reports done; only then toast success. Show persistent state "Stitch is developing screens… X of Y imported" (same styling language, no redesign); manual Send/Sync/Unlink cancels the watcher.
4. Toast wording: when linked + developing, say still developing — never "No screens listed in Stitch yet".
5. Fix sends (lint/coverage): disable while `generating || imported < expected`, with visible reason; server edit path that sees `listed=0` while a generation is in flight returns 409 `{ developing: true }` with "Stitch is still developing screens…" and the page resumes the watcher (no dead-end message).
Tests: extend `test:stitch` / new pure test for expected-vs-imported progress parsing and sync response classification (mock upstream error).
Acceptance: fresh send reaches full screens with no manual Sync click and no misleading toast; fix buttons explain why they are paused.


### T6 — Coverage matcher + lint leftovers (commit 6)
Root cause: §1 T6. Files: `src/lib/coverage-match.ts` (new), `src/app/api/design/analyze-coverage/route.ts`,
`src/lib/design-lint.ts`, `src/app/stitch/[projectId]/[ideaId]/page.tsx` (lint fix prompt + re-lint loop).
Steps:
1. Screen evidence index: per screen — filename, `<title>`, `h1–h6` headings, `aria-label`/`alt`/`placeholder`/`title` attributes, and full visible text (cap per screen ~12000 chars instead of 4000; drop the 20-upload truncation for the current batch). Feed the index to the matcher.
2. Deterministic synonym matcher (`coverage-match.ts`) before/instead of pure AI: normalize + stem, synonym groups (expiry/perishable/expires/best-before; local speech/on-device/offline/Whisper/dictation/voice recognition; offline/local DB/SQLite/IndexedDB/local-first; multi-currency/exchange rate/FX/currency switcher; PIN/biometric/fingerprint/Face ID). Hit → covered with evidence `{file, matched term}`. Miss → ask AI with the full index and require the reason to cite searched terms; every miss reports evidence ("searched: expiry, perishable, best before — not found in <files>").
3. Lint button-without-name: `design-lint.ts` adds nearest-heading context + short button snippet to the finding; `buildLintFixPrompt` emits one line per affected screen listing each exact button (snippet + context) and **requires** `aria-label="<action>"` (or visible text) on each — no "or title" loophole.
4. Verify loop: after a lint fix import lands, re-run `/api/design/lint` automatically; if the same rule still fires, retry once with only the remaining buttons; if still present, show the residual findings (never claim fixed).
Tests: new `scripts/coverage-match-test.mjs` (expiry, on-device speech, offline/local DB, multi-currency, PIN/biometric synonyms; miss evidence); extend `test:design` for lint context + prompt requirement.
Acceptance: Duka coverage 8/8, Dardo 8/8, zero improves or every miss carries evidence; Dardo lint >0 after one fix round; zero unnamed-button findings cleared.

### T7 — Audit + Export honesty (commit 7)
Root cause: §1 T7. Files: `src/lib/constants.ts` (`toIdeaLike`), `src/lib/consistency.ts`, `src/app/api/docs/consistency/route.ts`,
`src/app/api/export/preview/route.ts`, `src/lib/export-pack.ts`, `src/app/docs/[ideaId]/page.tsx`, `src/app/export/[ideaId]/page.tsx`.
Steps:
1. One counting rule: `applicableKinds(toIdeaLike(idea, project))` is the denominator everywhere — Docs header counter, Finish-pack button, index groups (non-applicable rows shown as "Not required for this project", excluded from counts), audit `missingKinds`, export preview, export README, zip. Remove the `X / DOC_KINDS.length` label.
2. Audit freshness: re-run `loadConsistency()` automatically at the end of Finish pack, after every single/regenerate/retry, and on Docs load after doc timestamps change (deterministic + cheap, so always recompute; also compare max(doc.updatedAt) vs `idea.updatedAt` to label "current"). Keep Re-check.
3. Export honesty: export preview returns `{ missing[], contradictions[], stale[], counts }`; export page copy lists exact missing docs and contradictions, never claims "0 contradictions" when issues exist, never calls gaps "informational" while blocking nothing (download still allowed). `README.txt` lists exact missing applicable docs + every contradiction; `STALE_WARNING.txt` already lists stale docs.
Tests: extend `test:detector`/new `scripts/audit-count-test.mjs` (same denominator on all surfaces; missing list in README; no "0 contradictions" string when issues exist).
Acceptance: audit current without manual click; counts match on Docs header, button, audit, export.

### T8 — Minor list (commit 8, one commit, report each line)
1. **Platform selector sync** — Design selector seeds from `prompt.platform` when `project.platform` is null, and T3 writes it at source; selector never says "No platform set yet" while prompt/badge says mobile/web.
2. **Canonical feature list** — coverage/docs/PRD/export read via `getLockedIdea()` (approved idea first); Refine chat feature edits snapshot `IdeaVersion` and re-mark PRD stale; no surface reads a different idea row.
3. **Synthesis score persistence** — persist `{review, alignmentScore, gateScore, versionKey, at}` on `Project.designReviewAi`; reload shows last score/last-run instead of empty; gate score and review score labelled distinctly.
4. **Stale scan hint / truncation / labels** — hide "press Scan Play Store"/dev hints once a scan finished for that keyword (and rewrite `SourcesPanel` copy to user-facing); card why-text keeps full sentence (tooltip/full text, no mid-word cut); label opportunity score vs wedge score explicitly (`Opportunity 70/100`, `Wedge 55/100`).
5. **Source quality** — in `research-agents.ts` / `websearch.ts`: facet-aware filter for competitor research (drop encyclopedia/shopping/marketplace domains: wikipedia/britannica, kilimall/jumia/amazon/ebay/alibaba, "economy of …" stat pages), require token overlap with the idea topic, rank by relevance; Wikipedia kept only for background facet; add `scripts/source-filter-test.mjs`.
6. **Refine link IDs** — strip/replace any model-written `/refine/...` URL with the real `meta.refineUrl` (built from actual projectId/ideaId) before rendering chat messages; test in `scripts/engine-test.mjs` or new tiny test.
7. **Home dev text** — `src/app/page.tsx:237` → user-facing digest state (e.g. "Today's digest isn't ready yet — run a crawl to see fresh ideas."); no shell commands anywhere in UI copy.
8. **Chama Stitch 404** — investigate in prod: which `resolveStitchKey` source created Chama's `stitchProjectId` (user key vs `STITCH_API_KEY` app setting) by checking the new `StitchPrompt.keySource` backfill/logs; root cause report in `REPORTS.md`; fix key selection so signed-in users generate only with their own Stitch key (or surface "created with workspace key — relink with your key") and record `keySource` on every generation.


---

## 4. Test matrix (run before every push)

| Check | Command | Covers |
|---|---|---|
| Typecheck | `npx tsc --noEmit` | all |
| Doc recovery / stubs | `node scripts/docgen-recovery-test.mjs` (new, T1) | T1 |
| PRD rules | `node scripts/prd-brief-test.mjs` (new, T2) | T2 |
| Platform + decisions | `node scripts/platform-decisions-test.mjs` (new, T3) | T3, T8.1 |
| Feature sanitizer | `node scripts/feature-sanitize-test.mjs` (new, T4) | T4 |
| Stitch progress + link | `npm run test:stitch`, `npm run test:stitch-merge` (+ new progress case, T5) | T5, T8.8 |
| Coverage matcher | `node scripts/coverage-match-test.mjs` (new, T6) | T6 |
| Design lint | `npm run test:design` | T6, T8.3 |
| Decisions / consistency | `npm run test:detector`, `node scripts/audit-count-test.mjs` (new, T7) | T3, T7 |
| Engine + sources | `npm run test:engine`, `node scripts/source-filter-test.mjs` (new, T8.5) | T4, T8.5 |
| Existing suites | `test:security`, `test:password`, `test:sitemap`, `test:seo`, `test:worker`, `test:demand`, `test:color` | regressions |
| Build | `npm run build` (runs `prisma generate && prisma migrate deploy && next build`) | deploy safety |

DB: add migration(s) under `prisma/migrations/` and run `npx prisma migrate deploy` locally before build.

## 5. Risks / things to confirm while implementing

- **Reasoning model API shape**: `reasoning_content` is provider-specific (DeepSeek/MegahAI gateway). Read it defensively and log only its length; if the gateway never returns it, the ladder (max_tokens bump + compact/split + fallback model) still carries T1.
- **Vercel function limits**: `/api/docs/pack` and `/api/stitch/sync` must finish under `maxDuration`; the pack runner's time budget is the guard. Confirm `maxDuration = 300` allowed on the current Vercel plan for these routes.
- **Chama 404 (T8.8)**: cannot be proven locally without prod data — record which key source created the project (add `keySource` logging/backfill), state the root cause in `REPORTS.md`, fix key selection only if code-caused; if it is an account-ownership fact (project lives in the workspace Stitch account), surface it plainly rather than "fixing" it away.
- **Test projects regeneration (T2/T3)**: after deploy, regenerate PRD (+ docs) on zero `cmy14i86b0001wha5ryfvxg9a`, Chama `cmy16b6kr0002set1k15r9ubz`, Duka `cmy185vbd0009yhfpubgzeqd2`, Dardo `cmy197kks0001qrgn7jkkn6i1` and record the result.
- **No UI redesign**: all page changes stay inside existing components/classes; only state, copy accuracy and disabled reasons change.

## 6. Progress log (fill per commit; mirror into `REPORTS.md`)

| Task | Commit | Tests run | Deploy | Status |
|---|---|---|---|---|
| T1 Docs pack 18/18 | — | — | — | planned |
| T2 PRD matches brief | — | — | — | planned |
| T3 Platform + decisions | — | — | — | planned |
| T4 Crawler intake features | — | — | — | planned |
| T5 Stitch waiting state | — | — | — | planned |
| T6 Coverage + lint | — | — | — | planned |
| T7 Audit + export honesty | — | — | — | planned |
| T8 Minor list | — | — | — | planned |

## 7. Final acceptance (Ziggy live-tests, Megah's Chrome)

1. Fresh Play Store project + fresh crawler project, full pipeline each.
2. Stitch full screens auto-import with "Stitch is developing screens… X of Y imported", no manual Sync; lint/coverage fix loop works and re-verifies.
3. Docs 18/18 (or 17/17) in one Finish-pack click; PRD matches locked features; platform correct on Docs header and every doc; audit current without Re-check; export lists exact gaps and contradictions.
4. Write final summary in `REPORTS.md` with commits + deploy status, then stop and report to Megah. Do not start bridge/other tools.


