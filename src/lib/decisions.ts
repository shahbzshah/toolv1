/**
 * Locked technical decisions — the single source of truth that stops docs
 * from contradicting each other.
 *
 * Every doc generation prompt gets the locked decisions injected as a
 * MANDATORY block (see techDecisionsBlock), so a decision recorded once is
 * propagated to every document. Docs generated before a decision was
 * locked are flagged by the consistency check, not silently left wrong.
 *
 * This module is pure (no database access) so the Docs page can reuse the
 * same detection logic client-side if needed. Detection is advisory: it
 * surfaces what the existing docs say so a human can pick the winner when
 * they disagree.
 */

import {
  deriveStackLock,
  repairPlatform,
  type AppPlatform,
} from "./platforms.ts";

export type TechDecisionKey =
  | "database"
  | "frontend"
  | "backend"
  | "auth"
  | "speech"
  | "sync"
  | "hosting";

export type TechDecisions = Partial<Record<TechDecisionKey, string>>;

/**
 * The locked speech decision for an app with NO voice/speech feature
 * (2026-12-24: Duka, a stock-alert app, sat at 6/7 locked with speech
 * undecided and docs/suggestions naming Google Cloud STT/TTS).
 */
export const NO_VOICE_DECISION = "None — no voice feature";

export const TECH_DECISION_DEFS: {
  key: TechDecisionKey;
  label: string;
  hint: string;
  suggestions: string[];
}[] = [
  {
    key: "database",
    label: "Database",
    hint: "The one database every doc must use.",
    suggestions: ["PostgreSQL", "MySQL / MariaDB", "SQLite", "MongoDB", "Firestore", "Supabase (PostgreSQL)", "Firebase", "SQL Server", "None"],
  },
  {
    key: "frontend",
    label: "Frontend",
    hint: "The one client framework every doc must use.",
    suggestions: ["React Native + Expo", "Flutter", "Next.js", "React + Vite", "Vue / Nuxt", "Angular", "Svelte / SvelteKit", "Blade (server-rendered)", "Django templates (server-rendered)", "Rails views (server-rendered)", "WordPress theme", "Plain HTML/CSS/JS", "Kotlin native", "Swift native", "PWA", "Blood UI / WASM (pre-alpha)"],
  },
  {
    key: "backend",
    label: "Backend",
    hint: "The one API/backend stack every doc must use.",
    suggestions: ["Node.js + Express", "NestJS", "FastAPI", "Django", "Flask", "Laravel (PHP)", "Rails (Ruby)", "Next.js route handlers", "WordPress", "ASP.NET", "Spring Boot", "Go", "Plain PHP", "Supabase", "Firebase", "Blood (pre-alpha)"],
  },
  {
    key: "auth",
    label: "App auth",
    hint: "How users sign up and log in to the app itself (not calendar OAuth).",
    suggestions: ["Email + password (JWT)", "Email + password (session cookie)", "Google OAuth", "Email + password + Google OAuth", "Magic link", "Phone OTP", "Supabase Auth", "Firebase Auth", "None"],
  },
  {
    key: "speech",
    label: "Speech mode",
    hint: "Cloud vs on-device speech. Cloud cannot work offline.",
    suggestions: [
      "Cloud STT/TTS (Google Cloud)",
      "On-device STT/TTS",
      "Cloud STT/TTS with typed fallback offline",
      NO_VOICE_DECISION,
    ],
  },
  {
    key: "sync",
    label: "Sync model",
    hint: "How offline work reaches the server, and who wins a conflict.",
    suggestions: [
      "Offline-first with outbox + last-write-wins",
      "Offline-first with outbox + field-level merge",
      "Online-only, no offline queue",
      "Not used — server-rendered, always online",
    ],
  },
  {
    key: "hosting",
    label: "Hosting / deploy",
    hint: "Where the backend and the app ship.",
    suggestions: ["Vercel", "Render", "Railway", "Cloudflare", "EAS + Vercel", "AWS", "Google Cloud", "VPS / cPanel shared hosting", "Self-hosted", "Not decided"],
  },
];

const KNOWN_KEYS = new Set<string>(TECH_DECISION_DEFS.map((d) => d.key));

/** Engine → canonical name, including Supabase→PostgreSQL alias. */
export const ENGINE_TO_CANONICAL: { re: RegExp; canonical: string }[] = [
  { re: /postgres(ql)?\b/i, canonical: "PostgreSQL" },
  { re: /firestore\b/i, canonical: "Firestore" },
  { re: /dynamodb|dynamo\s?db\b/i, canonical: "DynamoDB" },
  { re: /mongodb|mongo\b/i, canonical: "MongoDB" },
  { re: /sqlite\b/i, canonical: "SQLite" },
  { re: /mysql\b/i, canonical: "MySQL" },
  { re: /supabase\b/i, canonical: "PostgreSQL" },
];

