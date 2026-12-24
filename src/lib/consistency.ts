/**
 * Deterministic doc-consistency check. No AI calls: it extracts tables,
 * endpoints, and technology claims from the generated markdown and reports
 * where documents disagree with each other or with the locked decisions.
 *
 * Runs on demand (Docs page, Export preview, zip README). Informational —
 * it never blocks a download — but a pack with open contradictions must not
 * claim to be complete.
 */

import {
  DOC_KINDS,
  applicableKinds,
  type IdeaLike,
} from "./constants.ts";
import {
  parseTechDecisions,
  detectDecisions,
  valueAgreesWithLock,
  ENGINE_TO_CANONICAL,
  techMentionsIn,
  type TechDecisionKey,
  type TechDecisions,
} from "./decisions.ts";

export type ConsistencyViolation = {
  key: TechDecisionKey;
  locked: string;
  /** Values the document names that disagree with the locked decision. */
  values: string[];
};

export type ConsistencyIssue = {
  type: "database" | "endpoints" | "tables" | "lock" | "missing";
  severity: "blocking" | "gap";
  message: string;
  docs: string[];
  /** Lock issues carry the offending values so repair prompts can forbid them. */
  violation?: ConsistencyViolation;
};

export type ConsistencyReport = {
  issues: ConsistencyIssue[];
  missingKinds: string[];
  checkedKinds: string[];
  ok: boolean;
};

function enginesIn(content: string): Set<string> {
  // Rejected alternatives / comparisons ("MongoDB was rejected", "unlike
  // Flutter", a "Rejected alternatives" list) are not database claims — same
  // dismissal rule as the decision detector.
  return techMentionsIn(content, ENGINE_TO_CANONICAL);
}

function normalizeTableName(name: string): string {
  // Singularize so "users" vs "user" and "calendar_events" vs
  // "calendar_event" compare equal; both sides are normalized the same way.
  const lower = name.toLowerCase().replace(/\s+/g, "_");
  return lower.endsWith("s") && !lower.endsWith("ss") && lower.length > 3
    ? lower.slice(0, -1)
    : lower;
}

const TABLE_NAME_JUNK = new Set(["sql", "example", "table", "schema"]);

