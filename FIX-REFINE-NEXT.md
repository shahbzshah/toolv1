# FIX: No visible next step to Refine after research chat (Megah screenshot 2026-12-26)

## Problem
User chats research ("am okay with this"), AI answers with findings + "Would you like me to develop this into a concrete product concept?" — but NO button/action to go next to Refine. User stuck, does not see where to go. Bottom dock icons are unlabeled/locked-looking, no clear CTA.

## Fix required
1. After research answer / when user approves ("okay with this" intent), show clear primary CTA button under answer: "Refine this idea →" (and secondary "Keep researching").
2. CTA carries chat context (idea title, findings, MVP features) into Refine brief prefilled — user does not retype.
3. Bottom dock: label icons with tooltips/text (Ideas, Refine, Design, Docs, Export); locked steps show why + what unlocks them.
4. Also persistent next-step bar above composer when research findings exist: "Next: Refine" button.
5. Acceptance: fresh research chat -> approve -> one click lands Refine with features prefilled (6-10, audience derived), Save brief flow works. Mobile + desktop, no overflow.
6. One commit, REPORTS.md, push, Vercel READY, live proof screenshot description.