/** Parse the stored JSON string into validated decisions. Never throws. */
export function parseTechDecisions(raw: string | null | undefined): TechDecisions {
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: TechDecisions = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (KNOWN_KEYS.has(k) && typeof v === "string" && v.trim()) {
        out[k as TechDecisionKey] = v.trim().slice(0, 200);
      }
    }
    return out;
  } catch {
    return {};
  }
}

/**
 * The mandatory block injected into every doc prompt. Empty when nothing is
 * locked yet — the AI then decides, and detection surfaces the result.
 */
export function techDecisionsBlock(decisions: TechDecisions): string {
  const entries = TECH_DECISION_DEFS.filter((d) => decisions[d.key]?.trim());
  if (entries.length === 0) return "";
  const lines = entries.map(
    (d) => `- ${d.label}: ${decisions[d.key]!.trim()}`
  );
  return `
# LOCKED TECHNICAL DECISIONS (MANDATORY)
These decisions are final and already recorded for this project. Every technology, service, and integration in this document MUST match them exactly — do not introduce, recommend, or compare alternatives, and do not contradict them. Where the document would normally list options, list only the locked choice. A non-locked technology may appear only inside a section titled "Rejected alternatives" (one line each: name — why it was rejected).

${lines.join("\n")}
`;
}

// --- Detection: what do the existing docs say? ---------------------------

type DetectionPattern = { re: RegExp; canonical: string };

const DETECTION_PATTERNS: Record<TechDecisionKey, DetectionPattern[]> = {
  database: [
    { re: /postgres(ql)?\b/i, canonical: "PostgreSQL" },
    { re: /firestore\b/i, canonical: "Firestore" },
    { re: /dynamodb|dynamo\s?db\b/i, canonical: "DynamoDB" },
    { re: /mongodb|mongo\b/i, canonical: "MongoDB" },
    { re: /sqlite\b/i, canonical: "SQLite" },
    { re: /mysql|mariadb\b/i, canonical: "MySQL" },
    { re: /supabase\b/i, canonical: "Supabase (PostgreSQL)" },
    { re: /sql server|mssql\b/i, canonical: "SQL Server" },
  ],
  frontend: [
    { re: /react\s*native|expo\b/i, canonical: "React Native + Expo" },
    { re: /flutter\b/i, canonical: "Flutter" },
    { re: /next\.js\b/i, canonical: "Next.js" },
    { re: /\breact\b/i, canonical: "React" },
    { re: /\bblade\b/i, canonical: "Blade (server-rendered)" },
    { re: /\bvue\b|nuxt\b/i, canonical: "Vue" },
    { re: /angular\b/i, canonical: "Angular" },
    { re: /svelte\b/i, canonical: "Svelte" },
    { re: /wordpress\b/i, canonical: "WordPress" },
    { re: /swiftui|\bswift\b/i, canonical: "Swift" },
    { re: /kotlin|jetpack\s*compose/i, canonical: "Kotlin" },
    { re: /\bblood\b|\.blood\b/i, canonical: "Blood UI / WASM (pre-alpha)" },
  ],
  backend: [
    { re: /node\.?js|express\b/i, canonical: "Node.js + Express" },
    { re: /fastapi\b/i, canonical: "FastAPI" },
    { re: /django\b/i, canonical: "Django" },
    { re: /laravel\b/i, canonical: "Laravel" },
    { re: /next\.js.*route handler|route handler/i, canonical: "Next.js route handlers" },
    { re: /supabase\b/i, canonical: "Supabase" },
    { re: /firebase\b/i, canonical: "Firebase" },
    { re: /\brails\b|ruby on rails/i, canonical: "Rails (Ruby)" },
    { re: /wordpress\b/i, canonical: "WordPress" },
    { re: /asp\.net|dotnet\b/i, canonical: "ASP.NET" },
    { re: /spring boot\b/i, canonical: "Spring Boot" },
    { re: /\bblood\b|\.blood\b/i, canonical: "Blood (pre-alpha)" },
  ],
  auth: [
    { re: /email\s*\+\s*password|email\/password|username and password/i, canonical: "Email + password (JWT)" },
    { re: /\bjwt\b/i, canonical: "JWT" },
    { re: /google\s*oauth|sign in with google/i, canonical: "Google OAuth" },
    { re: /magic\s*link/i, canonical: "Magic link" },
    { re: /session cookie|session-based|laravel breeze|laravel fortify/i, canonical: "Email + password (session cookie)" },
    { re: /phone otp|sms otp/i, canonical: "Phone OTP" },
  ],
  speech: [
    // Speech claims need speech context: "on-device local cache" is not a
    // speech technology (2026-12-24 false positive). Only an on-device/local
    // speech term counts as on-device STT/TTS.
    {
      re: /\b(?:on-device|on device|offline|local)\s+(?:speech(?:\s+recognition)?|stt|tts|voice(?:\s+(?:input|commands?|recognition))?|speech-to-text|text-to-speech|transcription|whisper)\b/i,
      canonical: "On-device STT/TTS",
    },
    { re: /whisper\b/i, canonical: "Whisper (on-device)" },
    // "cloud stt" on its own is NOT the Google value — a doc that just
    // says "cloud STT" names no provider. The Google label needs the word
    // "Google" on the same line, near an STT/TTS/speech word.
    { re: /google cloud[^.\n]{0,40}(stt|tts|speech)/i, canonical: "Cloud STT/TTS (Google Cloud)" },
    {
      re: /speech-to-text|text-to-speech|\bstt\b|\btts\b|\bspeech\s+recognition\b/i,
      canonical: "Cloud STT/TTS (unspecified provider)",
    },
  ],
  sync: [
    { re: /offline-first/i, canonical: "Offline-first" },
    { re: /outbox/i, canonical: "Outbox queue" },
    { re: /last-write-wins/i, canonical: "Last-write-wins" },
    { re: /field-level (merge|sync)/i, canonical: "Field-level merge" },
    { re: /crdt/i, canonical: "CRDT" },
    { re: /online-only|always online|server-rendered/i, canonical: "Online-only" },
  ],
  hosting: [
    { re: /vercel\b/i, canonical: "Vercel" },
    // "Render" is case-sensitive on purpose: lowercase "render" is the
    // everyday verb ("render the dashboard"), not the hosting platform.
    { re: /\bRender\b/, canonical: "Render" },
    { re: /railway\b/i, canonical: "Railway" },
    { re: /\beas\b|expo application services/i, canonical: "EAS" },
    { re: /\baws\b|amazon web services/i, canonical: "AWS" },
    { re: /google cloud(?! speech)|gcp\b/i, canonical: "Google Cloud" },
    { re: /cloudflare\b/i, canonical: "Cloudflare" },
    { re: /\bvps\b|cpanel|shared hosting/i, canonical: "VPS / cPanel shared hosting" },
    { re: /self-hosted/i, canonical: "Self-hosted" },
  ],
};

