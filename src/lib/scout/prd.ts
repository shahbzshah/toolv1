/**
 * Deterministic PRD writer: turns a raw idea (typed by the user, or a digest
 * idea) into a PRD using the Megahent skeleton (ui/megahent_ai_prd.md).
 * No LLM, no keys, always works. Ported from the crawler's prd_writer.mjs.
 */

export type PrdScores = { total: number; pain: number; money: number; build: number; buildSize: string; kenya: number };

export type PrdArgs = {
  idea: string;
  name?: string;
  context?: string;
  sourceUrl?: string;
  scores?: PrdScores | null;
  owner?: string;
  targetUrl?: string;
  /** Locked MVP features agreed before intake, listed verbatim when present. */
  features?: string[];
  targetAudience?: string;
  monetization?: string;
  /** Target platform — keeps non-goals from contradicting a native mobile app. */
  platform?: "mobile" | "web" | "desktop" | null;
};

const STOPL = new Set(
  (
    "i a an the we my our your you me it that this these those there their they them of to in on for with and or but " +
    "is are was were be been being am do does did done has have had will would can could should may might must " +
    "who what when where why how which whom whose if then than so as at by from about into over after before between out up down off again " +
    "any anyone anything someone something everyone no not only own same very just also too more most less few many much other some such " +
    "feel feels like likes find finding get gets getting got make makes making made build building built create creating " +
    "help helps helped need needs needed want wants wanted use using used try trying tried " +
    "app apps tool tools platform website service product solution system thing stuff idea ideas project " +
    "new simple small best cheap cheapest good great better easy hard else actual harder easier cheaper faster slower worse" +
    " hackathon "
  )
    .split(/\s+/)
    .filter(Boolean)
);

const has = (text: string, re: RegExp): boolean => re.test(text);

function productName(idea: string): string {
  const line = String(idea).split("\n").find((l) => l.trim()) || "";
  const quoted = line.match(/["“']([A-Z][^"”']{2,30})["”']/);
  if (quoted) return quoted[1].trim();
  // explicit product name cue: "Called X" / "Named X"
  const named = line.match(/\b(?:called|named)\s+([A-Z][A-Za-z0-9]+(?:\s+[A-Z][A-Za-z0-9]+)?)/);
  if (named) return named[1].trim();
  const tokens = line.replace(/[^A-Za-z0-9\s-]/g, " ").split(/\s+/).filter(Boolean);
  const content = tokens.filter((w) => w.length >= 3 && !STOPL.has(w.toLowerCase()) && !/^\d+$/.test(w));
  if (content.length) {
    const picked = content.slice(0, 2).map((w, i) => (i === 0 ? w[0].toUpperCase() + w.slice(1) : w));
    return picked.join(" ");
  }
  return "New Idea";
}

const slugOf = (name: string): string =>
  name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "") || "idea";

function firstSentences(text: string, max = 340): string {
  const t = String(text).replace(/\s+/g, " ").trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max);
  const dot = cut.lastIndexOf(". ");
  return dot > 80 ? cut.slice(0, dot + 1) : `${cut.trim()}…`;
}

function domainOf(t: string): "ledger" | "inbox" | "quotes" | "generic" {
  // The ledger template (Import / Ledger / Reports / Settings) is ONLY for
  // explicit statement-import products. The old regex matched any expense or
  // budget idea (an offline expense tracker, a "Chama Ledger", a stock alert
  // that mentions payments) and shipped a bank-statement importer as the PRD.
  if (
    has(
      t,
      /bank statement|statement import|import (?:a |your |the )?statement|statement (?:pdf|csv)|(?:pdf|csv) statement|csv statement|sms (?:bank )?(?:alert|transactions|statement)|reconcile (?:a |your )?statement|parse (?:a )?statement/
    )
  ) {
    return "ledger";
  }
  if (has(t, /whatsapp|inbox|support|customer|ticket|helpdesk|reply/)) return "inbox";
  if (has(t, /cargo|shipping|courier|import duty|importing goods|customs|quote|supplier|moq|deliver/)) return "quotes";
  return "generic";
}

export { productName, slugOf };

type DomainDef = { views: string[]; tables: string; apis: Array<[string, string, string]>; steps: string[] };

