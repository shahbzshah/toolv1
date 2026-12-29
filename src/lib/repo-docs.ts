/**
 * Reverse documentation for imported repos (BUILD-PLAN-CLINE-REPO-IMPORT Task 4).
 *
 * Pure: turns the stored import brief + the repo's own docs into prompt
 * context, the reverse-engineered marker, stack/decision derivation and a
 * facts-only gap analysis. Nothing here invents a missing fact.
 */
import { DOC_KINDS } from "./constants.ts";
import { briefToPrompt, type RepoBrief } from "./repo-analysis.ts";

export function isoDate(value: Date | string = new Date()): string {
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? new Date().toISOString().slice(0, 10) : d.toISOString().slice(0, 10);
}

/** The line every reverse-engineered doc must open with. */
export function reverseMarker(repoFullName: string, date: Date | string = new Date()): string {
  return `> **Reverse-engineered from existing repo ${repoFullName} on ${isoDate(date)} — verify before trusting.**`;
}

export function hasReverseMarker(content: string): boolean {
  return /Reverse-engineered from existing repo/i.test(String(content ?? ""));
}

/** Prepend the marker once (idempotent — a regenerated doc keeps one marker). */
export function applyReverseMarker(content: string, marker: string): string {
  const body = String(content ?? "").trimStart();
  if (!marker || hasReverseMarker(body)) return body;
  return `${marker}\n\n${body}`;
}

/**
 * Prompt block for an imported project: the facts read from the repo, plus the
 * rules that keep a generated doc honest about an app that already exists.
 */
export function repoDocsContext(brief: RepoBrief, marker: string): string {
  const facts = briefToPrompt(brief);
  return [
    `\n# Existing App — imported repo (docs are REVERSE-ENGINEERED)`,
    `This application ALREADY EXISTS in the repository below. Write documentation that describes what exists, derived from these facts. Never invent files, endpoints, tables, numbers or features that are not in this context. Where a fact is not known, write "Unknown — not found in the repo" instead of a guess.`,
    "",
    facts,
    "",
    `Every document MUST open with this exact line, as a blockquote:`,
    marker,
    "",
    `Treat the detected stack above as the locked stack. Do not recommend a different framework, database or language.`,
  ].join("\n");
}

/** Canonical stack line from the detected stack (empty when nothing detected). */
export function deriveStackLock(brief: RepoBrief | null | undefined): string {
  const stack = (brief?.stack ?? []).filter(Boolean);
  if (stack.length === 0) return "";
  return stack.slice(0, 8).join(" · ").slice(0, 300);
}

/**
 * Tech decisions that are actually detectable from the repo's dependencies.
 * Absent keys stay absent — an undetected choice is never filled with a guess.
 */
