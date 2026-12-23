# UI fix phases (uifixdoc)

- `docs/uifixdoc.md` is the UI/UX fix plan: U1â€“U20, P0/P1/P2. P0 (U1â€“U6) and
  P1 (U7â€“U12) are implemented and live-verified; P2 (U13â€“U20) not started.
- P1 added: skip link + single layout `<main id="main">` (pages flattened
  from nested `<main>` to `<div>`), `role="status"` loaders + home skeletons,
  refine chat `role="log"`, safe `error.tsx` + new `global-error.tsx`
  (digest only, never `error.message`), ConfirmDialog for version-restore
  and Stitch upload delete, bookmark Undo toast, `usePageTitle` hook for
  per-route titles, Share `generateMetadata`.
- Gotchas: never run `next build` while `next dev` runs (shared `.next`
  corruption). If build fails on Newsreader font, delete `.next/cache` and
  retry. Toast viewport must stay mounted when empty so screen readers
  announce the first toast.
- Working tree is uncommitted (all phases mixed). Do not commit/push
  The-Tool without explicit owner authorization in-session.

## Smoke & Volt redesign (2026-12-11)

- Owner's Stitch sample kept in `design-ref/` (design-system.md +
  hunter-sample.html). Applied tokens/fonts globally + left sidebar;
  charts row not yet built.
- Tokens live in `src/app/globals.css` (`:root` light / `.dark`); fonts
  in `src/app/layout.tsx` (Red Hat Text / Instrument Sans / Spline Sans
  Mono under `--font-serif/--font-sans/--font-mono`). Dark score-medium
  is `#ff9e66`, not DS `#ff671a` (contrast on tints). Line colors are
  NEUTRAL greys by owner request (no green-tinted lines): dark border
  `#33343c`, input `#8a8b93`, muted-fg `#aaaab5`; light border
  `#e3e1ec`, input `#75777f`, muted-fg `#43444c`.
- Final layout (owner-settled after sidebar/dock detours): navigation
  top-left in the header; the five pipeline STEPs live in a floating
  bottom dock on desktop with edge-hover reveal, 2.5s idle auto-hide,
  pin persistence (`ideas-steps-dock-pinned`), inert-while-hidden, and
  keyboard focus keeping it open. No dock below lg (mobile stage
  dropdown + drawer instead). Do not move whole navigation into the
  dock again â€” steps only.
- The header itself is also hideable (same pattern): scroll-down/idle
  hide, scroll-up/top-edge reveal, top handle, inert while hidden,
  persisted pin (`ideas-header-pinned`). One top-bar pin button pins
  ALL bars (left nav `ideas-nav-pinned` + header + dock). Gotcha: hiding
  shifts layout and scroll anchoring fires synthetic scroll events â€”
  the 450ms toggle guard in AppHeader stops the hide/show oscillation;
  don't remove it. Left nav was moved into a left sidebar at owner's
  explicit request (2026-12-11, after the earlier no-sidebar round) â€”
  steps stay in the bottom dock, navigation only in the sidebar.
- Quota pill (`QuotaIndicator.tsx`) is ring + compact count only â€” no
  provider name anywhere on the front end (footer chip also removed;
  Settings/API internals still name the provider keys, that's config,
  not branding).

## Per-user dashboards + BYOK + admin (2026-12-11)

- `/dashboard` (all users): own projects/ideas/scans/intake/bookmarks,
  AI usage today vs cap, recent projects/scans. API `/api/me/dashboard`.
- BYOK: `UserAiConfig` model (provider nvidia|openai, baseUrl, encrypted
  key, model) + `src/lib/user-ai.ts`; `/account` page (My AI) with
  save/remove/test-connection (GET /models probe). `resolveAi(userId)`
  in `lib/ai.ts` â€” chat/chatStream/chatJson/getModel/getVisionModel all
  take `opts.userId`, threaded through docgen, hunter analysis,
  understanding, and every route. BYOK calls are EXEMPT from the 200/day
  cap (`checkAiQuota` checks `hasBYOK` first) but still logged.
  aiErrorMessage has OpenAI-compatible branches. Keys write-only in APIs.