export type DetectedDecision = {
  key: TechDecisionKey;
  values: string[];
  sources: string[];
  /** Which doc kinds named each value — so a fix knows what to regenerate. */
  valueSources: Record<string, string[]>;
  conflict: boolean;
};

// Sync model components: a detected component agrees with the lock when
// the lock names that component ("Offline-first with outbox +
// last-write-wins" names all three).
const SYNC_TOKENS: Record<string, string> = {
  "Offline-first": "offline-first",
  "Outbox queue": "outbox",
  "Last-write-wins": "last-write-wins",
  "Field-level merge": "field-level",
  CRDT: "crdt",
  "Online-only": "online",
};

const ENGINE_OF_VALUE = (value: string): string | null => {
  const lower = value.toLowerCase();
  if (/supabase|postgres/.test(lower)) return "PostgreSQL";
  if (/firestore/.test(lower)) return "Firestore";
  if (/dynamodb|dynamo/.test(lower)) return "DynamoDB";
  if (/mongodb|mongo/.test(lower)) return "MongoDB";
  if (/sqlite/.test(lower)) return "SQLite";
  if (/mysql/.test(lower)) return "MySQL";
  return null;
};

/**
 * Does a detected value agree with the locked decision? Same thing under
 * another label counts as agreement, and so do complementary layers —
 * SQLite is the local half of a local-first database, Node.js + Express
 * is the API runtime in front of a backend platform, and "Cloud STT/TTS"
 * without a named provider is the same mode as the Google Cloud one.
 * This is the one shared rule: the Decisions panel and the consistency
 * audit both use it, so they can never disagree about what counts.
 */