export function deriveTechDecisions(
  brief: RepoBrief | null | undefined
): Partial<Record<"frontend" | "backend" | "database" | "auth" | "speech" | "sync" | "hosting", string>> {
  const deps = new Set(
    (brief?.manifests ?? []).flatMap((m) => m.dependencies.map((d) => d.toLowerCase()))
  );
  const stack = new Set((brief?.stack ?? []).map((s) => s.toLowerCase()));
  const has = (...names: string[]) => names.some((n) => deps.has(n));
  const out: Partial<Record<"frontend" | "backend" | "database" | "auth" | "speech" | "sync" | "hosting", string>> = {};

  if (has("next")) out.frontend = "Next.js (React)";
  else if (has("react-native", "expo")) out.frontend = "React Native (Expo)";
  else if (has("react")) out.frontend = "React";
  else if (has("@angular/core")) out.frontend = "Angular";
  else if (has("vue", "nuxt")) out.frontend = "Vue";
  else if (has("svelte", "@sveltejs/kit")) out.frontend = "Svelte";
  else if (has("flutter") || stack.has("flutter")) out.frontend = "Flutter";
  else if (stack.has("blade") || has("laravel/framework")) out.frontend = "Blade (server-rendered)";
  else if (has("django")) out.frontend = "Django templates (server-rendered)";
  else if (has("rails")) out.frontend = "Rails views (server-rendered)";
  else if (stack.has("wordpress")) out.frontend = "WordPress theme";
  else if (stack.has("html")) out.frontend = "Plain HTML/CSS/JS";

  if (has("express")) out.backend = "Express (Node.js)";
  else if (has("@nestjs/core")) out.backend = "NestJS";
  else if (has("fastify")) out.backend = "Fastify";
  else if (has("django")) out.backend = "Django";
  else if (has("flask")) out.backend = "Flask";
  else if (has("fastapi")) out.backend = "FastAPI";
  else if (has("laravel/framework")) out.backend = "Laravel (PHP)";
  else if (has("rails")) out.backend = "Rails (Ruby)";
  else if ([...deps].some((d) => /^github\.com\/gin-gonic\/gin$/.test(d))) out.backend = "Gin (Go)";
  else if (has("next")) out.backend = "Next.js API routes (Node.js)";

  if (has("@prisma/client", "prisma")) {
    out.database = has("pg", "postgres") ? "PostgreSQL (Prisma)" : "Prisma";
  } else if (has("mongoose")) out.database = "MongoDB (Mongoose)";
  else if (has("better-sqlite3")) out.database = "SQLite";
  else if (has("pg", "postgres")) out.database = "PostgreSQL";
  else if (has("mysql2", "mysql")) out.database = "MySQL";
  else if (has("@supabase/supabase-js")) out.database = "Supabase (Postgres)";
  else if (stack.has("mysql") || stack.has("mariadb")) out.database = "MySQL / MariaDB";
  else if (stack.has("postgresql") || stack.has("postgres")) out.database = "PostgreSQL";
  else if (stack.has("sqlite")) out.database = "SQLite";
  else if (stack.has("mongodb")) out.database = "MongoDB";

  if (has("next-auth", "@auth/core")) out.auth = "NextAuth";
  else if (has("@supabase/supabase-js")) out.auth = "Supabase Auth";
  else if (has("firebase", "firebase-admin")) out.auth = "Firebase Auth";
  else if (has("passport")) out.auth = "Passport";
  else if (has("laravel/framework", "laravel/breeze", "laravel/fortify", "laravel/ui"))
    out.auth = "Email + password (session cookie)";
  else if (has("django")) out.auth = "Email + password (session cookie)";

  // Existing server-rendered apps: no invented speech/offline stack.
  const serverRendered = /server-rendered|WordPress|Plain HTML/.test(out.frontend ?? "");
  if (serverRendered) {
    out.speech = "None — no voice feature";
    out.sync = "Not used — server-rendered, always online";
  }
  return out;
}

const KIND_SET = new Set(DOC_KINDS.map((d) => d.kind));

/** Basename variants a repo might use for each canonical doc kind. */
const KIND_ALIASES: Record<string, string> = {
  TECH_SPEC: "TECHNICAL_SPEC",
  TECHNICAL: "TECHNICAL_SPEC",
  SPEC: "TECHNICAL_SPEC",
  API: "API_SPEC",
  API_DOCS: "API_SPEC",
  DB: "DATABASE_SCHEMA",
  SCHEMA: "DATABASE_SCHEMA",
  DB_SCHEMA: "DATABASE_SCHEMA",
  DATA_MODEL: "DATABASE_SCHEMA",
  DESIGN: "DESIGN_SYSTEM",
  UI_SPEC: "UI",
  FOLDERS: "FOLDER_STRUCTURE",
  FOLDER: "FOLDER_STRUCTURE",
  FILES: "FOLDER_STRUCTURE",
  PROMPT: "MASTER_PROMPT",
  GUIDE: "BUILD_GUIDE",
  STORIES: "USER_STORIES",
  BUSINESS_REQUIREMENTS: "BRD",
  REQUIREMENTS: "BRD",
  REFINED: "REFINED_BRIEF",
  BRIEF: "REFINED_BRIEF",
};

/** Map a repo markdown path (docs/PRD.md, docs/TECH_SPEC.md…) to a doc kind. */
export function mapRepoDocPathToKind(path: string): string | null {
  const base = String(path ?? "").split("/").pop() ?? "";
  if (!/\.md$/i.test(base)) return null;
  const raw = base.replace(/\.md$/i, "").toUpperCase().replace(/[\s.-]+/g, "_");
  if (KIND_SET.has(raw)) return raw;
  const alias = KIND_ALIASES[raw];
  if (alias && KIND_SET.has(alias)) return alias;
  // "PRD_v2" / "TASKS_PHASE1" style suffixes.
  for (const kind of KIND_SET) {
    if (raw === kind || raw.startsWith(`${kind}_`)) return kind;
  }
  for (const [key, kind] of Object.entries(KIND_ALIASES)) {
    if (raw.startsWith(`${key}_`)) return kind;
  }
  return null;
}

