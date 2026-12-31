/**
 * Feature ↔ screen matching helpers — pure (no DB/network), used by
 * /api/design/analyze-coverage and its tests.
 *
 * Why: the old coverage audit asked the model alone with a 900/4000-char text
 * slice, so visible content was missed on lexical gaps ("expiry" vs
 * "perishable", "local speech" vs "on-device"). Now each screen becomes a full
 * evidence index (filename, title, headings, aria-label/alt/placeholder, full
 * visible text) and a deterministic synonym matcher decides the obvious hits;
 * the model only judges what is left, with the same full index.
 */

export type ScreenEvidence = {
  filename: string;
  title: string;
  headings: string[];
  labels: string[];
  text: string;
  /** Normalised lowercase blob: filename + title + headings + labels + text. */
  haystack: string;
};

/** Per-screen visible text cap (was 900 in the first version, 4000 later). */
export const SCREEN_TEXT_CAP = 12000;

function normalize(input: string): string {
  return String(input ?? "")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function decodeEntities(s: string): string {
  return s
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

/** Build the full evidence index for one screen's HTML. */
export function buildScreenEvidence(filename: string, html: string): ScreenEvidence {
  const raw = String(html ?? "");
  const title = decodeEntities(raw.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? "")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const headings: string[] = [];
  for (const m of raw.matchAll(/<h([1-6])[^>]*>([\s\S]*?)<\/h\1>/gi)) {
    const h = decodeEntities(m[2].replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
    if (h) headings.push(h);
  }
  const labels: string[] = [];
  for (const m of raw.matchAll(
    /\b(?:aria-label|alt|placeholder|title)\s*=\s*"([^"]{1,160})"/gi
  )) {
    const v = decodeEntities(m[1]).replace(/\s+/g, " ").trim();
    if (v && !labels.includes(v)) labels.push(v);
  }
  const bodyText = decodeEntities(
    raw
      .replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<svg[\s\S]*?<\/svg>/gi, " ")
      .replace(/<[^>]+>/g, " ")
  )
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, SCREEN_TEXT_CAP);
  const haystack = normalize(
    [filename, title, ...headings, ...labels, bodyText].join(" ")
  );
  return { filename, title, headings, labels, text: bodyText, haystack };
}

/** Full evidence block handed to the AI (and used by the matcher). */
export function renderScreenEvidence(screen: ScreenEvidence): string {
  return [
    `--- Screen: ${screen.filename} ---`,
    screen.title ? `Title: ${screen.title}` : "",
    screen.headings.length ? `Headings: ${screen.headings.join(" | ")}` : "",
    screen.labels.length ? `Labels/aria/placeholders: ${screen.labels.join(" | ")}` : "",
    `Text: ${screen.text || "(no readable text in this file)"}`,
  ]
    .filter(Boolean)
    .join("\n");
}

type SynonymGroup = {
  key: string;
  /** Feature phrasing that activates the group. */
  trigger: RegExp;
  /** Surface forms that count as a hit in screen evidence (normalised). */
  terms: string[];
};

const SYNONYM_GROUPS: SynonymGroup[] = [
  {
    key: "expiry",
    trigger: /\b(expir\w*|perish\w*|best[- ]before|shelf[- ]life|spoilage?|stale stock)\b/i,
    terms: ["expiry", "expires", "expiration", "expire", "perishable", "perishables", "best before", "use by", "shelf life", "spoilage", "stale", "due date", "old stock"],
  },
  {
    key: "speech_local",
    trigger: /\b(local speech|on[- ]device|offline speech|speech|voice|dictat\w*|whisper|talk to)\b/i,
    terms: ["local speech", "on device", "offline speech", "whisper", "dictation", "dictate", "voice recognition", "speech to text", "voice input", "microphone", "voice command", "voice"],
  },
  {
    key: "offline_db",
    trigger: /\b(offline|local db|local database|local-first|no internet|airplane|without internet|local storage)\b/i,
    terms: ["offline", "local db", "local database", "sqlite", "indexeddb", "local-first", "local first", "works offline", "no internet", "without internet", "local storage", "airplane mode"],
  },
  {
    key: "multi_currency",
    trigger: /\b(multi[- ]?currency|currenc\w*|exchange rate|fx|forex)\b/i,
    terms: ["multi currency", "currency", "currencies", "exchange rate", "fx", "kes", "usd", "eur", "gbp", "currency switcher", "currency selector", "switch currency"],
  },
  {
    key: "pin_biometric",
    trigger: /\b(pin|biometric\w*|fingerprint|face id|passcode|secure unlock)\b/i,
    terms: ["pin", "biometric", "biometrics", "fingerprint", "face id", "touch id", "passcode", "secure unlock", "unlock with"],
  },
  {
    key: "alerts",
    trigger: /\b(alert\w*|notif\w*|remind\w*|warning)\b/i,
    terms: ["alert", "alerts", "notification", "notifications", "reminder", "reminders", "warning", "low stock", "bell"],
  },
];

const STOPWORDS = new Set([
  "the", "and", "for", "with", "that", "this", "from", "into", "your", "you", "are", "can",
  "will", "have", "has", "its", "their", "them", "they", "when", "what", "which", "who",
  "how", "all", "any", "each", "per", "via", "not", "but", "user", "users", "feature",
  "features", "app", "apps", "screen", "screens", "ability", "allow", "allows", "able",
]);

/** Lowercase tokens of a feature (stopwords removed, 3+ chars). */
export function featureTokens(feature: string): string[] {
  return normalize(feature)
    .split(" ")
    .filter((t) => t.length >= 3 && !STOPWORDS.has(t));
}