export function valueAgreesWithLock(
  key: TechDecisionKey,
  value: string,
  locked: string
): boolean {
  const lock = locked.toLowerCase();
  const has = (token: string) => lock.includes(token);
  switch (key) {
    case "database": {
      // SQLite is only a local layer when it is described as one (the caller
      // skips those mentions); a bare "SQLite" claim as the database agrees
      // only with a SQLite lock.
      return ENGINE_OF_VALUE(value) === ENGINE_OF_VALUE(locked);
    }
    case "frontend": {
      // Bare "React" is the framework underneath React Native and Next.js.
      if (value === "React") return has("react");
      if (value === "React Native + Expo")
        return has("react native") || has("expo");
      if (value === "Next.js") return has("next");
      return has(value.toLowerCase());
    }
    case "backend": {
      if (value === "Node.js + Express")
        return (
          has("node") ||
          has("express") ||
          has("supabase") ||
          has("firebase")
        );
      if (value === "Next.js route handlers") return has("next");
      return has(value.toLowerCase());
    }
    case "auth": {
      if (value === "JWT") return has("jwt");
      if (value.startsWith("Email")) return has("email");
      if (value === "Google OAuth") return has("google");
      if (value === "Magic link") return has("magic");
      return false;
    }
    case "speech": {
      if (value === "On-device STT/TTS" || value === "Whisper (on-device)")
        return (
          has("on-device") || has("on device") || has("local") || has("whisper")
        );
      // Both cloud variants agree with any cloud lock.
      return has("cloud");
    }
    case "sync": {
      const token = SYNC_TOKENS[value];
      return token ? has(token) : false;
    }
    case "hosting": {
      return has(value.toLowerCase());
    }
  }
}

// [keep, drop] — the same thing under two labels; the drop is noise.
// Applied to the pooled values before the conflict is computed.
const ALIAS_DROPS: Partial<Record<TechDecisionKey, [string, string][]>> = {
  database: [["Supabase (PostgreSQL)", "PostgreSQL"]],
  frontend: [["React Native + Expo", "React"]],
  speech: [
    ["Cloud STT/TTS (Google Cloud)", "Cloud STT/TTS (unspecified provider)"],
  ],
};

// --- Dismissed mentions ---------------------------------------------------
// A doc that names a non-locked technology only to reject it or compare it is
// not claiming it as the stack (2026-12-24: 15 audit issues on Duka were
// Node.js+Express / Flutter / MongoDB mentions inside "rejected alternative"
// sentences and sections). These helpers tell a claim from a dismissal.

/** Headings that open a rejected/comparison section. */
const REJECTED_SECTION_HEADING =
  /^#{1,6}\s+.*\b(rejected|alternatives?|not\s+used|considered|comparison|ruled\s+out|excluded)\b/i;

/** Lines that open with a dismissal label ("Rejected: …", "Alternatives: …"). */
const DISMISSIVE_LINE =
  /^\s*(?:[-*+]\s*)?(?:\*\*|__)?(?:rejected(?:\s+alternatives?)?|not\s+used|not\s+needed|not\s+chosen|ruled\s+out|excluded|alternatives?(?:\s+considered)?|considered\s+alternatives?|compared\s+(?:to|with)|comparison)\b/i;