- `/admin` (admins only, server-enforced via `src/lib/admin-guard.ts` â€”
  route files may only export handlers, keep helpers in lib/):
  totals, users table (activity, BYOK badge), recent projects/failures;
  manage = grant/revoke admin + delete users/projects with self/owner
  guardrails (400s verified). APIs: `/api/admin/overview`,
  `/api/admin/users/[id]`, `/api/admin/projects/[id]`.
- Verified with a local mock OpenAI server: test endpoint listed models,
  hunter analyze returned provider=openai/model=mock from BYOK config.
  DB schema applied with `prisma db push` (build script does this too).
  NOTE: the browser test session user is megahent@gmail.com (not owner
  megahent8@gmail.com) â€” admin was temporarily granted in dev DB for
  testing, then revoked.
- Hunter "What the AI does not know" card now answers "â€¦and where to get
  it": each standing unknown (retention, DAU/MAU, CAC/LTV, competitor
  revenue) renders topic + explanation + source chips (own analytics
  free / RevenueCat benchmarks free / Sensor Tower+data.ai paid /
  Similarweb free tier / filings). Chips key by topic prefix in
  `opportunities/[id]/page.tsx`, so cached scorecards benefit without
  re-analysis; `STANDING_UNKNOWNS` in evidence.ts carries the longer
  source text into new packets + builder prompts.
- Refine sync (2026-12-12): chat context now includes the saved brief +
  locked stack; `buildDocMessages` includes REFINED_BRIEF as canonical
  context for every generated doc; chat POST returns brief content and
  the client updates the brief panel live (was timestamp-only); version
  restore re-fetches the brief and trims decisions to the snapshot time;
  pitch saves refresh the versions list. Verified live: "Save the
  refined brief" via chat updated the panel without reload.
- Stitch auto hand (`lib/stitch.ts`, SDK @google/stitch-sdk): per-user
  Stitch API key (`UserAiConfig.stitchKeyEnc`, encrypted) or shared
  `STITCH_API_KEY` setting; Design page "Send to Stitch (auto)" detects
  connection, connect popup (key paste + test) when missing, then
  auto-generates (deviceType from project.platform), imports screens as
  Upload rows, builder share unchanged. UPSTREAM LIMIT: Stitch MCP
  currently rejects API keys for generation ("API keys are not supported
  ... Expected OAuth2 access token") â€” verified live; route maps it to
  a clear message pointing at the manual copy+open flow, which remains
  the working path. Auth probe must use `list_projects`, NOT listTools
  (listTools answers without a valid key). Plan: C:\Users\Admin\.opencode\plan\stitch-popup-wizard.md (wizard built, then removed per owner).
- Stitch generation idempotency (2026-12-12): every prompt generation is
  keyed by `generationKey = sha256(deviceType + promptText)` stored on
  the StitchPrompt row (+ stitchProjectId, generatedBatchId, generatedAt,
  generatingAt claim with 6-min in-flight 409). Same prompt re-click â†’
  returns already-imported batch, no regeneration. Generation takes
  ~250-300s: client timeout 285s, route 300s, and on generate-timeout the
  hand recovers by listing the project's screens (Stitch finishes
  server-side). Import-by-link (`POST /api/stitch/import`): paste a
  Stitch project URL â†’ screens imported with per-filename dedupe, prompt
  row linked so later auto-generate dedupes too. gotcha: the auto-created
  project (4115â€¦) lists 0 screens via API later â€” import that one via
  its generated batch, not by link.

- Stitch import rendering (2026-12-12): SDK getHtml() returns a DOWNLOAD
  URL, not HTML - screens were stored as 144-char URLs (blank previews).
  Fixed: lib/design-worker.ts fetches it with X-Goog-Api-Key and parses
  {dataString:"<!DOCTYPE html>..."}. Also: base64 font blobs (18MB per
  screen) made storage trimming cut the <body> off; pruneOversizedDataUris
  now drops >150KB data URIs, trimHtmlForStorage cuts at a tag boundary,
  and font files stay as URLs (CSP allows gstatic). next.config.mjs CSP
  now allows cdn.tailwindcss.com + Google Fonts so exports render styled;
  inlineCss keeps absolute stylesheet links (was deleting the icon font);
  manual Sync sends force:true so worker fixes reach existing rows.
  Verified: dashboard preview renders with icons and styling.