const DOMAINS: Record<"ledger" | "inbox" | "quotes" | "generic", DomainDef> = {
  ledger: {
    views: [
      "Import — drop a statement (PDF/CSV) or paste rows, format auto-detected",
      "Ledger — this week / this month, by category, top merchants",
      "Reports — one-tap summary image + PDF export",
      "Settings — categories, rules, currency, export",
    ],
    tables: `CREATE TABLE transactions (id TEXT PRIMARY KEY, ts TEXT NOT NULL, amount INTEGER NOT NULL, counterparty TEXT, category TEXT NOT NULL DEFAULT 'other', channel TEXT, raw TEXT);
CREATE TABLE rules (id INTEGER PRIMARY KEY AUTOINCREMENT, match TEXT NOT NULL, category TEXT NOT NULL);
CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT);`,
    apis: [
      ["POST", "/api/import", "Parse a statement or pasted rows into transactions"],
      ["GET", "/api/summary?range=month", "Totals, by category, top counterparties"],
      ["PUT", "/api/transactions/:id/category", "Fix a category (and learn a rule)"],
      ["GET", "/api/report.pdf", "Download the summary PDF"],
    ],
    steps: [
      "Statement parser + fixtures (one real, redacted file per format)",
      "Local store + idempotent import",
      "Rules engine + Kenyan merchant defaults",
      "Ledger UI (dark, lime #5DD62C, chunky rounded cards)",
      "Report PNG + PDF export",
      "Offline end-to-end test under 60 seconds",
    ],
  },
  inbox: {
    views: [
      "Inbox — one list of all chats, assign + status (open / waiting / closed)",
      "Thread — reply, internal notes, AI draft with confidence, handoff",
      "Knowledge — FAQ items used by the AI draft",
      "Settings — number, team, billing, templates",
    ],
    tables: `CREATE TABLE contacts (id TEXT PRIMARY KEY, wa_id TEXT UNIQUE NOT NULL, name TEXT, created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE conversations (id TEXT PRIMARY KEY, contact_id TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'open', assignee TEXT, updated_at TEXT);
CREATE TABLE messages (id INTEGER PRIMARY KEY AUTOINCREMENT, conversation_id TEXT NOT NULL, direction TEXT NOT NULL, body TEXT NOT NULL, ai_meta TEXT, created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE faq (id INTEGER PRIMARY KEY AUTOINCREMENT, question TEXT NOT NULL, answer TEXT NOT NULL);
CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT);`,
    apis: [
      ["POST", "/api/webhook/whatsapp", "Meta Cloud API inbound message (verify signature)"],
      ["POST", "/api/conversations/:id/reply", "Send a reply from the inbox"],
      ["POST", "/api/ai/draft", "Draft an answer from the FAQ (never auto-sends below threshold)"],
      ["GET", "/api/conversations?status=open", "Inbox list"],
    ],
    steps: [
      "Webhook + send round trip on a test number",
      "Schema + inbox list/thread UI",
      "FAQ builder + draft with confidence threshold",
      "Handoff + owner daily summary",
      "M-Pesa billing flag + trial",
    ],
  },
  quotes: {
    views: [
      "Search — filter the directory (category, price band, rating, city)",
      "Entry — full detail, checked-on date, contact button",
      "Request — one short form, sends a pre-written message to the top 3",
      "Settings — categories, message templates",
    ],
    tables: `CREATE TABLE suppliers (id TEXT PRIMARY KEY, name TEXT NOT NULL, category TEXT, city TEXT, price_band TEXT, contact TEXT, rating REAL, notes TEXT, checked_on TEXT);
CREATE TABLE requests (id TEXT PRIMARY KEY, need TEXT NOT NULL, budget TEXT, contact TEXT, created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE responses (id INTEGER PRIMARY KEY AUTOINCREMENT, request_id TEXT NOT NULL, supplier_id TEXT NOT NULL, price TEXT, lead_time TEXT, notes TEXT);
CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT);`,
    apis: [
      ["GET", "/api/entries?q=&category=", "Search the curated directory"],
      ["POST", "/api/requests", "Submit a request (notifies top 3 matches)"],
      ["POST", "/api/requests/:id/responses", "Record a quote that came back"],
      ["GET", "/api/requests/:id", "Request detail + comparison sheet"],
    ],
    steps: [
      "Data schema + first verified rows (real contacts only, dated)",
      "Search UI with filters",
      "Request form + message templates",
      "Comparison sheet output",
      "Run one real request end to end",
    ],
  },
  generic: {
    views: [
      "Home — the one action this tool exists for, front and centre",
      "List — everything created so far, searchable",
      "Detail — open one item, edit, share",
      "Settings — preferences, export, about",
    ],
    tables: `CREATE TABLE items (id TEXT PRIMARY KEY, title TEXT NOT NULL, body TEXT, status TEXT NOT NULL DEFAULT 'open', created_at TEXT DEFAULT (datetime('now')), updated_at TEXT);
CREATE TABLE events (id INTEGER PRIMARY KEY AUTOINCREMENT, item_id TEXT, kind TEXT NOT NULL, created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT);`,
    apis: [
      ["GET", "/api/items?q=&limit=50", "List / search items"],
      ["POST", "/api/items", "Create an item"],
      ["GET", "/api/items/:id", "One item + its events"],
      ["PATCH", "/api/items/:id", "Update status / fields"],
    ],
    steps: [
      "Data model + fixtures",
      "Core action end to end (the one job)",
      "List + detail UI",
      "Share/export",
      "Edge cases + empty states",
    ],
  },
};

