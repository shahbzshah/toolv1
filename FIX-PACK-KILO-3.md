# FIX PACK 3 FOR KILO — last doc + audit noise (2026-12-24)

Round 2 live-verified in Megah's Chrome: Duka Docs 15/18 → 17/18 in one Finish-pack click (API_SPEC + TASKS recovered), platform Mobile/Android+iOS, decisions 6/7 locked, coverage 8/8 auto-refresh, lint 100/100. Do not regress.

## TASK 1 — SYNC_SPEC still dies finish_reason=length
Evidence: second click, SYNC_SPEC "no usable text after 4 attempts (finish_reason=length)". It is the only missing doc on Duka (idea cmy185vbd000ayhfp059wgb7e).
Fix: SYNC_SPEC prompt is too long/reasoning-heavy for the model. Shorten its prompt drastically (context summary, not full pack), cap requested sections, split into 2 halves by default for this kind, lower temperature. Log finish_reason/usage/reasoning length per attempt in REPORTS evidence. Acceptance: one click on Duka → 18/18.

## TASK 2 — Speech decision must lock as N/A for non-voice apps
Evidence: 6/7 locked, speech unlocked showing Cloud STT/TTS (Google Cloud) on Duka, a stock app with no voice feature.
Fix: deriveDecisions locks speech = "None — no voice feature" when brief/features have no voice/speech; only voice apps get cloud/on-device choice. Acceptance: Duka 7/7 locked, no Google Cloud speech anywhere.

## TASK 3 — Audit detector false positives (15 issues)
Evidence: audit flags Node.js+Express / Flutter / MongoDB mentions in PRD/ARCHITECTURE/DATABASE/API_SPEC/TASKS vs locked Supabase/React Native/Postgres. Check actual sentences first: if docs name them as rejected alternatives/comparisons, detector must excuse (same pattern as earlier detector fixes); if docs genuinely propose them as stack, docgen prompt must forbid naming non-locked stack except in a "Rejected alternatives" section, and regenerate affected docs on Fix.
Also: API_SPEC auth/RLS issue — docgen API prompt must require auth header + RLS section when backend is Supabase.
Acceptance: Duka audit issues = 0 (or only real, named contradictions), export contradiction count matches audit.

One commit per task, push, REPORTS.md, typecheck+tests. No UI redesign, no new features. Stop and report; Ziggy retests one click.