- Stitch audit persistence (2026-12-12): coverage ticks AND AI verdicts
  reset on refresh. Two causes: GET /api/projects/[id] did not select the
  new coverageOverrides/coverageAi columns (saves worked, reads always
  null), and AI results were session-only. Added Project.coverageAi
  (JSON per versionKey), PATCH validation, save after Analyze with AI,
  and load both on mount. Verified: 10/10 Auto-matched verdicts survive
  reload. Lesson: when adding a column behind an existing API, update its
  select list too.

## App-wide layout pass (2026-12-12)

- Audit method: page-by-page at 390 / 1024 / 1440 with computed-style checks
  (innerWidth vs scrollWidth for overflow), not eyeballing only.
- **Home page is one tree now.** The desktop (hidden lg:block) and mobile
  (lg:hidden) trees had drifted: different section order, different card
  insets, and the mobile copy lacked nothing but duplicated every handler.
  Merged into ONE responsive tree (~2570 -> ~2080 lines): scan+stats share a
  row at lg, radar rail is xl: only so 1024-1279 stacks instead of crushing
  both columns (the 8/4 split at 1024 gave the stat card 141px and truncated
  every label). Ranked list renders a table at lg+ and cards below, from the
  same listOpps state. One scanRef (the old dual ref trick is gone).
- **Spacing contract**: .page-shell / .page-stack / .card-pad in
  globals.css. Card now uses .card-pad (p-4 sm:p-5) instead of p-6, so
  every card in the app shares one interior. Page shells normalised to
  px-4 md:px-6 + py-6 md:py-8 (settings/history/export/share were
  md:px-8, history was pt-10).
- **Dock clearance**: <main> in layout.tsx carries lg:pb-24 so the
  floating steps dock never covers the last row. Do NOT put this padding on
  the AppHeader content column — it lands after the footer and leaves a
  dead strip under it.
- **Theme plumbing**: color-scheme: light|dark on :root/.dark (native
  scrollbars, selects, autofill were staying light in dark mode). Radius
  token is 8px. prefers-reduced-motion block added (spinners keep a 1.2s
  rotation, ping/pulse stop).
- **Dedupe fixes**: header project strip no longer repeats the idea title
  when it equals the project name; Refine lost its duplicate "Back to
  Hunter" (the header strip owns it); Export's h1 is now a stable
  "Export build pack" instead of the docs count; history search/list were
  mx-auto max-w-4xl inside a 1200 page (misaligned) -> full width;
  account column left-aligned (was centred and indented vs every other page);
  hunter-detail sticky CTA raised to z-50 so the dock icons stop painting
  over it.
- Gates: tsc clean, test:worker ALL PASS, test:detector ALL PASS,
  production build green. Working tree still uncommitted by owner rule.

## De-AI-ification pass (2026-12-13)

20-tell audit against source; 13 were present, 7 were not (italic headline,
"quiet", hero glows, scroll-fade, dithering, Instrument Serif, made-up stats).
Owner decisions: one type family; arrows on the terminal CTA only; numbers
without decoration; cards fixed on hunter detail + export first.

- **One family.** Red Hat Text removed; --font-serif now points at
  Instrument Sans in @theme inline, so all 98 ont-serif headings render
  the UI sans with zero class churn. The var name is legacy — rename to
  --font-display in a later pass.
- **Light theme neutralised**: --background #fbf8ff -> #f7f7f8, and the
  lavender secondary/muted/accent/border tints -> neutral greys. The old
  lavender canvas read as cream against the smoke-grey palette.
- **Cards -> sections** on hunter detail: 15 card-paper p-5 blocks became
  order-t border-border pt-5 rules; the 6 AI cards and 5 criteria cards
  lost their boxes; the metric strip became a rule-bounded band. The dossier
  hero stays as the page's one card.
- **Export tool picker**: 4-up icon grid -> radio-style list (icon, name,
  tagline, check). ole=radio was dropped for ria-pressed because roving
  tabindex was not implemented — don't re-add radio roles without arrow keys.
- **Arrows**: removed from inline links (dashboard, history, "How we score",
  table Inspect, radar meta, Open conversation). Kept on back links and the
  one terminal CTA per screen.
- **Dots**: · now only in dense table/stat cells; prose/metadata rows use
  commas or spacing.
