# FIX PACK FOR KILO — The Tool source-test failures (2026-12-24)

You are fixing The Tool (toolv1, https://thetool.megahent.cv). Megah is boss. Ziggy live-tested 4 fresh projects in Megah's Chrome, one per source. Fix everything below, in order. Do not redesign UI. Do not add features. Exact scope only.

## Evidence (live, 2026-12-24)
| Project | Source | Stitch | Docs |
|---|---|---|---|
| zero: offline expense tracker | Play Store | 7 screens, lint 82/100, coverage 9/12 | 12/18, 6 failed |
| Chama Ledger | Idea from mind | 7 screens, lint 100/100, coverage 8/8 | 12/18, 6 failed |
| Duka Stock Alert | Mind + Search web | 8 screens, lint 100/100, coverage 7/8 | 14/18, 4 failed |
| Dardo | Crawler Hacker News | 7 screens, lint 0/100, coverage 7/8 | 16/18, 2 failed |

Project IDs: zero cmy14i86b0001wha5ryfvxg9a, Chama cmy16b6kr0002set1k15r9ubz, Duka cmy185vbd0009yhfpubgzeqd2, Dardo cmy197kks0001qrgn7jkkn6i1.

## Rules
- Read code before changing. Root-cause fix, not symptom patch.
- One commit per numbered task below. Push each. Vercel deploy must be READY.
- No secrets in code/commits. No UI look/palette/layout changes.
- Standalone users: every user connects own Git/key/data. No admin-held account step.
- After each task: run typecheck + relevant existing test scripts. Report in REPORTS.md (create if missing): task, root cause, files changed, commit, tests, live-test steps for Ziggy.
- If a task cannot be fixed, write why with evidence in REPORTS.md and move to next. Never stall.

---

## TASK 1 (BIG) — Docs pack must ship 18/18
Symptoms: every pack fails docs with "openai API returned an empty response". Database Schema failed 4/4 projects. Also failed across packs: API Spec, Tasks, Sync Spec, Design System, Master Prompt, Voice Spec, Architecture, User Stories (Failed to fetch). Generation 29–36 min. Duka generation died silently at 6/18, no error, needed a second Finish-pack click.

Known code: `src/lib/ai.ts` chat() retries empty content once with double max_tokens capped 8192. `src/lib/docgen.ts` calls with maxTokens 3500, temperature 0.7. Model in use was deepseek-v4.1-flash (reasoning model — hidden thinking can eat budget; also check reasoning_content / finish_reason handling).

Fix requirements:
1. Log per failed doc (server log, no secrets): doc kind, model, finish_reason, usage tokens, content length, reasoning length if present. Diagnose from logs first — do not guess.
2. Empty-content recovery ladder per doc: retry with (a) larger max_tokens, (b) shorter/split prompt for long doc kinds (Database/API/Tasks/Sync), (c) fallback model if configured. At least 3 attempts total before marking failed.
3. Accept reasoning_content only if it contains a real markdown document; never save thinking text as a doc.
4. Finish-pack loop must be resumable and never die silently: persist per-doc status, surface failure reason on the card, auto-retry failed docs once at end of pack.
5. A doc counted "ready" must be real: reject stubs under 100 words (Chama Technical Spec was 22 words, truncated mid-word, counted ready) and retry them.
6. Acceptance: fresh project Finish pack reaches 18/18 (or 17/17 applicable) in one click, no second click, no silent stop.

## TASK 2 (BIG) — PRD must match locked Refine features
Symptoms: PRD generated at intake, flagged "May be outdated", never regenerated. zero/Chama/Duka PRD body is an Import/Ledger/Reports/Settings statement-import template; locked features absent or contradicted (paid tiers excluded in non-goals while Refine monetization is paid tier). Dardo PRD missing action history, privacy center, onboarding, freemium.

Fix requirements:
1. When brief is saved in Refine, mark PRD + Refined Brief stale and regenerate PRD from locked features/pitch/audience/monetization before Docs pack generation (or as first doc in Finish pack).
2. PRD must contain an explicit feature section listing every locked feature verbatim, screens matching Design screens, monetization matching Refine. Non-goals must never contradict locked features/monetization.
3. Remove/neutralize any statement-import template content leaking into non-statement projects. Find its source in prompts/templates and scope it.
4. Acceptance: regenerate PRD on the 4 test projects; every locked feature present, no Import/Ledger template, no contradiction.

## TASK 3 (BIG) — Platform + locked decisions must stick
Symptoms: Docs header "Web application" for Android (zero/Chama/Duka) and Mac (Dardo) projects. Locked decisions 0/7. Stack contradictions inside one pack: PostgreSQL vs SQLite vs Firestore vs Supabase; Next.js vs Android vs Swift vs Flutter; cloud vs on-device speech.

Fix requirements:
1. Platform chosen/detected in Refine/Design must persist to project and drive Docs header + docgen platformLine (`src/lib/docgen.ts` already reads idea.project.platform — find why it is web/null for mind/crawler projects and fix at write time, not display time).
2. On brief save, auto-lock decisions derived from platform + brief (database, frontend, backend, auth, speech, sync, hosting) unless user already locked different values. Show them locked in Docs.
3. Docgen must inject locked decisions into every doc prompt (verify existing injection actually reaches all kinds, including PRD/BRD/Master Prompt).
4. Acceptance: Android project pack says Android everywhere, one database named across all docs, audit reports 0 stack contradictions.

## TASK 4 (BIG) — Crawler intake must not ship junk features
Symptoms: Dardo (Hacker News) Refine landed with 2 features: generic template text + literally "hackernews". Generic audience, monetization Undecided, pitch truncated mid-sentence, no Draft button. Refine chat repaired it manually.

Fix requirements:
1. Scout/crawler Make PRD (`src/app/api/scout/prd`, `src/lib/scout/*`) must draft 6–10 concrete MVP features from item content at creation, same quality as Play Store draft. Source labels (hackernews/github/news/reddit/producthunt) must never become features — add a sanitizer + test.
2. Audience/monetization derived from item, not generic defaults. Pitch never truncated mid-sentence in stored brief.
3. If drafting fails, land Refine with Draft button visible (never junk features).
4. Acceptance: fresh HN + GitHub items land Refine with real features, no source-label feature.

## TASK 5 — Stitch waiting state (partial import UX)
Symptoms: every Send to Stitch (auto) first imports 1 screen. Sync toast says "No screens listed in Stitch yet" while Stitch canvas is still generating. Sending lint/coverage fixes early dead-ends: "There are no existing Stitch screens to edit yet" (server listed=0). After waiting minutes + Sync, all screens arrive, no duplicates. Generation/import work; UX lies.

Fix requirements:
1. After send, poll/sync automatically every ~30s for up to 10 min until imported screens == prompted screens or Stitch reports done. Show "Stitch is developing screens… X of Y imported" state.
2. Toast wording must say still developing, never "No screens listed" when a Stitch project is linked.
3. Disable lint/coverage fix sends until import complete, with reason shown. Never dead-end error for a linked project.
4. Acceptance: fresh send reaches full screens with no manual Sync click, no misleading toast.

## TASK 6 — Coverage matcher + lint leftovers
Symptoms: coverage misses visible content (Duka expiry 7/8, Dardo local speech 7/8, zero stuck 9/12 after coverage fixes). Lint fix loop works (0→100 twice) except button-without-name remains (Dardo x7 lint 0/100, zero x1 lint 82/100).

Fix requirements:
1. Coverage matching must search full screen text (not first 900 chars) + filenames + headings; add synonym handling (expiry/perishable, local speech/on-device/Whisper, offline/local DB, multi-currency, PIN/biometric).
2. Lint fix prompt for button-without-name must name exact screens/buttons and require aria-label; verify applied by re-lint, retry once if unchanged.
3. Acceptance: Duka coverage 8/8, Dardo 8/8 and lint >0 after one fix round, zero coverage improves or matcher explains each miss with evidence.

## TASK 7 — Audit + Export honesty
Symptoms: Consistency Audit stale after generation until manual Re-check. Export downloads incomplete pack, "gaps are informational", claims 0 contradictions when disagreements exist. 19 doc rows vs 18 counter; Voice/Sync counting inconsistent.

Fix requirements:
1. Auto re-run consistency audit at end of Finish pack and on Docs load if docs changed since last audit.
2. Export must list exact missing docs + contradictions; never claim 0 contradictions when audit has issues. Download may stay allowed, wording must be honest.
3. One counting rule: applicable doc kinds = denominator everywhere (Docs header, button, audit, export).
4. Acceptance: after generation audit is current with no manual click; counts match on all surfaces.

## TASK 8 — Minor list (one commit, report each)
- Platform selector "No platform set yet" while prompt/badge says Android/mobile — sync selector with prompt platform.
- Feature list mutations between Refine/coverage/PRD — one canonical locked list everywhere.
- Synthesis panel inconsistent (71/100 gate vs "Review my design" no score) — persist last score.
- Stale "press Scan Play Store" hint after scan finished; card why-text truncation; opportunity 70 vs wedge 55 label.
- Search sources partly off-topic (Kilimall, Economy of Somalia) — filter/rank sources, drop encyclopedia/shopping for competitor research.
- Refine link IDs in chat differ from actual URL IDs — use real IDs.
- Home pipeline strip leaks dev text "no digest on disk yet — run node src\run.mjs" — hide dev text from users.
- Chama Stitch project 404 not shared with signed-in Stitch account — investigate which key/account created it vs others; report root cause, fix key selection if code-caused.

## Final acceptance (Ziggy live-tests in Megah's Chrome)
1. Fresh Play Store project + fresh crawler project, full pipeline each.
2. Stitch full screens auto-import, lint/coverage fix loop works.
3. Docs 18/18 one Finish-pack click, PRD matches locked features, platform correct, audit current, export honest.
Write final summary in REPORTS.md with commits + deploy status. Then stop and report to Megah. Do not start bridge/other tools.
