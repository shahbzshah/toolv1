# FIX PACK 2 FOR KILO — live retest leftovers (2026-12-24)

Round 1 (a1f12d8) live-verified in Megah's Chrome. PASSED: crawler intake (fresh HN item → 10 real features, audience, monetization, no source-label feature), PRD regeneration (Duka 3,735 words, all 8 locked features, template gone), audit auto-update (5→4→3), export honesty (15/18, missing named, full zip disabled), Dardo lint fix 0→100/100 no duplicates, coverage 8/8 Dardo + Duka after Analyze with AI. Do not regress these.

Fix only the 3 leftovers below. One commit per task, push each, REPORTS.md entry each, typecheck + tests. No UI redesign, no new features, no secrets.

## TASK 1 — Docs still not 18/18: finish_reason=length
Evidence Duka (idea cmy185vbd000ayhfp059wgb7e): Finish pack click 1 → 14/18, DATABASE_SCHEMA + API_SPEC failed "no usable text after 3 attempts (finish_reason=length)". Click 2 → 15/18, Database recovered, API_SPEC failed after 4 attempts (finish_reason=length), FOLDER_STRUCTURE timeout on a doc that already existed. Still missing: API_SPEC, TASKS, SYNC_SPEC.

Fix:
1. finish_reason=length means budget eaten (reasoning). Ladder must escalate harder for long kinds (API_SPEC/TASKS/SYNC_SPEC/DATABASE_SCHEMA): much larger max_tokens ceiling, compact prompt earlier (attempt 2, not last), split generation into sections and stitch markdown if still length-capped.
2. If reasoning_content contains a usable document, accept it (already claimed — prove with API_SPEC case, log why rejected).
3. Never regenerate/timeout a doc that is already ready and not stale (FOLDER_STRUCTURE case) during Finish pack.
4. One Finish pack click must end 18/18 on Duka. Acceptance: Ziggy clicks once on Duka Docs, final 18/18, audit current.

## TASK 2 — Platform + locked decisions on EXISTING projects
Evidence: Duka Design page shows Android/mobile, Docs header still "Web application", locked decisions 0/7 after two Finish pack runs. Round 1 fixed write-time for new projects only.

Fix:
1. Backfill/repair on Docs load (or Finish pack start): derive platform from design prompt/project/brief when Docs platform is web/null but brief/design says mobile/Android/Mac; persist it.
2. Auto-lock decisions for existing projects with 0/7 locked, derived from platform+brief, same deriveDecisions path as brief save. Never overwrite user-locked values.
3. Acceptance: Duka Docs header Android/mobile, decisions locked >0, generated docs name one database/stack consistently. Same check zero/Chama (Android) and Dardo (Mac).

## TASK 3 — Coverage must auto-refresh, not wait for Analyze click
Evidence: Duka + Dardo coverage sat at stale 7/8 until Ziggy clicked Analyze with AI, then 8/8. Matcher works; freshness does not.

Fix: auto re-analyze coverage when screens import/sync or lint fixes apply, and on Design page load if screens changed since last analysis. Acceptance: open Duka/Dardo Design, coverage shows 8/8 with no click.

Final: REPORTS.md summary + commits. Stop, report to Megah. Ziggy live-retests Duka Docs one click.