- **Sparkles** (auto_awesome/auto_fix_high) -> sync/description/check/terminal.
- **Pulsing dots** -> static, except a genuinely running scan chip.
- **Colored left borders** -> neutral hairlines.
- **Numbered labels**:  1 // Canonical Stack Lock -> Canonical stack lock;
  Stage 03 // Pipeline -> Stage 3 of 5; step labels are 1. Name.
- **Copy**: all "real"/"actually" reassurance removed.
- 18-vs-19 docs is NOT a bug: pplicableKinds() filters per idea (18 of 19
  apply here). Do not hardcode either number.
- Gates: tsc clean, worker + detector ALL PASS, production build green.

## Palette engine (2026-12-14)

Colour generator built, NOT wired into the app (no route, no UI, no Stitch
change). Lives in scripts/color/ as dependency-free ESM so it runs with

ode and no build step; port to src/lib/color/*.ts when wiring.

Files: oklch.mjs (sRGB<->OKLab<->OKLCH, gamut by chroma reduction, dE),
contrast.mjs (WCAG + ramps), tokens.mjs (16-token model + legacy adapter),
generate.mjs (seeded PRNG, hue bands, 4 harmony schemes), score.mjs (rubric),
index.mjs (candidates/shortlist), scripts/palette-lab.mjs (proof sheet),
scripts/color-test.mjs (27 tests), scripts/calibrate.mjs (features/design-md).

Why: the old 16-palette library was measured first — contrast was FINE (0/17
defects). The real defects: 13 of 17 palettes had an accent within 8° of the
primary (roles collapse into one colour), and the 6-token model has no
on-primary/muted/border, so whatever generates screens invents them badly.

Decisions: 16 tokens; math + proof sheet (no Playwright); calibrate against
the 134 DESIGN.md files; human picks the winner from 5.

Gotchas found while building:
- Gamut: reduce chroma, never clamp RGB — clamping shifts hue.
- Harmony tolerances must compare SHORTEST hue distance (0..180), not the
  signed offset: triadic +240° is 120° away, and comparing 120 against a
  225–255 window failed every correct triadic palette.
- Score checks must be bands, not pass/fail: pass/fail gave every generated
  candidate a flat 100.
- Do NOT require primary to out-saturate the ACCENT — real design systems
  routinely use a louder accent. Only secondary must sit below primary.
  (Calibration flagged this immediately.)
- Dark palettes average ~1.7 pts above light, so bestPalettes balances
  3 dark + 2 light when no mode is forced, or light never appears.
- Calibration limits: DESIGN.md role names vary (
avy, sky, chrome),
  so low scores mostly mean "parser did not find the role", not "bad
  palette". Use it as a ceiling check (top files reach 99.9), not a median.

Commands: 
pm run test:color, 
pm run palette:lab -- --seed demo,

pm run palette:calibrate. Proof sheet: palette-proof.html at project
root. It is NOT served by Next; a one-file static server on :4173 serves it
(whitelisted to that filename so .env stays unreachable).

## Palette engine v2 — built on the skills, not on taste (2026-12-14)

Researched the six skills in anti-ai-slop-design-map.md and rebuilt the engine
around their rules instead of my own.

- **Anchors, not invention.** scripts/color/corpus.mjs pulls the ui-ux-pro-max
  catalogue (194 palettes, 18 roles each) through its own CLI with --json,
  caches to scripts/color/corpus.cache.json (62 anchors after merging), and
  variantFromAnchor() derives each project's palette from the best-matching
  anchor. Two finance apps still differ; neither leaves the industry convention.
- **Rubric recalibrated against the corpus.** Two of my rules were taste, not
  rules, and the corpus falsified them:
  * "brand roles must be hue-distant" — 60 of 62 professional palettes use a
    monochromatic brand scale (#2563EB / #3B82F6). Now scored by ?E
    (distinguishable), not hue degrees.
  * "body text above 18:1 is harsh" — near-black on white is 19–21:1 and
    normal. Upper penalty removed from body and on-primary checks.
  Anchors now score min 78.7 / median 97.7 / max 100. A test asserts median
  =90 and no anchor below 70, so the rubric cannot silently drift.
- **Conformance layer** (scripts/color/conformance.mjs) transcribes the rules
  that the skills actually state, in two tiers:
  * floor (universal): accent carries colour, not cream+terracotta (the named
    Anthropic default), at most two loud roles, body text =7:1.
  * style (Hallmark house rules): paper/ink L ranges, tinted greys, no pure
    absolute surface.
  The corpus proved the tinted-grey rule is house style: 0 of 62 professional
  palettes tint every grey. Do not promote style checks to gates.
- Licence notes: unslop CC BY 4.0 (attribution required), Hallmark MIT,
  frontend-design Apache 2.0, diagram-design MIT, awesome-design-md carries the
  getdesign.md licence. We take rules, never assets or palettes as our own.
- Commands: npm run test:color (30 tests), npm run palette:lab -- --category
  finance, npm run palette:calibrate. Proof sheet served on :4173, whitelisted
  to palette-proof.html only.

## Palette engine wired into the app (2026-12-14)

- src/lib/palette-engine.ts is the only app-side entry point:
  pickPaletteEngine(input) -> { palette (6-field legacy), tokens (16),
  score, anchor, issues, fallback } and describePaletteEngine(result).
  Seed is the projectId, so a project always gets the same palette.
- Anchors ship as src/lib/color-anchors.json (62 rows, emitted by
  node scripts/color/corpus.mjs --emit src/lib/color-anchors.json). The app
  imports it statically: no Python, no fs, no scripts/ folder at runtime.
  index.mjs accepts intent.anchorRows so both the lab and the app use one path.
- stitch-prompt route (GET + POST) now uses the engine. GET also returns
  paletteAnchor / paletteScore / paletteTokens. The prompt sentence carries all
  sixteen roles, so Stitch no longer invents on-primary/muted/border.
- Fallback chain: engine -> old pickPalette -> never breaks Design.
- Two matching bugs found while wiring, both fixed in corpus.mjs:
  * "real-time budget alerts" matched Real Estate/Property because "real" was
    in the estate synonym list AND substring matching. Now: stopword list +
    whole-word regex.
  * Rationale hits outranked product type, so a palette that merely mentions
    "budget" in its notes could win. Now product type counts 3x a note hit,
    and only the top 3 anchors are considered.
- Verified end to end on project cmxkg8cj40009mgkl5yfavguk (Expense Tracker):
  anchor Personal Finance Tracker, score 99.9, 16 tokens, deterministic across
  calls; POST regenerated the prompt with the new palette and no #10B981.
- Gotcha: existing StitchPrompt rows keep the palette they were generated with.
  A project shows the new palette badge next to an old prompt until Regenerate
  is pressed. That is by design (prompt = snapshot), but it looks like a bug —
  if it needs fixing, store paletteId on StitchPrompt and compare.
- Gates: tsc clean, test:color 30/30, worker + detector ALL PASS, build green.


## Stitch fix retention + import merge (bug 40, 2026-12-23)

Report: "Check if applied" reverted Lint 46 -> 0/100 with 18 floor
image-missing-alt; fixes not retained in Stitch screens; import overwrote
improved local screens.

- **Root cause 1 - auto-import stored a 60k slice.** `POST /api/stitch/generate`
  wrote `content: s.html.slice(0, 60000)` (no marker, no closing tags). Every
  edit/fix import kept only the top of the document, so Design Lint scored the
  MISSING TAIL as "no findings" (0 -> 28 -> 46 was largely truncation, 18 -> 4
  -> 3 floor findings), the preview was cut dead, and only a force sync brought
  the full screen back. Now `trimHtmlForStorage(s.html, 2_000_000)` like
  `importScreensFromStitch`.
- **Root cause 2 - force sync overwrote blindly.** Manual Sync / "Check if
  applied" (`force: true`) treated every row as broken and replaced it with
  whatever Stitch listed - the pre-edit screens when the canvas retarget had
  not stuck. `importScreensFromStitch` now MERGES per filename via
  `decideScreenMerge` (`src/lib/stitch-merge.ts`, pure, node-tested): same
  content -> skip; incoming incomplete -> keep local full doc; complete local
  vs complete incoming -> update only when the incoming lints at least as well
  (rank: fewer floor, then fewer findings, then score); local incomplete
  (legacy 60k slice) -> compare the same-length prefix of the incoming screen
  so the missing tail does not fake a better score. Sync/import routes return
  `kept`; the Design page toast says how many improved local screens were kept.
- **Root cause 3 - canvas retention was unverified.** `retargetCanvasToRevisions`
  now uses the pure `planCanvasRetarget`: normalised screen ids (`screenRefId`
  handles `projects/<p>/screens/<id>` names), title -> label -> canvas-order
  matching, duplicate instances of the same screen retarget together and
  collapse, two DIFFERENT screens sharing a title are not merged. The PATCH is
  retried once with only known ScreenInstance fields, then the canvas is
  re-read: verified = true only when the instances now point at revisions. When
  it does not verify, `editExistingScreens` returns the revision screens
  directly (never the re-listed old ones) and the generate route answers
  `canvasRetained: false` so the page warns that Stitch still shows the old
  screens. `list_screens` results are only trusted when they actually contain
  revision ids.
- **Tests:** `npm run test:stitch-merge` (`scripts/stitch-merge-test.mjs`, 32
  pure tests) covers the keep/update/same decisions, legacy slices, incomplete
  docs and every retarget matching path. Gates: tsc 0, test:stitch-merge 32/32,
  test:stitch 32/32, test:design 26/26, next build green. NOT verified against
  live Stitch from this environment (no Stitch key here) - the canvas
  verification + `[stitch] canvas retarget ...` logs report it on the next real
  edit.


## Stitch duplicate canvas copies collapse (follow-up, 2026-12-23)

Report (project 4265719736383088805): 12 visible titled screens, 7 distinct
titles, 5 duplicates - Export & ZIP x3, Resize & Upscale x3, Batch Workspace
x2, Compare/Presets/Pro/Settings x1. `edit_screens` creates revisions, the
canvas keeps originals, retarget/collapse does not stick, duplicates pile up.

- **Why it piled up:** `editExistingScreens` selected every screen from
  list_screens, so with duplicate copies present every send re-edited all 12
  and Stitch returned 12 revisions (duplicate titles). The old planner matched
  revisions by title -> first revision per title, then guarded against reuse
  per source id (`ownerByRevision`), pushed the other copies to `unmatched`,
  and the order fallback mapped those onto the duplicate-title revisions
  again -> 12 distinct targets, nothing collapsed.
- **Fix (`src/lib/stitch-canvas.ts`, new pure module):**
  - `pickCanonicalScreenIds`: edit ONE screen per distinct title, in canvas
    order (`readCanvasInstances` via REST GET first; falls back to deduping
    the list_screens rows when the canvas can't be read). Runs `edit_screens`
    with 7 ids, not 12.
  - `planCanvasRetarget`: groups canvas instances by screen identity (title,
    else label, else id); every group touched by the edit retargets at the
    first revision matching its title, the first instance survives, every
    other copy is dropped (`collapsed`). Duplicate-title revisions collapse
    the same way (first per title wins). Order fallback now counts GROUPS,
    so leftover duplicate-title revisions can't re-expand duplicates. Groups
    not edited, and non-screen instances, stay untouched.
  - `isCanvasRetargetApplied`: verification now requires the re-read canvas
    to have EXACTLY the planned instance count (7) and exactly `retargeted`
    instances on revision screens - not just "any revision seen".
- **Caller (`src/lib/stitch.ts`):** outcome carries `retargeted`, `collapsed`,
  `canvasInstances`, `verified`; logs `[stitch] canvas retarget verified: 7
  screen(s) on revision screens, 5 duplicate instance(s) collapsed, canvas now
  7` (or a `not verified` warning with the expected counts). `list_screens` is
  only trusted after verification when it has no more rows than the collapsed
  canvas and serves revision ids; otherwise the revision handles are imported.
- **Tests:** `scripts/stitch-merge-test.mjs` now 46 pure tests (12-instance /
  7-title fixture from the report -> 7 retargeted, 5 collapsed; stale 12-screen
  selection with duplicate-title revisions; subset edit leaves other groups;
  canonical pick + both fallbacks; 3 verification cases). Gates: tsc 0,
  test:stitch-merge 46/46, test:stitch 32/32, test:design 26/26, build green.
  Still no live Stitch key here - the verify log line is the on-prod proof.
