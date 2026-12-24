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

**Commit**: (filled after commit)

**Live-test steps for Ziggy**
1. Fresh Play Store project → Finish pack once. Expect one click reaching 18/18 (or 17/17), button
   never stuck on "Generating…", no second click.
2. If a doc fails, its card shows the reason; reload the page — the failure is still listed and the
   next Finish-pack click resumes from there.
3. Server logs show one `[ai] …` line per call and `[docgen] failed kind=…` only for genuinely failed
   docs (no secrets, no prompt text).
