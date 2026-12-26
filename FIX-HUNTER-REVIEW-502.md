# FIX: Hunter review 502 loop (Megah console 2026-12-26)

POST /api/hunter/opportunities/[id]/review returns 502 repeatedly (AI provider error path route.ts:224). Client retries/fires multiple times, user sees only console errors, no clear UI state. Also settings password fields not in form (DOM warning).

Fix:
1. Review route: retry AI once with fallback model/provider (auto routing), cache partial/cached review return instead of hard 502 when possible. Error response includes human reason + retryable flag.
2. Client: single-flight (no duplicate POSTs), stop auto-retry loop, show inline error card with reason + manual Retry button, keep cached review visible.
3. Settings: wrap password inputs in form (autocomplete correct) to kill DOM warning.
4. Test live on opportunity cmy3vzwgp00ii1219gdhh1ysv review: succeeds or one clean error card, no 502 spam in console.
5. One commit, REPORTS.md, push, Vercel READY, live proof.
