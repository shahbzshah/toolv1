/**
 * Settings checklist shipped in every export pack — deterministic, no AI
 * call. An app with user accounts is not finished until its settings page
 * has all 15 items below, grouped Profile / Preferences / Billing /
 * Account. Every missing item becomes a support email the owner has to
 * answer by hand. The builder must satisfy every item that applies to
 * this app and prove it in the phase report.
 */
export function buildSettingsChecklist(opts: { ideaTitle: string }): string {
  return `# SETTINGS CHECKLIST — ${opts.ideaTitle}

Your app is not finished until the settings page has these 15 things.
Group them into four sections: Profile, Preferences, Billing, Account.
Every item missing here is a support email ("How do I change my
email?", "Can you cancel my plan?", "Where are my receipts?", "Log me
out of my old phone") that somebody has to answer by hand.

Prove each item in your phase report (screenshot or test evidence).
If an item genuinely does not apply to this app (for example Billing
in a free app with no plans), mark it N/A with the reason — never
silently skip it.

## Profile — let them change it

- [ ] 1. Change name — the user can edit their display name and it
      updates everywhere it is shown.
- [ ] 2. Change email — the user can change their account email;
      ask for the current password again before accepting the change,
      and verify the new address before it becomes the login.
- [ ] 3. Change password — the user can set a new password from
      settings (current password required), without a reset email.
- [ ] 4. Profile photo — the user can upload/replace/remove a
      profile photo; a clean initial-letter avatar shows when none
      is set.

## Preferences

- [ ] 5. Notifications on/off — a working toggle for notifications
      (and per-type toggles if the app sends more than one kind);
      off means off, immediately.
- [ ] 6. Light and dark mode — both themes ship, the choice is
      saved per user, and the whole app (not just settings) follows
      it on next visit.
- [ ] 7. Time zone — the user can set their time zone and every
      date/time in the app renders in it.

## Billing — plan and receipts

- [ ] 8. Current plan — settings shows the user's plan and price
      (e.g. "Pro, $12 a month") with a Change/Upgrade action.
- [ ] 9. Receipts — past receipts/invoices are listed by month with
      amounts and a download for each.
- [ ] 10. Cancel without emailing anybody — cancelling is a button
      in settings with a clear confirmation; no "contact support to
      cancel", no dark patterns.

## Account

- [ ] 11. Download your data — the user can export their own data
      (a file they can actually open) from settings, with a clear
      "saved/done" confirmation.
- [ ] 12. Log out everywhere — settings lists signed-in devices/
      sessions and offers "Log out everywhere" that really revokes
      the other sessions.
- [ ] 13. Contact support — a support message box inside settings;
      the message reaches the owner without the user hunting for an
      email address.
- [ ] 14. Delete account — the user can delete their own account
      from settings; ask for the password again and a clear
      confirmation first, then actually delete/anonymise their data.
- [ ] 15. App version — settings shows the app version, and support
      messages are tagged with it ("Sent from version X.Y.Z") so the
      owner knows what version the user is running.

## Security rules for this page

- Re-enter-password gate: changing email (item 2) and deleting the
  account (item 14) must ask for the current password again.
- Settings only ever show and change the signed-in user's own data —
  never another user's, even by editing ids/URLs.
- Cancel and delete confirmations state exactly what happens and
  when (immediately vs end of billing period).
`;
}