export type ImportedRepoDoc = { kind: string; path: string; content: string };

/**
 * Plan which repo docs become starting documents. Pure: the route saves them.
 * Content arrives already redacted; each doc gets the reverse marker. Two
 * paths mapping to the same kind → the longer document wins (the rest is
 * reported, never silently dropped).
 */
export function planRepoDocImport(
  files: Array<{ path: string; content: string }>,
  marker: string
): { docs: ImportedRepoDoc[]; unmapped: string[]; duplicates: string[] } {
  const byKind = new Map<string, Array<{ path: string; content: string }>>();
  const unmapped: string[] = [];
  for (const file of files) {
    const kind = mapRepoDocPathToKind(file.path);
    if (!kind) {
      unmapped.push(file.path);
      continue;
    }
    const content = applyReverseMarker(file.content, marker);
    if (!content.trim()) {
      unmapped.push(file.path);
      continue;
    }
    const list = byKind.get(kind) ?? [];
    list.push({ path: file.path, content });
    byKind.set(kind, list);
  }
  const docs: ImportedRepoDoc[] = [];
  const duplicates: string[] = [];
  for (const [kind, list] of byKind) {
    // The longest document wins; every other path for that kind is reported.
    const winner = [...list].sort((a, b) => b.content.length - a.content.length)[0];
    docs.push({ kind, path: winner.path, content: winner.content });
    for (const item of list) {
      if (item.path !== winner.path) duplicates.push(item.path);
    }
  }
  return { docs, unmapped, duplicates };
}

/**
 * Facts-only gap analysis drawn from the import brief. No estimated bugs, no
 * "outdated" claims — pinned versions are listed exactly as the repo pins them.
 */
export function gapAnalysisSection(brief: RepoBrief | null | undefined, date: Date | string = new Date()): string {
  if (!brief) return "";
  const lines: string[] = [];
  lines.push(`## Gap analysis — facts from the existing repo (${isoDate(date)})`);
  lines.push("");
  lines.push(`- Tests: ${brief.facts.hasTests ? "test files detected in the repo" : "no test files detected in the repo"}`);
  lines.push(`- CI: ${brief.facts.hasCi ? "CI workflow detected" : "no CI configuration detected"}`);
  lines.push(`- TODO / FIXME markers in the key files read: ${brief.facts.todoCount}`);
  lines.push(
    brief.facts.missingReadmeSections.length > 0
      ? `- README sections not found: ${brief.facts.missingReadmeSections.join(", ")}`
      : "- README sections: install / usage / configuration / license all present"
  );
  lines.push(
    brief.tasks
      ? `- Existing task list: ${brief.tasks.path} — ${brief.tasks.done}/${brief.tasks.total} checked`
      : "- Existing task list: none found (no TASKS.md at the root or in docs/)"
  );
  const pinned = (brief.manifests ?? []).flatMap((m) => m.pinned ?? []);
  if (pinned.length > 0) {
    lines.push(
      `- Dependency versions exactly as pinned in the repo (no latest-version comparison is made): ${pinned.slice(0, 24).join(", ")}`
    );
  } else if ((brief.manifests ?? []).some((m) => m.dependencies.length > 0)) {
    lines.push("- Dependency versions: the manifests list dependencies without pinned versions");
  }
  for (const note of brief.notes ?? []) lines.push(`- Note: ${note}`);
  return lines.join("\n");
}

/** Replace/append the gap section in a TASKS doc (idempotent across regenerations). */
export function appendGapSection(tasksContent: string, gapSection: string): string {
  if (!gapSection.trim()) return tasksContent;
  const heading = gapSection.split("\n")[0].replace(/\(.*\)\s*$/, "").trim();
  const body = String(tasksContent ?? "");
  const idx = body.indexOf(heading);
  const base = (idx >= 0 ? body.slice(0, idx) : body).trimEnd();
  return `${base}\n\n${gapSection.trim()}\n`;
}

/** Final content for a doc generated for an imported repo. */
export function finalizeImportedDocContent(args: {
  kind: string;
  content: string;
  marker: string;
  gapSection: string;
}): string {
  let out = applyReverseMarker(args.content, args.marker);
  if (args.kind === "TASKS" && args.gapSection) {
    out = appendGapSection(out, args.gapSection);
  }
  return out;
}