/** Per-document flags: which lines sit inside a rejected/comparison section. */
function rejectedLineFlags(content: string): boolean[] {
  const lines = content.split("\n");
  const flags: boolean[] = new Array(lines.length).fill(false);
  let level = 0;
  for (let i = 0; i < lines.length; i++) {
    const heading = lines[i].match(/^(#{1,6})\s+/);
    if (heading) {
      const l = heading[1].length;
      if (level && l <= level) level = 0;
      if (!level && REJECTED_SECTION_HEADING.test(lines[i])) level = l;
    }
    if (level > 0 || DISMISSIVE_LINE.test(lines[i])) flags[i] = true;
  }
  return flags;
}

/** The clause around a mention (split on ; | and sentence ends) so a negation excuses only its own clause. */
function clauseAround(line: string, at: number, len: number): { before: string; after: string } {
  const seps = [";", "|", ". "];
  let start = 0;
  for (const sep of seps) {
    const i = line.lastIndexOf(sep, Math.max(0, at - 1));
    if (i !== -1) start = Math.max(start, i + sep.length);
  }
  let end = line.length;
  for (const sep of seps) {
    const i = line.indexOf(sep, at + len);
    if (i !== -1) end = Math.min(end, i);
  }
  return { before: line.slice(start, at), after: line.slice(at + len, end) };
}

const BEFORE_DISMISSAL =
  /(?:^|[^A-Za-z0-9])(?:(?:not|no|never|without|avoid(?:ing)?|skip(?:ping)?|drop(?:ping)?|reject(?:ed|ing)?|no\s+need\s+for|do(?:es)?\s+not\s+(?:use|need|require|include|support)|don'?t\s+(?:use|need|require|include|support)|doesn'?t\s+(?:use|need|require|include|support)|will\s+not\s+(?:use|need|require)|won'?t\s+(?:use|need|require)|instead\s+of|rather\s+than|versus|vs\.?|compared\s+(?:to|with)|alternative\s+to|other\s+than|unlike|no\s+longer|(?:chosen|preferred?|selected|picked|used?)\s+over)\s+(?:(?:a|an|any|separate|additional|extra)\s+)?|(?:not\s+needed|rejected)\s*:?\s*)$/i;

const AFTER_DISMISSAL =
  /^\s*(?:[^\w\s]+\s*)*(?:(?:is|are|was|were|will\s+be|would\s+be)\s+)?(?:[\w.+/#-]+\s+){0,4}(?:[^\w\s]+\s*)*(?:(?:is|are|was|were|would\s+be|will\s+be)\s+)?(?:not\s+(?:used|needed|required|chosen|recommended|supported|included|available|present|a\s+(?:feature|requirement|choice)|part\s+of)|unnecessary|overkill|rejected|ruled\s+out|excluded|no\s+longer\s+used|an?\s+(?:rejected\s+)?(?:alternative|option)\b|vs\.?\b|versus\b)/i;

/** True when the mention at `at` is dismissed/negated in its own clause. */
export function mentionIsDismissed(line: string, at: number, len: number): boolean {
  const { before, after } = clauseAround(line, at, len);
  if (BEFORE_DISMISSAL.test(before)) return true;
  if (AFTER_DISMISSAL.test(after)) return true;
  // N/A / none verdicts ("Speech-to-text: N/A", "On-device STT: none") — the
  // clause around the mention states no feature.
  if (
    /^\s*[^.;|]{0,30}?\b(?:n\/a|none|not\s+applicable)\b\s*(?:$|[.;|—)–-])/i.test(
      after
    )
  ) {
    return true;
  }
  // A list of rejected technologies ("Flutter, Node.js + Express, and MongoDB
  // were rejected") — only when nothing before the mention proposes it.
  if (
    /\b(?:were|are)\s+(?:rejected|ruled\s+out|excluded|not\s+used|not\s+needed)\b/i.test(after) &&
    !/\b(?:use|uses|using|choose|chose|chosen|adopt(?:ed)?|build|built)\b/i.test(before)
  ) {
    return true;
  }
  return false;
}

/**
 * SQLite next to the locked cloud database is the on-device/local cache of an
 * offline-first design — legitimate (PostgreSQL via Supabase + SQLite local
 * cache). Only SQLite claimed as the primary/cloud database is a real
 * database claim (2026-12-24: audit false positives).
 */
export function isLocalSqliteLayerMention(
  line: string,
  at: number,
  len: number
): boolean {
  const nearBefore = line.slice(Math.max(0, at - 40), at);
  const nearAfter = line.slice(at + len, at + len + 60);
  const near = `${nearBefore} ${nearAfter}`;
  const localCue =
    /\b(?:local|on-device|on device|device|cache|cached|client[- ]side|embedded|offline|locally|mobile\s+store)\b/i.test(
      near
    );
  const databaseCue = /\b(?:database|db|datastore|store)\b/i.test(near);
  const primaryCue =
    /\b(?:primary|main|production|authoritative|source\s+of\s+truth|only|cloud)\b/i.test(
      near
    );
  // Explicitly the primary/cloud database — count it as a real claim.
  if (primaryCue && databaseCue && !localCue) return false;
  return localCue;
}

/**
 * Technology mentions in a document that are real claims (not inside a
 * "Rejected alternatives" section, a dismissal label, a negation or a
 * comparison). Shared by the consistency audit so its engine checks and the
 * decision detector excuse exactly the same lines.
 */
export function techMentionsIn(
  content: string,
  patterns: { re: RegExp; canonical: string }[]
): Set<string> {
  const found = new Set<string>();
  if (!content) return found;
  const rejectedLines = rejectedLineFlags(content);
  for (const p of patterns) {
    const re = new RegExp(
      p.re.source,
      p.re.flags.includes("g") ? p.re.flags : p.re.flags + "g"
    );
    for (const m of content.matchAll(re)) {
      const at = m.index ?? 0;
      const start = content.lastIndexOf("\n", at - 1) + 1;
      const end = content.indexOf("\n", at);
      const line = content.slice(start, end === -1 ? undefined : end);
      const lineIndex = (content.slice(0, start).match(/\n/g) ?? []).length;
      if (rejectedLines[lineIndex]) continue;
      if (mentionIsDismissed(line, at - start, m[0].length)) continue;
      if (
        p.canonical === "SQLite" &&
        isLocalSqliteLayerMention(line, at - start, m[0].length)
      ) {
        continue;
      }
      found.add(p.canonical);
      break;
    }
  }
  return found;
}

/**
 * Scan doc contents for what each one claims. Returns one entry per key
 * that appears anywhere.
 *
 * `conflict` means a doc disagrees with the LOCKED decision when a lock is
 * passed in, and "the docs disagree with each other" when it isn't. The
 * old rule (more than one value mentioned) cried wolf on every layered
 * architecture: SQLite + PostgreSQL is one local-first design, not a
 * disagreement, and neither is "React Native" mentioned alongside "React".
 *
 * Mentions that are explicitly dismissed are never stack claims: lines in a
 * "Rejected alternatives" / "Alternatives considered" section, dismissal
 * labels ("Rejected: …"), negations ("no MongoDB", "Node.js + Express is not
 * needed") and comparisons ("Flutter vs React Native", "instead of Flutter").
 */
export function detectDecisions(
  docs: { kind: string; content: string }[],
  locked?: TechDecisions
): DetectedDecision[] {
  const found = new Map<
    TechDecisionKey,
    {
      values: Set<string>;
      sources: Set<string>;
      valueSources: Map<string, Set<string>>;
    }
  >();
  for (const doc of docs) {
    if (!doc.content) continue;
    const rejectedLines = rejectedLineFlags(doc.content);
    for (const def of TECH_DECISION_DEFS) {
      const lockedValue = locked?.[def.key]?.trim();
      // "Google Cloud" as a speech provider is not a hosting claim:
      // drop it from any line that is about STT/TTS/speech before the
      // hosting patterns run. A genuine hosting mention ("deployed on
      // Google Cloud") sits on a line with no speech words and survives.
      const content =
        def.key === "hosting"
          ? doc.content
              .split("\n")
              .map((line) =>
                /stt|tts|speech/i.test(line)
                  ? line.replace(/google cloud/gi, " ")
                  : line
              )
              .join("\n")
          : doc.content;
      for (const pattern of DETECTION_PATTERNS[def.key]) {
        // A disagreeing value is also not counted when its own line names the
        // locked value (override note). Rejected/negated mentions are excused
        // for every lock state by rejectedLineFlags + mentionIsDismissed.
        const agrees = lockedValue
          ? valueAgreesWithLock(def.key, pattern.canonical, lockedValue)
          : null;
        const re = new RegExp(
          pattern.re.source,
          pattern.re.flags.includes("g")
            ? pattern.re.flags
            : pattern.re.flags + "g"
        );
        let matched = false;
        for (const m of content.matchAll(re)) {
          const at = m.index ?? 0;
          const start = content.lastIndexOf("\n", at - 1) + 1;
          const end = content.indexOf("\n", at);
          const line = content.slice(start, end === -1 ? undefined : end);
          // A mention inside a "Rejected alternatives" section / a dismissal
          // label / a negated or comparison sentence is not a stack claim
          // (whatever the lock says).
          const lineIndex = (content.slice(0, start).match(/\n/g) ?? []).length;
          if (rejectedLines[lineIndex]) continue;
          if (mentionIsDismissed(line, at - start, m[0].length)) continue;
          if (
            def.key === "database" &&
            pattern.canonical === "SQLite" &&
            isLocalSqliteLayerMention(line, at - start, m[0].length)
          ) {
            continue;
          }
          if (agrees === false) {
            // A disagreeing value is not counted when its own line also names
            // the locked value — that line is an override note ("the design
            // says Firebase but the LOCKED stack mandates Supabase"), not a
            // claim that the alternative IS the stack.
            const overridden = DETECTION_PATTERNS[def.key].some(
              (p) =>
                p.canonical !== pattern.canonical &&
                lockedValue &&
                valueAgreesWithLock(def.key, p.canonical, lockedValue) &&
                p.re.test(line)
            );
            // Quoted design-label text is not a stack claim either: the
            // docgen prompt tells the AI to note "the design label still says
            // the old provider" — a line doing that names the old provider
            // only to record what the screen shows.
            const quotedLabel = /design label/i.test(line);
            if (overridden || quotedLabel) continue;
          }
          matched = true;
          break;
        }
        if (matched) {
          let entry = found.get(def.key);
          if (!entry) {
            entry = {
              values: new Set(),
              sources: new Set(),
              valueSources: new Map(),
            };
            found.set(def.key, entry);
          }
          entry.values.add(pattern.canonical);
          entry.sources.add(doc.kind);
          const kinds = entry.valueSources.get(pattern.canonical) ?? new Set<string>();
          kinds.add(doc.kind);
          entry.valueSources.set(pattern.canonical, kinds);
        }
      }
    }
  }
  return TECH_DECISION_DEFS.filter((d) => found.has(d.key)).map((d) => {
    const entry = found.get(d.key)!;
    const values = new Set(entry.values);
    for (const [keep, drop] of ALIAS_DROPS[d.key] ?? []) {
      if (values.has(keep)) values.delete(drop);
    }
    const valueList = [...values];
    const lockedValue = locked?.[d.key]?.trim();
    const conflict = lockedValue
      ? valueList.some((v) => !valueAgreesWithLock(d.key, v, lockedValue))
      : values.size > 1;
    const valueSources: Record<string, string[]> = {};
    for (const [value, kinds] of entry.valueSources) {
      if (values.has(value)) valueSources[value] = [...kinds];
    }
    return {
      key: d.key,
      values: valueList,
      sources: [...entry.sources],
      valueSources,
      conflict,
    };
  });
}

export type LockViolation = {
  key: TechDecisionKey;
  label: string;
  value: string;
  locked: string;
};

/**
 * Values in `content` that disagree with the locked decisions — the exact
 * check the pre-save repair guard runs on a regenerated document (2026-12-24:
 * a regenerated FOLDER_STRUCTURE still named Render vs locked EAS and
 * On-device STT vs speech None).
 */
export function detectLockViolations(
  content: string,
  locked: TechDecisions
): LockViolation[] {
  const out: LockViolation[] = [];
  const seen = new Set<string>();
  const detected = detectDecisions(
    [{ kind: "REPAIR_CANDIDATE", content }],
    locked
  );
  for (const det of detected) {
    const lockedValue = locked[det.key]?.trim();
    if (!lockedValue) continue;
    const label =
      TECH_DECISION_DEFS.find((d) => d.key === det.key)?.label ?? det.key;
    for (const value of det.values) {
      if (valueAgreesWithLock(det.key, value, lockedValue)) continue;
      const id = `${det.key}|${value}`;
      if (seen.has(id)) continue;
      seen.add(id);
      out.push({ key: det.key, label, value, locked: lockedValue });
    }
  }
  return out;
}

// --- DECISIONS.md: rendered deterministically, never by the AI -----------

/** Render DECISIONS.md from the locked record + stack lock. Pure. */
export function buildDecisionsDocContent(opts: {
  projectName: string;
  ideaTitle: string;
  decisions: TechDecisions;
  stackLock: string | null | undefined;
  detected: DetectedDecision[];
}): string {
  const { projectName, ideaTitle, decisions, stackLock, detected } = opts;
  const rows = TECH_DECISION_DEFS.map((d) => {
    const value = decisions[d.key]?.trim();
    const det = detected.find((x) => x.key === d.key);
    const status = value
      ? "Locked"
      : det?.conflict
        ? `UNDECIDED — docs disagree (${det.values.join(" vs ")})`
        : "Undecided";
    return `| ${d.label} | ${value ?? "—"} | ${status} |`;
  });

  const open = TECH_DECISION_DEFS.filter((d) => !decisions[d.key]?.trim()).map(
    (d) => `- [ ] ${d.label}: ${d.hint}`
  );

  return `# Technical Decisions Log

Project: ${projectName} — Idea: ${ideaTitle}

Decisions in this file are the single source of truth. Every document in this pack must match them. When a decision changes, regenerate the affected documents so the pack never contradicts itself.

## Locked decisions

| Decision | Value | Status |
| --- | --- | --- |
${rows.join("\n")}

${
  stackLock?.trim()
    ? `## Canonical tech stack\n\n\`\`\`\n${stackLock.trim()}\n\`\`\`\n`
    : ""
}## Open questions

Decide these before building. Undecided items are the ones most likely to produce contradictions across documents.

${open.length > 0 ? open.join("\n") : "None — every decision is locked."}

## How decisions change

1. Change the value in the project's Locked Decisions panel.
2. Regenerate the affected documents (or run Align).
3. This file re-renders automatically from the locked record — never edit it by hand.
`;
}

/**
 * Decisions derived from the platform + brief text. Used on brief save to
 * lock the stack automatically (the user can still override any value in the
 * Locked Decisions panel — mergeDecisions never overwrites a user lock).
 */
export function deriveDecisions(
  platform: AppPlatform | null,
  text?: string | null
): TechDecisions {
  if (!platform) return {};
  const t = String(text ?? "").toLowerCase();
  const offline = /\boffline\b|local-first|no internet|airplane|works without/.test(t);
  const voice =
    /\bvoice\b|speech|dictat|microphone|whisper|talk to|\bspeak\b|\bstt\b|\btts\b/.test(t);
  const base: TechDecisions =
    platform === "mobile"
      ? {
          database: "PostgreSQL",
          frontend: "React Native + Expo",
          backend: "Supabase",
          auth: "Supabase Auth (email + password)",
          hosting: "EAS",
          sync: offline
            ? "Offline-first with outbox + last-write-wins"
            : "Online-only, no offline queue",
        }
      : {
          database: "PostgreSQL",
          frontend: "Next.js",
          backend: "Next.js route handlers + Supabase",
          auth: "Supabase Auth (email + password)",
          hosting: "Vercel",
          sync: offline
            ? "Offline-first with outbox + last-write-wins"
            : "Online-only, no offline queue",
        };
  // Only voice apps get a cloud/on-device choice; every other app locks the
  // decision as N/A so the pack reaches 7/7 and no doc invents a speech stack.
  base.speech = voice
    ? offline
      ? "On-device STT/TTS"
      : "Cloud STT/TTS (Google Cloud)"
    : NO_VOICE_DECISION;
  return base;
}

/**
 * Fill only undecided keys: a value the user already locked always wins, so
 * auto-locking never overwrites a manual choice.
 */
export function mergeDecisions(
  existing: TechDecisions,
  derived: TechDecisions
): TechDecisions {
  const out: TechDecisions = {};
  for (const def of TECH_DECISION_DEFS) {
    const ex = existing[def.key]?.trim();
    const de = derived[def.key]?.trim();
    const value = ex || de;
    if (value) out[def.key] = value;
  }
  return out;
}

export type ProjectRepairInput = {
  /** Project.platform as stored. */
  platform: string | null | undefined;
  /** StitchPrompt.platform / promptText — what the design was built for. */
  promptPlatform?: string | null;
  promptText?: string | null;
  /** Idea + Refined Brief text (title, pitch, features, audience, brief doc). */
  briefText?: string | null;
  stackLock?: string | null;
  techDecisions?: string | null;
  /** Imported existing app: repo truth wins, never fill new-app defaults. */
  imported?: boolean;
};

export type ProjectRepairPlan = {
  platform: AppPlatform | null;
  /** Final decisions (existing user locks always win). */
  decisions: TechDecisions;
  decisionsJson: string | null;
  stackLock: string | null;
  changed: { platform: boolean; decisions: boolean; stackLock: boolean };
  platformSource: "prompt" | "brief" | "stack" | "repaired" | "keep" | "none";
};

/**
 * Repair plan for EXISTING projects opened on the Docs page (2026-12-24: Duka
 * Docs said "Web application" and 0/7 decisions locked). Pure — the DB wrapper
 * is lib/project-repair.ts.
 *  - Platform: repaired via repairPlatform (null → derived; wrong "web" while
 *    the design/brief/locked stack is native → mobile).
 *  - Decisions: missing keys are filled from deriveDecisions(platform,
 *    briefText) — the exact path brief save uses — and an existing user lock is
 *    always kept verbatim. Projects auto-locked at 6/7 before speech became a
 *    derived key (Duka) get the missing speech lock ("None — no voice feature").
 *  - Stack lock: filled from the platform only when it was empty.
 */
export function computeProjectRepair(input: ProjectRepairInput): ProjectRepairPlan {
  const existing = parseTechDecisions(input.techDecisions);
  const repaired = repairPlatform({
    current: input.platform,
    promptPlatform: input.promptPlatform,
    promptText: input.promptText,
    briefText: input.briefText,
    stackLock: input.stackLock,
    frontend: existing.frontend,
  });
  const platform = repaired.platform;
  const decisions = input.imported ? existing : mergeDecisions(existing, deriveDecisions(platform, input.briefText));
  const decisionsJson =
    Object.keys(decisions).length > 0 ? JSON.stringify(decisions) : null;

  // Canonical 7 keys only, always in the canonical set:
  // database/frontend/backend/auth/speech/sync/hosting. Filled/missing values
  // count as a change, AND a stored object with unknown keys (payments/email)
  // or blank/non-canonical keys is rewritten to the canonical set — extras
  // never replace speech/sync/hosting and are dropped.
  const valuesDiffer = TECH_DECISION_DEFS.some(
    (d) => (decisions[d.key]?.trim() ?? "") !== (existing[d.key]?.trim() ?? "")
  );
  let rawDirty = false;
  if (input.techDecisions?.trim()) {
    try {
      const raw = JSON.parse(input.techDecisions) as unknown;
      if (raw && typeof raw === "object" && !Array.isArray(raw)) {
        rawDirty = Object.keys(raw as Record<string, unknown>).some(
          (k) => !(k in existing)
        );
      } else {
        rawDirty = true;
      }
    } catch {
      rawDirty = true;
    }
  }
  const decisionsChanged = valuesDiffer || rawDirty;
  const currentStack = input.stackLock?.trim() ?? "";
  const stackLock = currentStack || (platform ? deriveStackLock(platform) : null);
  return {
    platform,
    decisions,
    decisionsJson,
    stackLock,
    changed: {
      platform: repaired.changed,
      decisions: decisionsChanged,
      stackLock: !currentStack && !!stackLock,
    },
    platformSource: repaired.source,
  };
}
