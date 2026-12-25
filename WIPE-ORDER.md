# WIPE ORDER FROM MEGAH (2026-12-25) — via Ziggy

Megah confirmed twice: wipe ALL user accounts + their projects, fresh start, database too.

1. Delete all user accounts and all project data in production DB. Keep app settings/secrets (GitHub OAuth keys etc.) so nothing must be re-entered.
2. Add email signup/login option alongside GitHub: user signs up with email + password of their choice. First account created after wipe becomes admin automatically.
3. Remove ALL hardcoded personal emails / GitHub noreply identities from code. Admin identity from DB isAdmin flag + ADMIN_EMAIL env only. Grep code: zero personal emails.
4. Push, confirm Vercel deploy READY, prove: DB user count 0 before signup, login page shows GitHub + email signup, no personal emails in repo code.
5. Update REPORTS.md, report commit + deploy state.
