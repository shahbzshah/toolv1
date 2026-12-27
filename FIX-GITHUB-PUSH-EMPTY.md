# FIX: Export creates repo but does not push files (Megah 2026-12-26)

Repo https://github.com/shahbzshah/habit-tracking-apps-for-busy-parents created 09:42 UTC, size 0, empty (contents 404). Project export: https://thetool.megahent.cv/export/cmy3kf16e0002je0c2m8s6tqb

Debug Git Data API push in src/lib/github.ts after repo creation: likely empty-repo edge (no initial commit -> tree/commit/ref creation fails or is skipped silently), or error swallowed and UI reports success. Check Vercel logs for push error.

Fix:
1. Empty repo: create initial commit properly (auto_init or blobs->tree->commit->create ref heads/main), handle 409/422 empty-repo responses.
2. Never report success unless files verified in repo (list contents / get ref after push); surface exact GitHub error in UI.
3. Re-export same project updates same repo (no duplicate), files land: START_HERE.md, REPORTS.md, docs/, TASKS.
4. Acceptance live: re-export habit-tracking project -> repo non-empty, clone works, Build Progress card shows.
5. One commit, REPORTS.md, push, Vercel READY, live proof with repo file count.
