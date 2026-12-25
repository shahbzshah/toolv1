# ADMIN EMAIL VERIFY ORDER FROM MEGAH (2026-12-25)

Megah signed up, is admin, email shows Unverified, no option to verify (Resend key unreadable so verification email cannot send).

1. Mark Megah's admin account emailVerifiedAt = now in prod DB (his signup email, the sole/first admin account). Do not print full email in code/reports.
2. Add permanent option: Settings Personal - if Unverified, show "Resend verification email" button; Admin users list - "Mark verified" action per user (admin only).
3. Also execute LOGIN-UI-ORDER.md in same run (login left, earth video right).
4. Push, Vercel READY, prove profile emailVerified true + login layout. REPORTS.md update.

ADDITION (Megah 2026-12-25 22:17): Admin users list also gets "Make admin" / "Remove admin" action per user (admin only, cannot demote self/last admin). Same run.
