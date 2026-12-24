# FIX PACK 6 FOR KILO — BUILD_GUIDE truncation (2026-12-24)

Round 5 live: audit 7 → 4 before click, Fix regenerated FOLDER_STRUCTURE + ARCHITECTURE clean, no new errors, docs 18/18. Remaining: 1 error BUILD_GUIDE SQLite vs PostgreSQL + 1 grouped info. BUILD_GUIDE failed: "truncated document (6940 words) [attempts: #1 stub finish=length usage=6167/16384 content=46052 reasoning=16119; #2 stub finish=length content=43633 reasoning=19181]".

## TASK 1 — BUILD_GUIDE is a long kind: split + word cap
Add BUILD_GUIDE (and audit other kinds by observed length) to long-kind split plan in repair. Repair prompt caps target length (e.g. 2,500–3,500 words, complete sections over exhaustive detail). Model writes 7k words and truncates — stop asking for that much.
Acceptance: BUILD_GUIDE regenerates complete, audit 0 errors + 1 info, 18/18.

## TASK 2 — Stub guard must not reject huge near-complete docs blindly
A 6,940-word doc is not a stub. If finish=length but content is large and sections complete except tail, either accept with truncation note trimmed to last complete section, or trigger split continuation — never discard and fail after 2 identical attempts. Second attempt must change strategy (split/shorter), not repeat same plan.
Acceptance: telemetry shows strategy change between attempts; no identical repeat failures.

One commit per task, push, REPORTS.md, tests. Stop/report; Ziggy retests Fix now once.
