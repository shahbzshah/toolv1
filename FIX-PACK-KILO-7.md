# FIX PACK 7 FOR KILO — NEW project full pipeline FAIL (2026-12-25)

Fresh Play Store project LinguaTeach (project cmy20cda20001qm9h47jn1yzh, idea cmy20cda20002qm9hnkvxmtar), live in Megah's Chrome. Duka old project is 18/18; NEW project pipeline is broken. Fix root causes, do not regress Duka.

Evidence:
1. Refine landed 0 features ("No features yet"), generic audience. Save brief allowed with 0 features → coverage "No features to check", PRD canonical features "n/a — gap G-1".
2. Stitch: developing state wording correct, auto-import 1/7 (sign-in only), counter stuck 0/7, no progress 10+ min, manual Sync x2, final toast "Stitch has no screens listed yet and no generation is running". Lint 82 touch-target, lint fix send did not change.
3. Docs denominator 17 not 18. Locked 7/7 but keys wrong set (frontend/backend/auth/database/payments/email/hosting — no speech/sync). Stack disagreements Flutter/React Native/Next.js, JWT/Clerk, AWS/EAS.
4. Finish pack one click ended 7/17, banner only "2 docs failed" (API_SPEC + DESIGN_SYSTEM model timeout) while 10 docs missing — pack aborted early / stopped counting. Audit 10 missing. Export honest (7/17, 10 missing).

## TASK 1 — Refine must auto-draft features; save brief blocked at 0
Play Store Make PRD must land with drafted MVP features like crawler now does (shared refine-draft). If draft fails, Draft button prominent and Save brief blocked/warned until >=4 features. Audience derived, not "People searching for X".
Acceptance: fresh Play Store item → Refine with 6-10 features, coverage denominator = feature count.

## TASK 2 — Stitch generation must finish or fail honestly
Investigate LinguaTeach Stitch project: why only sign-in generated, generation stopped, counter 0/7 vs 1 file. Fix counter sync, detect dead generation, auto-retry/resume remaining screens once, honest error with reason. Lint fix on single screen must apply or report why.
Acceptance: fresh send imports all prompted screens auto, counter matches files, no manual Sync.

## TASK 3 — Docs denominator + decision keys canonical
One applicable-kinds set everywhere (17 vs 18 explained/fixed). Locked decision keys same set every project (database/frontend/backend/auth/speech/sync/hosting); payments/email extra only if applicable, never replacing speech/sync.
Acceptance: new Android project Docs x/18, 7/7 canonical keys.

## TASK 4 — Finish pack must not abort early
One click must attempt every missing doc; per-doc timeout uses ladder/split, failure of 2 must not stop remaining 8. Banner counts must match missing count. Resume state persisted.
Acceptance: fresh project one Finish click → 18/18 or every missing doc named with exact failure, banner == audit missing.

One commit per task, push, REPORTS.md with root causes, tests. Stop/report; Ziggy retests NEW project.

## TASK 5 — Duplicate collapse failed on LinguaTeach (Megah spotted)
Stitch canvas https://stitch.google.com/projects/10098253900633362637 : 8 screen cards + 1 design system, 7 unique names. "Subscription Paywall" twice: original + updated ($6.99/mo Monthly plan added by lint-fix edit). Edit minted revision, original retained — collapse/retarget did not remove original in Stitch or import. Also all 7 screens exist in Stitch while The Tool imported only 1 — import/sync missed finished screens.
Fix: import must fetch all canvas screens; duplicate collapse must keep newest revision per screen name in The Tool AND report duplicate in Stitch canvas; lint-fix edit must retarget same screen id, verify no new card minted, if minted then collapse on next sync.
Acceptance: LinguaTeach Design shows 7 screens, 1 Paywall (updated), counter 7/7.

## TASK 6 — START_HERE.md + REPORTS.md — DONE BY ZIGGY 1065ee8, deploy READY. Kilo: skip, do not redo.
Export currently: AGENTS.md (master prompt+rules, some tools), README.txt contents list, docs/. No file tells the coder agent to read everything.
Add to EVERY export pack (all tools, zip + GitHub push):
1. START_HERE.md at root: "You are the builder agent. Before writing code, read every file in docs/ in this order" + index table (file, purpose, when to consult) covering all applicable docs + design uploads + skills. Then loop: build ONE phase from TASKS.md at a time → verify with evidence (tests/screenshots/logs) → append report to REPORTS.md → next phase. Locked decisions are law; features list is canonical, never drop/invent. If interrupted, resume from last REPORTS.md entry, never restart. Report blockers/skipped honestly, never claim done without evidence.
2. REPORTS.md template: append-only, entry format per phase (status, built, files changed, evidence, skipped, blockers, next phase).
3. AGENTS.md / tool rule files must point to START_HERE.md first line. README.txt HOW TO USE: tell user "tell your agent: read START_HERE.md and follow it".
Acceptance: export Duka pack, unzip list shows START_HERE.md + REPORTS.md at root, AGENTS.md references it, index matches actual files in zip (no phantom/missing entries).