const VIEW_NAMES: Record<keyof typeof DOMAINS, string[]> = {
  ledger: ["Import", "Ledger", "Reports", "Settings"],
  inbox: ["Inbox", "Thread", "Knowledge", "Settings"],
  quotes: ["Search", "Entry", "Request", "Settings"],
  generic: ["Home", "List", "Detail", "Settings"],
};

export function writePrd(args: PrdArgs): string {
  const {
    idea,
    name,
    context = "",
    sourceUrl = "",
    scores = null,
    owner = "Megah",
    targetUrl = "",
    platform = null,
  } = args;
  const cleanFeatures = (args.features ?? [])
    .map((f) => String(f).trim())
    .filter(Boolean);
  const audience = String(args.targetAudience ?? "").replace(/\s+/g, " ").trim();
  const money = String(args.monetization ?? "").replace(/\s+/g, " ").trim();
  const raw = String(idea || "").trim();
  if (!raw) throw new Error("writePrd: empty idea");
  const t = `${raw}\n${context}`.toLowerCase();
  const title = name || productName(raw);
  const domain = domainOf(raw.toLowerCase());
  const D = DOMAINS[domain];

  const isKenya =
    has(t, /kenya|nairobi|m-?pesa|\bkes\b|shilling|sacco|boda|duka|ussd|whatsapp/) || Number(scores?.kenya || 0) >= 4;
  const isPayments = has(t, /m-?pesa|payment|stripe|daraja|checkout|paybill|till/);
  const isWhatsapp = has(t, /whatsapp/);
  const isAi = has(t, /\bai\b|llm|gpt|agent|chatbot|assistant|prompt/);
  const isScraper = has(t, /scrap|crawl|checker|monitor|scanner|tracker|audit/);
  const isOffline = has(t, /offline|no internet|local-only|airplane/);
  const isSmall = has(t, /small build|weekend|mvp|simple|tiny|one page|script/);
  // A paid monetization model must never be contradicted by a "no paid tiers"
  // non-goal (the old template always excluded paid billing).
  const hasPaidModel = has(
    `${t}\n${money.toLowerCase()}`,
    /subscription|subscri|paid tier|paid plan|freemium|premium|in-app purchase|\biap\b|per month|monthly fee|pro plan|pricing tier|monetis|monetiz|\bpaid\b/
  );
  const wantsPrice = has(t, /price|pricing|\bkes\s?\d|per month|\/mo|subscription|charge|pay\b/);
  const date = new Date().toISOString().slice(0, 10);

  const lines: string[] = [`# Product Requirements Document (PRD): ${title}`, ""];
  lines.push(`**Target URL:** ${targetUrl || `\`http://localhost:8080/\` (slug: \`${slugOf(title)}\`)`}`);
  lines.push("**Version:** 1.0 (MVP)", `**Owner:** ${owner}`, `**Status:** Draft — written from an idea on ${date}`);
  if (sourceUrl) lines.push(`**Source:** ${sourceUrl}`);
  if (scores) {
    lines.push(
      `**Crawler score:** ${scores.total}/20 · Pain ${scores.pain} · Money ${scores.money} · Build ${scores.build} (${scores.buildSize}) · Kenya ${scores.kenya}`
    );
  }
  lines.push("", "---", "", "## 1. Overview & Goals", "", "### The idea", "", firstSentences(raw, 420));
  if (context) lines.push("", "### Context gathered", "", firstSentences(context, 420));
  if (audience || money) {
    lines.push("", "### Audience & Monetization", "");
    if (audience) lines.push(`- Target audience: ${audience}`);
    if (money) lines.push(`- Monetization: ${money}`);
  }
  if (cleanFeatures.length) {
    lines.push("", "## Key Features (locked — v1 MVP)", "");
    cleanFeatures.forEach((f, i) => lines.push(`${i + 1}. ${f}`));
    lines.push("");
  }
  lines.push("", "### Core Goals", "");
  lines.push(`- Do the one job clearly: ${firstSentences(raw, 150)}`);
  if (isKenya) lines.push("- Kenyan first: prices in KES, M-Pesa where money moves, WhatsApp where people already talk");
  if (isOffline) lines.push("- Offline-first: works with no internet, data stays on the device");
  if (isScraper) lines.push('- Fresh, verifiable data with a clear "checked on" date on every row');
  if (isAi) lines.push("- AI is optional and honest: local answer first, model answer only when a provider is configured");
  lines.push("- Runs free on Megah's PC (i3, 8 GB RAM): no paid API, no card sign-up, no GPU");
  lines.push("", "## 2. Non-Goals (v1)", "");
  if (!hasPaidModel) lines.push("- Paid billing / wallet / subscription tiers in v1");
  if (isWhatsapp) lines.push("- Bulk cold outreach or blasting — one-to-one conversations only");
  if (isAi) lines.push("- Autonomous actions without a human confirming");
  if (platform === "mobile") {
    lines.push("- Web-first product — the native mobile app is the primary client");
  } else {
    lines.push("- Native iOS / Android store apps (PWA first)");
  }
  lines.push("- Multi-tenant teams, SSO, enterprise reporting");
  lines.push("", "## 3. Tech Stack", "", "| Layer | Technology | Rationale |", "| :--- | :--- | :--- |");
  lines.push("| **Frontend** | Single-page PWA, one self-hosted CSS file, no CDN | fast on cheap phones, no store approval |");
  lines.push("| **Backend** | Node 24, zero npm deps (node:http + fetch) | one process on the i3 PC, nothing to install |");
  lines.push("| **Storage** | SQLite via built-in node:sqlite | file database, WAL mode, no DB server |");
  if (isPayments) lines.push("| **Payments** | M-Pesa Daraja STK push (paybill / till) | no card needed; pay in shillings |");
  if (isWhatsapp) lines.push("| **Messaging** | WhatsApp Cloud API (Meta) | customers already live in WhatsApp |");
  if (isAi) lines.push("| **AI** | OpenAI-compatible adapter (Megahent provider / NVIDIA NIM) with local fallback | one adapter, keys server-side, never lies when offline |");
  if (isScraper) lines.push("| **Data** | Public endpoints, cached, rate-limit safe | no login-wall bypass, no scraping behind auth |");
  lines.push("| **Hosting** | Local PC + Task Scheduler; later cheapest VPS with HTTPS | start at KES 0/month |");
  lines.push("", "## 4. UI & Navigation Architecture", "");
  lines.push(
    "Dark canvas `#07080b`, glass surfaces `rgba(20,23,30,0.72)`, one loud accent lime `#5DD62C`, chunky rounded cards, big numbers, no wall of gradients, no emoji icons.",
    ""
  );
  VIEW_NAMES[domain].forEach((v, i) => lines.push(`${i + 1}. **${v}** — ${D.views[i]}`));
  lines.push("", "## 5. Data Model", "", "```sql", ...D.tables.split("\n"), "```", "");
  lines.push("## 6. API Contract", "", "| Method & Path | Purpose |", "| :--- | :--- |");
  for (const [m, pth, purpose] of D.apis) lines.push(`| \`${m} ${pth}\` | ${purpose} |`);
  lines.push("");
  if (isAi) {
    lines.push("## 7. Model Router & Fallback", "");
    lines.push("One OpenAI-compatible adapter (`services/llm_router.mjs`) with two providers:", "");
    lines.push("| Provider | Base URL | Env key |", "| --- | --- | --- |");
    lines.push("| Megahent AI | `https://api.megahent.cv/v1` | `MEGAHENT_API_KEY` |");
    lines.push("| NVIDIA NIM | `https://integrate.api.nvidia.com/v1` | `NVIDIA_NIM_API_KEY` |");
    lines.push("", "- Keys live in `.env` on the server only — never sent to the browser, never in logs.");
    lines.push("- On 429 or 5xx from the primary provider: emit a visible notice, retry with the fallback provider.");
    lines.push("- If no provider answers, the deterministic local engine answers and says so.", "");
  } else {
    lines.push("## 7. Integrations & Fallbacks", "");
    lines.push("- v1 needs no third-party API. Any external call is optional and fails soft.");
    lines.push("- A failed fetch is retried once, logged, and the screen keeps working with the last good data.", "");
  }
  lines.push("## 8. Security & Environment Variables", "", "```env");
  lines.push("NODE_ENV=production", "PORT=8080", "DB_FILE=data/app.db", "SESSION_SECRET=<generate-strong-random-hex>", "AUTH_ENABLED=true");
  if (isPayments) lines.push("MPESA_CONSUMER_KEY=", "MPESA_CONSUMER_SECRET=", "MPESA_SHORTCODE=", "MPESA_PASSKEY=");
  if (isWhatsapp) lines.push("WHATSAPP_TOKEN=", "WHATSAPP_PHONE_NUMBER_ID=", "WHATSAPP_VERIFY_TOKEN=");
  if (isAi) lines.push("MEGAHENT_BASE_URL=https://api.megahent.cv/v1", "MEGAHENT_API_KEY=");
  lines.push("```", "");
  lines.push("- Secrets in `.env` only (gitignored); never in code, logs, or the browser.");
  lines.push("- Session cookie: `HttpOnly`, `SameSite=Lax`, `Secure` behind HTTPS.");
  lines.push("- Rate-limit expensive routes; validate every input; cap uploads at 5 MB.");
  lines.push("- Never fake a check: if a source or model fails, show that it failed.", "");
  lines.push("## 9. Step-by-Step Build & Ship Roadmap", "");
  lines.push("### Phase 1 — Skeleton (Day 1)");
  lines.push("1. Scaffold the one Node process (server + SQLite + static shell).");
  lines.push("2. Create the schema above; seed sample rows for the screen.");
  lines.push("3. Build the core action end to end; prove it with one real input.", "");
  lines.push("### Phase 2 — Real data & polish (Days 2–3)");
  D.steps.forEach((s, i) => lines.push(`${i + 1}. ${s}.`));
  lines.push("", "### Phase 3 — Harden & ship (Day 4)");
  lines.push("1. Auth gate on when public (`AUTH_ENABLED=true`), rate limits, honest error states.");
  lines.push("2. One-command run + daily schedule if it has a data job.");
  lines.push("3. Deploy behind HTTPS; smoke test on a phone over mobile data.");
  lines.push(
    `4. ${isSmall ? "Ship the smallest version to 5 real users this week; measure one number (time saved, KES collected)." : "Run a 5-user pilot; measure the one number that says it works."}`,
    ""
  );
  lines.push("## 10. Acceptance Criteria (v1 Done)", "");
  lines.push("- The core action works on desktop and phone from a fresh start in under 2 minutes.");
  lines.push("- Data survives a restart; a crash loses nothing.");
  lines.push("- Every empty state, failure and slow path has a real message, not a spinner forever.");
  lines.push("- No secret, key or credential appears in client code or in any log.");
  lines.push("- A stranger (or Ziggy) can run it from the README alone.");
  if (wantsPrice || isKenya) {
    lines.push("", "## 11. How it makes money", "");
    lines.push("- Charge in KES (monthly, M-Pesa STK push) — no card, no USD.");
    lines.push("- Free tier: 1 device / 1 seat, enough to feel it work. Paid tier: the export / multi-seat / automation.");
    lines.push("- Test the price with 5 real users before adding features: if none pay, change the buyer, not the UI.");
  }
  return lines.join("\n");
}