/** Surface terms that count as hits for this feature (tokens + synonyms). */
export function matchTermsForFeature(feature: string): { terms: string[]; groups: string[] } {
  const terms = new Set<string>(featureTokens(feature));
  const groups: string[] = [];
  for (const g of SYNONYM_GROUPS) {
    if (g.trigger.test(feature)) {
      groups.push(g.key);
      for (const t of g.terms) terms.add(t);
    }
  }
  return { terms: [...terms], groups };
}

function termInHaystack(term: string, haystack: string): boolean {
  const t = normalize(term);
  if (!t) return false;
  // Whole-word match so "pin" never hits "shipping".
  return ` ${haystack} `.includes(` ${t} `);
}

export type DeterministicMatch = {
  covered: boolean;
  matchedFile: string | null;
  matchedTerms: string[];
  /** Terms that were searched — reported as evidence on a miss. */
  searched: string[];
  groups: string[];
};

/**
 * Signature of "what was analyzed": the feature list plus the screens (name,
 * timestamp, content). Stored next to the persisted coverage verdicts so the
 * Design page can tell a FRESH analysis from a stale one (screens imported or
 * edited, features changed) without waiting for an Analyze click.
 */
export type CoverageScreenRef = {
  filename: string;
  createdAt?: string | null;
  /** Screen HTML — hashed so an in-place content update counts as a change. */
  content?: string | null;
};

function hashString(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x1000193;
  for (let i = 0; i < input.length; i++) {
    const c = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = (Math.imul(h2, 31) + c) >>> 0;
  }
  return `${h1.toString(36)}${h2.toString(36)}-${input.length.toString(36)}`;
}

export function coverageSignature(
  features: string[],
  screens: CoverageScreenRef[]
): string {
  const featurePart = features.map((f) => String(f ?? "").trim()).join("\u0001");
  const screenPart = screens
    .map(
      (s) =>
        `${String(s.filename ?? "")}|${s.createdAt ?? ""}|${hashString(String(s.content ?? ""))}`
    )
    .sort()
    .join("\u0002");
  return hashString(`${featurePart}\u0003${screenPart}`);
}

/**
 * Pick the screens a coverage run judges: the requested version (batchId) when
 * it has screens, otherwise the newest batch. Shared by analyze-coverage and
 * coverage-status so both always look at the same set.
 */
export function selectCoverageScreens<
  T extends { batchId?: string | null },
>(
  screens: T[],
  versionKey?: string | null
): { screens: T[]; versionKey: string } {
  const newestBatch = screens[0]?.batchId ?? "legacy";
  const wanted =
    typeof versionKey === "string" && versionKey.length > 0 ? versionKey : newestBatch;
  let picked = screens.filter((u) => (u.batchId ?? "legacy") === wanted);
  let effective = wanted;
  if (picked.length === 0) {
    picked = screens.filter((u) => (u.batchId ?? "legacy") === newestBatch);
    effective = newestBatch;
  }
  return { screens: picked, versionKey: effective };
}

/**
 * Guard against a false "all covered" verdict: when every covered feature is
 * mapped to the SAME single screen (or no screen is cited at all for any of
 * them), the coverage is not ready. Returns a warning text, or null when the
 * matches spread over more than one screen (or fewer than 2 are covered).
 */
export function singleScreenCoverageWarning(input: {
  results: Array<{ covered: boolean; matchedFile?: string | null }>;
  screenCount?: number;
}): string | null {
  const covered = input.results.filter((r) => r.covered);
  if (covered.length < 2) return null;
  const files = [
    ...new Set(
      covered
        .map((r) => String(r.matchedFile ?? "").trim())
        .filter(Boolean)
    ),
  ];
  if (files.length > 1) return null;
  const screens = Math.max(0, input.screenCount ?? 0);
  if (files.length === 0) {
    return `All ${covered.length} covered features cite no matching screen. Check each feature against the ${screens || "imported"} screen${screens === 1 ? "" : "s"} before treating coverage as ready.`;
  }
  return `All ${covered.length} covered features are mapped to one screen (${files[0]}). Check the other ${
    screens > 1 ? `${screens - 1} screen${screens - 1 === 1 ? "" : "s"}` : "screens"
  } — a feature may be marked covered by mistake.`;
}

/**
 * Deterministic synonym match of one feature against the screen evidence.
 * Covered when a feature token (4+ chars) hits, or a synonym group was
 * triggered and at least one of its terms hits. Picks the screen with the most
 * matched terms. Misses carry the exact terms that were searched.
 */
export function matchFeatureDeterministically(
  feature: string,
  screens: ScreenEvidence[]
): DeterministicMatch {
  const { terms, groups } = matchTermsForFeature(feature);
  const tokens = featureTokens(feature);
  const searched = terms;

  let best: { file: string; matched: string[] } | null = null;
  for (const screen of screens) {
    const matched = terms.filter((t) => termInHaystack(t, screen.haystack));
    if (matched.length === 0) continue;
    const tokenHit = matched.some((m) => tokens.includes(m) && m.length >= 4);
    const groupHit = groups.length > 0 && matched.length >= 1;
    if (!tokenHit && !groupHit) continue;
    if (!best || matched.length > best.matched.length) {
      best = { file: screen.filename, matched };
    }
  }
  if (!best) {
    return { covered: false, matchedFile: null, matchedTerms: [], searched, groups };
  }
  return {
    covered: true,
    matchedFile: best.file,
    matchedTerms: best.matched.slice(0, 5),
    searched,
    groups,
  };
}
