# FIX PACK 4 FOR KILO — audit Fix path (2026-12-24)

Live: Duka Docs 18/18, 7/7 locked. Audit 12 issues. Ziggy clicked Fix now once: it regenerated 9 docs, died "no usable text after 4 attempts (finish_reason=length)" at DATABASE_SCHEMA, audit unchanged 12. Docs stayed 18/18.

## TASK 1 — Audit Fix must use the same recovery ladder as Finish pack
Fix path evidently bypasses split/compact ladder that fixed SYNC_SPEC. Route every audit regeneration through doc-health ladder (compact early, split long kinds, larger ceiling). Regenerate only docs named in error issues, never 9 docs for 5 errors. Info issues never trigger regeneration. One doc failing must not abort the rest; report per-doc result, re-run audit at end.
Acceptance: Fix now on Duka completes, audit errors cleared or per-doc failure named with reason, docs stay 18/18.

## TASK 2 — Detector: offline SQLite + speech-None mentions
Check actual sentences first.
- PostgreSQL (Supabase) + SQLite local cache is a legit offline-first combo, not a contradiction, when SQLite is named as on-device/local store. Detector must excuse that; only flag SQLite as primary/cloud database.
- Speech locked None: flag only docs proposing STT/TTS as a feature/stack choice. Excuse "no speech/voice feature", rejected, or N/A mentions. Stale docs genuinely proposing on-device STT must regenerate via Task 1 path with lock applied.
Acceptance: Duka audit errors 0 after Fix now.

## TASK 3 — Master Prompt endpoint info issues (7)
API_SPEC endpoints /auth /rest /functions /shops /products /stock_movements /sync not in MASTER_PROMPT. Either Master Prompt generation must include endpoint summary from API_SPEC, or downgrade these to one grouped info note. They must not block/confuse Fix.
Acceptance: audit shows at most 1 grouped info, export matches.

One commit per task, push, REPORTS.md, tests. No UI redesign. Stop/report; Ziggy retests Fix now once.
