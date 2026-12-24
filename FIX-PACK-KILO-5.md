# FIX PACK 5 FOR KILO — audit Fix timeouts + lock enforcement (2026-12-24)

Round 4 live: audit 12 → 7 before click (detector + grouping work), Fix regenerated only 4 error docs, 2 succeeded (MASTER_PROMPT, FOLDER_STRUCTURE), ARCHITECTURE + BUILD_GUIDE failed "operation aborted due to timeout", docs stay 18/18, audit still 7. Worse: regenerated FOLDER_STRUCTURE introduced NEW errors (Render vs locked EAS, On-device STT vs speech None).

## TASK 1 — Repair timeout must fit the ladder
Client/server abort fires before ladder finishes. Raise per-doc repair timeout (align route + client fetch) to cover compact+split attempts, or run repair server-side as resumable job like doc-pack with status polling. No doc may die on abort while ladder still has rungs.
Acceptance: ARCHITECTURE + BUILD_GUIDE regenerate to completion on Duka Fix now.

## TASK 2 — Repair prompt must hard-enforce locked decisions
Regenerated doc must never name a non-locked stack value as the choice. Repair prompt: list locked decisions verbatim + explicit forbidden-as-choice list derived from audit issue (e.g. Render, On-device STT/TTS, SQLite-as-primary when lock differs). Before saving regenerated doc, run detector on it; if it still violates lock, retry once with violation named; never save a doc that introduces a new audit error vs before.
Acceptance: after Fix now, no new errors appear; audit errors only shrink.

## TASK 3 — Convergence
Fix now repeated must converge to 0 errors + ≤1 grouped info on Duka. If a doc fails twice across Fix runs, surface exact reason + attempt telemetry in UI/report.
Acceptance: Ziggy clicks Fix now once → audit 0 errors, 18/18.

One commit per task, push, REPORTS.md, tests. No UI redesign. Stop/report.
