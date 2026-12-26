# BUILD PLAN — Google Trends Idea Source (for Cline)

Boss order (2026-12-26): add Google Trends to scrape idea demand into The Tool.
Goal: rising/breakout searches become scored ideas + demand proof in Refine/Hunter.

Rules: one commit per task, REPORTS.md per task, fail-soft ALWAYS (Trends down/rate-limited must never break crawler, Refine, or Hunter — same rule as src/lib/trends.ts), cache aggressively, no secrets, standalone users, honest empty states (never fake trend numbers).

Existing pieces: src/lib/trends.ts (HN/Reddit/Lobsters fail-soft fetchers), src/lib/engine/sources.ts (13-source catalog, "100% no-scraping: official APIs" rule — Trends has NO official free API, so this source is explicitly boss-approved exception: use public Trends endpoints/RSS only, polite rate, cache, kill-switch setting), engine scoring src/lib/engine/score.ts, Auto-Pilot Feed, Hunter opportunities, Refine draft.

Data routes (pick in Task 1 spike, in this order):
1. Google Trends RSS daily trending searches (trends.google.com/trending/rss?geo=KE and geo=US) — stable, no auth.
2. Unofficial Trends JSON endpoints (dailytrends / explore widgets) — richer (rising %, breakout, related queries) but fragile + 429-prone: cache 6-24h, backoff, circuit-breaker.
Never use a paid API without boss approval. Never hammer: max 1 fetch per geo per 6h cached server-side.

---

## Task 1 — Spike + source adapter
- Spike both routes from server, record in REPORTS.md which works from Vercel (status, shape, rate limits observed). Choose RSS-first, JSON only if stable.
- New adapter in engine sources catalog: key `google-trends`, label "Google Trends", enabled by default, kill-switch in Settings (admin) + env `GOOGLE_TRENDS_ENABLED`.
- Normalized item: query/title, geo (KE/US/global), growth label ("Breakout", "+250%", "rising"), related queries[], trend url, fetchedAt. Junk filter: drop celebrity/sports/news one-day spikes with no app angle (reuse existing junk-feature filter lessons — no "hackernews"-style junk features), keep problem/tool/app-shaped queries; AI classify only borderline, cached.
- Cache table or existing cache pattern: store raw fetch per geo with TTL 6h; serve stale on failure with "stale" flag.
- Tests: parser fixtures (RSS + JSON), junk filter, stale-on-failure.

## Task 2 — Ideas inbox + scoring
- Trends items flow into Ideas inbox like other sources, source badge "Google Trends · KE/US", growth badge (Breakout = loud).
- Scoring (src/lib/engine/score.ts): demand signal boosts score — Breakout > +200% > rising > steady; KE geo boost for local ideas; decay after 7 days so old spikes sink.
- Dedupe: same query across geos/days = one idea, growth history appended (sparkline data points stored).
- Tests: scoring weights + dedupe/decay fixtures.

## Task 3 — Refine demand proof
- When idea comes from Trends (or user types a keyword in Refine), show Demand panel: growth label, geo, related/rising queries, seasonality note if data has it, link to Google Trends explore for that query.
- Inject trend context into Refine/PRD generation prompts (real numbers only, cite geo + date; if no data, say nothing — never invent %).
- Keyword check box in Refine: "Check demand" → cached Trends lookup for typed keyword, honest "no data / rate-limited, try later" states.
- Tests: prompt injection includes/excludes correctly.

## Task 4 — Hunter + Auto-Pilot spike alerts
- Hunter: opportunity card shows trend badge when app keyword is rising/breakout (cached lookup by app category keywords, max N lookups per run, fail-soft).
- Auto-Pilot Feed: new card type "Trend spike" — breakout query with app angle → one-tap "Refine this idea" (existing refine-handoff flow). Max 3/day, deduped, KE first.
- Tests: alert selection/dedupe fixtures.

## Task 5 — Guardrails + live proof
- Rate-limit + circuit breaker: 429/blocked → source auto-pauses 24h, UI shows "Google Trends paused (rate limit) — other sources unaffected", auto-resume.
- Admin Settings: source on/off, geos list (default KE, US), last fetch time + status.
- Live proof checklist in REPORTS.md: crawler run shows Trends items in inbox with badges → breakout idea → Refine demand panel + PRD cites trend → Hunter badge → Feed spike card → kill-switch off hides source cleanly → simulated 429 pauses without breaking run.

## Out of scope
Paid Trends APIs, scraping google.com search results, per-user Google accounts, minute-level polling.