function tablesIn(content: string, kind: string): Set<string> {
  const tables = new Set<string>();
  const createTable = /CREATE TABLE\s+["`]?([A-Za-z_][A-Za-z0-9_]*)/gi;
  let m: RegExpExecArray | null;
  while ((m = createTable.exec(content)) !== null) {
    const name = normalizeTableName(m[1]);
    if (!TABLE_NAME_JUNK.has(name)) tables.add(name);
  }
  // Headings like "### Users Table" — only single identifier-like names.
  const headingTable = /^#{2,4}\s+([A-Za-z_][A-Za-z0-9_]*)\s+Table\b/gim;
  while ((m = headingTable.exec(content)) !== null) {
    const name = normalizeTableName(m[1]);
    if (!TABLE_NAME_JUNK.has(name)) tables.add(name);
  }
  if (kind === "MASTER_PROMPT") {
    // Tables list: backticked snake_case identifiers in a "Tables:" block.
    const block = content.match(/Tables:[\s\S]{0,800}/i)?.[0] ?? "";
    const ticked = /`([a-z][a-z0-9_]+)`/g;
    while ((m = ticked.exec(block)) !== null) {
      const name = normalizeTableName(m[1]);
      if (!TABLE_NAME_JUNK.has(name)) tables.add(name);
    }
  }
  return tables;
}

const METHOD_PATH = /\b(GET|POST|PUT|PATCH|DELETE)\s+(\/[A-Za-z0-9_\-{}:./]+)/g;

function resourcesIn(content: string): Set<string> {
  const resources = new Set<string>();
  let m: RegExpExecArray | null;
  while ((m = METHOD_PATH.exec(content)) !== null) {
    const first = m[2].split("/").filter(Boolean)[0];
    if (first) resources.add(first.toLowerCase().replace(/[{:}].*$/, ""));
  }
  return resources;
}

function canonicalEngine(value: string): string | null {
  const lower = value.toLowerCase();
  for (const p of ENGINE_TO_CANONICAL) {
    if (p.re.test(lower)) return p.canonical;
  }
  return null;
}

export function checkConsistency(opts: {
  docs: { kind: string; content: string }[];
  idea: IdeaLike;
  techDecisionsRaw?: string | null;
}): ConsistencyReport {
  const { docs, idea, techDecisionsRaw } = opts;
  const byKind = new Map(docs.map((d) => [d.kind, d.content ?? ""]));
  const issues: ConsistencyIssue[] = [];

  // --- Missing kinds -----------------------------------------------------
  const required = applicableKinds(idea).map((d) => d.kind);
  const missingKinds = required.filter((k) => !byKind.get(k)?.trim());
  for (const kind of missingKinds) {
    const label = DOC_KINDS.find((d) => d.kind === kind)?.label ?? `${kind}.md`;
    issues.push({
      type: "missing",
      severity: "gap",
      message: `Missing document: ${label} — generate it so the pack is complete.`,
      docs: [],
    });
  }

  // --- Database agreement -------------------------------------------------
  // A conflict means the documents DISAGREE with each other — different docs
  // naming different engines. One doc naming a layered set (SQLite on the
  // device + PostgreSQL in the cloud, via Supabase) is a single architecture,
  // not a contradiction, as long as every doc names the same layers. The old
  // rule flagged any doc naming more than one engine, which false-positived
  // on every local-first design.
  const engineDocs = ["TECHNICAL_SPEC", "BRD", "MASTER_PROMPT", "DATABASE_SCHEMA"];
  const perDocEngines = new Map<string, Set<string>>();
  for (const kind of engineDocs) {
    const content = byKind.get(kind);
    if (content?.trim()) perDocEngines.set(kind, enginesIn(content));
  }
  const setsBySignature = new Map<string, string[]>();
  for (const [kind, set] of perDocEngines) {
    if (set.size === 0) continue;
    const sig = [...set].sort().join(" + ");
    const kinds = setsBySignature.get(sig) ?? [];
    kinds.push(kind);
    setsBySignature.set(sig, kinds);
  }
  if (setsBySignature.size > 1) {
    const parts = [...setsBySignature.entries()].map(
      ([sig, kinds]) =>
        `${kinds.join(", ")} ${kinds.length === 1 ? "says" : "say"} ${sig}`
    );
    issues.push({
      type: "database",
      severity: "blocking",
      message: `Database differs across documents: ${parts.join("; ")}. Lock one database in Locked Decisions, then regenerate the disagreeing docs.`,
      docs: [...perDocEngines.keys()],
    });
  }

  // --- Locked-decision agreement ------------------------------------------
  // The audit and the Decisions panel share one rule for what counts as a
  // disagreement (valueAgreesWithLock in decisions.ts): a detected value
  // that names the locked decision, an alias of it, or a complementary
  // layer does not flag. A doc naming ONLY a value that disagrees with
  // the lock flags. The docs that name the stack — technical spec, folder
  // structure, rules, master prompt, architecture, build guide — are
  // checked for every locked key, so a stale doc cannot hide behind a
  // key the audit used to ignore (backend, hosting, speech).
  const locked: TechDecisions = parseTechDecisions(techDecisionsRaw);
  const STACK_DOCS = [
    "TECHNICAL_SPEC",
    "FOLDER_STRUCTURE",
    "RULES",
    "MASTER_PROMPT",
    "ARCHITECTURE",
    "BUILD_GUIDE",
  ];
  const LOCK_LABELS: Record<TechDecisionKey, string> = {
    database: "database",
    frontend: "frontend",
    backend: "backend",
    auth: "app auth",
    speech: "speech mode",
    sync: "sync model",
    hosting: "hosting / deploy",
  };
  for (const key of [
    "frontend",
    "backend",
    "hosting",
    "speech",
  ] as const satisfies TechDecisionKey[]) {
    const lockedValue = locked[key]?.trim();
    if (!lockedValue) continue;
    for (const kind of STACK_DOCS) {
      const content = byKind.get(kind);
      if (!content?.trim()) continue;
      const det = detectDecisions([{ kind, content }], locked).find(
        (d) => d.key === key
      );
      if (!det) continue;
      const bad = det.values.filter(
        (v) => !valueAgreesWithLock(key, v, lockedValue)
      );
      if (bad.length > 0) {
        issues.push({
          type: "lock",
          severity: "blocking",
          message: `${kind} names ${bad.join(", ")} but the locked ${LOCK_LABELS[key]} decision is ${lockedValue}. Regenerate it with the lock applied.`,
          docs: [kind],
          violation: { key, locked: lockedValue, values: bad },
        });
      }
    }
  }

  // Database lock over the remaining stack-naming docs: a doc naming an
  // engine outside the locked decision flags. SQLite named as the on-device /
  // local cache is filtered out by techMentionsIn (PostgreSQL + SQLite local
  // cache is a legit offline-first combo); SQLite claimed as the primary or
  // cloud database survives and flags.
  const lockedDatabase = locked.database?.trim() ?? "";
  const lockedEngine = lockedDatabase ? canonicalEngine(lockedDatabase) : null;
  if (lockedEngine) {
    for (const [kind, set] of perDocEngines) {
      if (set.size > 0 && !set.has(lockedEngine)) {
        issues.push({
          type: "lock",
          severity: "blocking",
          message: `${kind} names ${[...set].join(", ")} but the locked database decision is ${lockedDatabase}. Regenerate it with the lock applied.`,
          docs: [kind],
          violation: {
            key: "database",
            locked: lockedDatabase,
            values: [...set],
          },
        });
      }
    }
    for (const kind of [
      "FOLDER_STRUCTURE",
      "RULES",
      "ARCHITECTURE",
      "BUILD_GUIDE",
    ]) {
      const content = byKind.get(kind);
      if (!content?.trim()) continue;
      const set = enginesIn(content);
      const foreign = [...set].filter((e) => e !== lockedEngine);
      if (foreign.length > 0) {
        issues.push({
          type: "lock",
          severity: "blocking",
          message: `${kind} names ${foreign.join(", ")} but the locked database decision is ${lockedDatabase}. Regenerate it with the lock applied.`,
          docs: [kind],
          violation: {
            key: "database",
            locked: lockedDatabase,
            values: foreign,
          },
        });
      }
    }
  }

  // --- Endpoint / resource agreement ---------------------------------------
  const apiSpec = byKind.get("API_SPEC");
  const master = byKind.get("MASTER_PROMPT");
  if (apiSpec?.trim() && master?.trim()) {
    const apiResources = resourcesIn(apiSpec);
    const masterResources = resourcesIn(master);
    const onlyInMaster = [...masterResources].filter((r) => !apiResources.has(r) && r !== "token");
    // /token is the auth endpoint — its absence from the master prompt
    // summary is fine, as is its presence in API_SPEC alone.
    const onlyInApi = [...apiResources].filter((r) => !masterResources.has(r) && r !== "token");
    for (const r of onlyInMaster) {
      issues.push({
        type: "endpoints",
        severity: "blocking",
        message: `/${r} endpoints appear in MASTER_PROMPT but have no definition in API_SPEC. Add them to API_SPEC or remove them from the master prompt.`,
        docs: ["MASTER_PROMPT", "API_SPEC"],
      });
    }
    // Info/gap notes: one grouped note instead of one issue per resource.
    // The master prompt summarises the API surface, so missing individual
    // paths are informational and never block or trigger a Fix regeneration
    // (2026-12-24: 7 endpoint info issues confused the audit + Fix button).
    if (onlyInApi.length > 0) {
      issues.push({
        type: "endpoints",
        severity: "gap",
        message: `Endpoints defined in API_SPEC but not mentioned in MASTER_PROMPT: ${onlyInApi
          .map((r) => `/${r}`)
          .join(", ")}. Informational — the master prompt summarises the API surface.`,
        docs: ["API_SPEC", "MASTER_PROMPT"],
      });
    }
  }

  // --- Table agreement ------------------------------------------------------
  const schemaTables = byKind.get("DATABASE_SCHEMA");
  const masterTables = byKind.get("MASTER_PROMPT");
  if (schemaTables?.trim() && masterTables?.trim()) {
    const inSchema = tablesIn(schemaTables, "DATABASE_SCHEMA");
    const inMaster = tablesIn(masterTables, "MASTER_PROMPT");
    if (inSchema.size > 0 && inMaster.size > 0) {
      const onlySchema = [...inSchema].filter((t) => !inMaster.has(t));
      const onlyMaster = [...inMaster].filter((t) => !inSchema.has(t));
      if (onlySchema.length > 0 || onlyMaster.length > 0) {
        const parts: string[] = [];
        if (onlySchema.length > 0)
          parts.push(`only in DATABASE_SCHEMA: ${onlySchema.join(", ")}`);
        if (onlyMaster.length > 0)
          parts.push(`only in MASTER_PROMPT: ${onlyMaster.join(", ")}`);
        issues.push({
          type: "tables",
          severity: "blocking",
          message: `Table names differ between documents (${parts.join("; ")}). The schema and the master prompt must name the same tables with the same relationships.`,
          docs: ["DATABASE_SCHEMA", "MASTER_PROMPT"],
        });
      }
    }
  }

  // A candidate document must not introduce a new blocking audit error vs
  // the current docs; the lock/agreement checks above report the rest.
  return {
    issues,
    missingKinds,
    checkedKinds: docs.map((d) => d.kind),
    ok: issues.length === 0,
  };
}
