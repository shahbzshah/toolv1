/**
 * Imported-repo analysis (BUILD-PLAN-CLINE-REPO-IMPORT Task 3).
 *
 * Pure: turns already-fetched repo pieces (tree, manifests, README, commits)
 * into a compact, honest brief — what the app IS, not what we wish it were.
 * Nothing here invents files or bugs: every field is derived from bytes that
 * were actually read, and every secret-looking value is redacted first.
 */
import { parseReportsProgress, parseTasksProgress } from "./build-progress.ts";

export type RepoTreeEntry = { path: string; type: "blob" | "tree"; size: number | null };

export type RepoBriefCommit = { message: string; date: string | null };

export type RepoBrief = {
  version: 1;
  repo: {
    fullName: string;
    description: string | null;
    defaultBranch: string;
    private: boolean;
    archived: boolean;
    pushedAt: string | null;
    htmlUrl: string;
  };
  analyzedAt: string;
  languages: Array<{ name: string; percent: number }>;
  stack: string[];
  packageManager: string | null;
  entryPoints: string[];
  folders: Array<{ path: string; files: number }>;
  fileCount: number;
  treeTruncated: boolean;
  docs: string[];
  keyFiles: string[];
  manifests: Array<{ path: string; dependencies: string[]; pinned?: string[] }>;
  tasks: { path: string; done: number; total: number } | null;
  reports: { path: string; entries: number } | null;
  commits: RepoBriefCommit[];
  facts: {
    hasCi: boolean;
    hasTests: boolean;
    todoCount: number;
    envExample: boolean;
    secretsFilePresent: boolean;
    readmeHeadings: string[];
    missingReadmeSections: string[];
  };
  truncated: boolean;
  notes: string[];
};

/** Key files worth reading at import time (all optional — missing is fine). */
export const KEY_FILE_PATHS = [
  "README.md",
  "readme.md",
  "package.json",
  "pubspec.yaml",
  "requirements.txt",
  "composer.json",
  "go.mod",
  "Cargo.toml",
  "TASKS.md",
  "docs/TASKS.md",
  "REPORTS.md",
  ".env.example",
] as const;

/** Never fetched: a real .env holds live secrets. Its existence is enough. */
export const SECRET_FILENAMES = [".env", ".env.local", ".env.production", ".env.development"] as const;

const IGNORED_DIRS = new Set(["node_modules", ".git", ".next", "dist", "build", "vendor", ".venv", "venv", "__pycache__"]);

export function parseTree(json: unknown): { entries: RepoTreeEntry[]; truncated: boolean } {
  const root = (json ?? {}) as { tree?: unknown; truncated?: unknown };
  const rows = Array.isArray(root.tree) ? root.tree : [];
  const entries: RepoTreeEntry[] = [];
  for (const raw of rows) {
    if (!raw || typeof raw !== "object") continue;
    const r = raw as Record<string, unknown>;
    const path = typeof r.path === "string" ? r.path.trim() : "";
    if (!path) continue;
    const type = r.type === "tree" ? "tree" : "blob";
    const size = typeof r.size === "number" && Number.isFinite(r.size) ? r.size : null;
    entries.push({ path, type, size });
  }
  return { entries, truncated: root.truncated === true };
}

/** Top-level folders with their file counts (skips vendored/build dirs). */
export function summarizeFolders(entries: RepoTreeEntry[], limit = 12): Array<{ path: string; files: number }> {
  const counts = new Map<string, number>();
  for (const e of entries) {
    if (e.type !== "blob") continue;
    const parts = e.path.split("/");
    const top = parts.length > 1 ? parts[0] : "(root)";
    if (IGNORED_DIRS.has(top)) continue;
    counts.set(top, (counts.get(top) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([path, files]) => ({ path, files }))
    .sort((a, b) => b.files - a.files || a.path.localeCompare(b.path))
    .slice(0, limit);
}

const ENTRY_POINT_PATTERNS = [
  /^(src\/)?index\.(ts|tsx|js|jsx|mjs)$/i,
  /^(src\/)?main\.(ts|tsx|js|jsx|py|dart|go|rs|kt|java)$/i,
  /^(src\/)?app\.(ts|tsx|js|jsx|py)$/i,
  /^app\/layout\.(tsx|jsx|ts|js)$/i,
  /^pages\/_app\.(tsx|jsx)$/i,
  /^(server|api)\/index\.(ts|js)$/i,
  /^lib\/main\.dart$/i,
  /^cmd\/[^/]+\/main\.go$/i,
  /^src\/main\.rs$/i,
  /^manage\.py$/i,
  /^artisan$/i,
];

/** Files that are plausibly the program's entry point. */
export function detectEntryPoints(entries: RepoTreeEntry[], limit = 6): string[] {
  const hits: string[] = [];
  for (const e of entries) {
    if (e.type !== "blob") continue;
    if (ENTRY_POINT_PATTERNS.some((re) => re.test(e.path))) hits.push(e.path);
    if (hits.length >= limit) break;
  }
  return hits;
}

/** Dependencies from one manifest file, tolerant of format (never throws). */
export function parseManifestEntries(path: string, text: string): Array<{ name: string; spec: string }> {
  const src = String(text ?? "");
  const out = new Map<string, string>();
  const add = (name: string, spec = "") => {
    const clean = String(name ?? "").trim().replace(/^["']|["']$/g, "");
    if (!clean || clean.length > 80) return;
    if (!out.has(clean)) out.set(clean, String(spec ?? "").trim().slice(0, 40));
  };
  try {
    if (/package\.json$/i.test(path)) {
      const json = JSON.parse(src) as {
        dependencies?: Record<string, string>;
        devDependencies?: Record<string, string>;
      };
      for (const [k, v] of Object.entries(json.dependencies ?? {})) add(k, String(v ?? ""));
      for (const [k, v] of Object.entries(json.devDependencies ?? {})) add(k, String(v ?? ""));
    } else if (/requirements.*\.txt$/i.test(path)) {
      for (const line of src.split(/\r?\n/)) {
        if (line.trim().startsWith("#")) continue;
        const m = line.match(/^\s*([A-Za-z0-9._-]+)\s*(.*)$/);
        if (m) add(m[1], m[2] ?? "");
      }
    } else if (/pubspec\.yaml$/i.test(path)) {
      let inDeps = false;
      for (const line of src.split(/\r?\n/)) {
        if (/^\s*(dependencies|dev_dependencies):\s*$/.test(line)) {
          inDeps = true;
          continue;
        }
        if (/^\S/.test(line)) {
          inDeps = false;
          continue;
        }
        if (!inDeps) continue;
        const m = line.match(/^\s{2}([A-Za-z0-9_]+):\s*(.*)$/);
        if (m) add(m[1], m[2] ?? "");
      }
    } else if (/composer\.json$/i.test(path)) {
      const json = JSON.parse(src) as {
        require?: Record<string, string>;
        "require-dev"?: Record<string, string>;
      };
      for (const [k, v] of Object.entries(json.require ?? {})) add(k, String(v ?? ""));
      for (const [k, v] of Object.entries(json["require-dev"] ?? {})) add(k, String(v ?? ""));
    } else if (/go\.mod$/i.test(path)) {
      const block = src.match(/require\s*\(([\s\S]*?)\)/);
      const lines = (block ? block[1] : src).split(/\r?\n/);
      for (const line of lines) {
        const m = line.trim().match(/^([a-z0-9.-]+\/[A-Za-z0-9._/-]+)\s+(v\S+)/);
        if (m) add(m[1], m[2]);
      }
    } else if (/Cargo\.toml$/i.test(path)) {
      let inDeps = false;
      for (const line of src.split(/\r?\n/)) {
        if (/^\s*\[(dev-)?dependencies\]\s*$/.test(line)) {
          inDeps = true;
          continue;
        }
        if (/^\s*\[/.test(line)) {
          inDeps = false;
          continue;
        }
        if (!inDeps) continue;
        const m = line.match(/^\s*([A-Za-z0-9_-]+)\s*=\s*(.*)$/);
        if (m) add(m[1], (m[2] ?? "").replace(/^["']|["']$/g, ""));
      }
    }
  } catch {
    // A malformed manifest is a fact about the repo, not a crash.
  }
  return [...out.entries()].slice(0, 80).map(([name, spec]) => ({ name, spec }));
}

/** Dependency names only (what the stack detector reads). */
export function parseManifest(path: string, text: string): string[] {
  return parseManifestEntries(path, text).map((e) => e.name);
}

/** "name@spec" for every dependency whose version is pinned in the manifest. */
export function pinnedVersions(entries: Array<{ name: string; spec: string }>): string[] {
  return entries
    .filter((e) => e.spec && /\d/.test(e.spec))
    .map((e) => `${e.name}@${e.spec}`)
    .slice(0, 60);
}

/* ------------------------------------------------------------- redaction -- */

const SECRET_PATTERNS: RegExp[] = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g,
  /\bsk-[A-Za-z0-9_-]{20,}\b/g,
  /\bAIza[0-9A-Za-z_-]{30,}\b/g,
  /\bBearer\s+[A-Za-z0-9._-]{20,}/g,
  /\b([A-Z0-9_]*(?:SECRET|TOKEN|PASSWORD|PASSWD|API_KEY|APIKEY|PRIVATE_KEY)[A-Z0-9_]*)\s*[=:]\s*['"]?([^\s'"#]{6,})/gi,
];

/**
 * Replace anything that looks like a live credential. The count is kept so the
 * brief can say "redacted N value(s)" instead of silently altering text.
 */
export function redactSecrets(text: string): { text: string; redacted: number } {
  let out = String(text ?? "");
  let redacted = 0;
  for (const re of SECRET_PATTERNS) {
    out = out.replace(re, (match, name?: string) => {
      redacted += 1;
      if (typeof name === "string" && name) return `${name}=[REDACTED]`;
      return "[REDACTED]";
    });
  }
  return { text: out, redacted };
}

export function countTodos(text: string): number {
  const m = String(text ?? "").match(/\b(TODO|FIXME|XXX|HACK)\b/g);
  return m ? m.length : 0;
}

/* ---------------------------------------------------------- stack detect -- */

const DEP_STACK: Array<[RegExp, string]> = [
  [/^next$/, "Next.js"],
  [/^react$/, "React"],
  [/^react-native$|^expo$/, "React Native"],
  [/^vue$|^nuxt$/, "Vue"],
  [/^@sveltejs\/kit$|^svelte$/, "Svelte"],
  [/^@angular\/core$/, "Angular"],
  [/^express$/, "Express"],
  [/^fastify$/, "Fastify"],
  [/^@nestjs\/core$/, "NestJS"],
  [/^@prisma\/client$|^prisma$/, "Prisma"],
  [/^sequelize$/, "Sequelize"],
  [/^mongoose$/, "MongoDB (Mongoose)"],
  [/^typeorm$/, "TypeORM"],
  [/^drizzle-orm$/, "Drizzle"],
  [/^tailwindcss$/, "Tailwind CSS"],
  [/^flutter$/, "Flutter"],
  [/^django$/, "Django"],
  [/^flask$/, "Flask"],
  [/^fastapi$/, "FastAPI"],
  [/^laravel\/framework$/, "Laravel"],
  [/^rails$/, "Rails"],
  [/^github\.com\/gin-gonic\/gin$/, "Gin"],
  [/^axum$/, "Axum"],
  [/^actix-web$/, "Actix"],
  [/^firebase$|^@firebase\//, "Firebase"],
  [/^@supabase\/supabase-js$|^supabase$/, "Supabase"],
  [/^stripe$/, "Stripe"],
  [/^jest$|^vitest$|^mocha$/, "Tests: Jest/Vitest"],
  [/^playwright$|^cypress$/, "E2E tests"],
];

const PATH_STACK: Array<[RegExp, string]> = [
  [/^android\//, "Android"],
  [/^ios\//, "iOS"],
  [/^app\/layout\.(tsx|jsx|ts|js)$/, "Next.js App Router"],
  [/^pages\/api\//, "API routes (pages)"],
  [/^\.github\/workflows\//, "GitHub Actions"],
  [/^Dockerfile$|^docker-compose\.ya?ml$/, "Docker"],
  [/^prisma\/schema\.prisma$/, "Prisma"],
  [/^supabase\//, "Supabase"],
];

export function detectPackageManager(entries: RepoTreeEntry[]): string | null {
  const names = new Set(entries.filter((e) => e.type === "blob").map((e) => e.path));
  if (names.has("pnpm-lock.yaml")) return "pnpm";
  if (names.has("bun.lockb") || names.has("bun.lock")) return "bun";
  if (names.has("yarn.lock")) return "yarn";
  if (names.has("package-lock.json")) return "npm";
  if (names.has("poetry.lock")) return "poetry";
  if (names.has("Pipfile.lock") || names.has("Pipfile")) return "pipenv";
  if (names.has("Gemfile.lock")) return "bundler";
  if (names.has("pubspec.lock")) return "pub";
  if (names.has("composer.lock")) return "composer";
  if (names.has("go.sum")) return "go modules";
  if (names.has("Cargo.lock")) return "cargo";
  return null;
}

/**
 * Stack labels from what the repo actually contains: its languages, the
 * dependencies of its manifests and the folders/files present. No guessing
 * about things not in the tree.
 */
export function detectStack(args: {
  languages: Record<string, number>;
  dependencies: string[];
  entries: RepoTreeEntry[];
}): string[] {
  const out: string[] = [];
  const push = (label: string) => {
    if (label && !out.includes(label)) out.push(label);
  };
  const langEntries = Object.entries(args.languages ?? {})
    .filter(([, bytes]) => Number(bytes) > 0)
    .sort((a, b) => b[1] - a[1]);
  for (const [name] of langEntries.slice(0, 3)) push(name);
  if (args.dependencies.some((d) => /^typescript$/i.test(d))) push("TypeScript");
  for (const dep of args.dependencies) {
    for (const [re, label] of DEP_STACK) {
      if (re.test(dep)) push(label);
    }
  }
  for (const e of args.entries) {
    for (const [re, label] of PATH_STACK) {
      if (re.test(e.path)) push(label);
    }
  }
  return out.slice(0, 14);
}

/* ------------------------------------------------------------ brief build -- */

const MANIFEST_RE = /(^|\/)(package\.json|pubspec\.yaml|requirements[^/]*\.txt|composer\.json|go\.mod|Cargo\.toml)$/i;
const README_SECTIONS = ["install", "usage", "configuration", "license"];

export function readmeHeadings(markdown: string): string[] {
  const out: string[] = [];
  for (const line of String(markdown ?? "").split(/\r?\n/)) {
    const m = line.match(/^(#{1,3})\s+(.+?)\s*#*\s*$/);
    if (m) out.push(m[2].replace(/[*_`]/g, "").trim());
    if (out.length >= 20) break;
  }
  return out;
}

export function missingReadmeSections(headings: string[]): string[] {
  const hay = headings.join(" ").toLowerCase();
  return README_SECTIONS.filter((s) => !hay.includes(s));
}

/**
 * Assemble the stored import brief. `files` are the key files that were
 * actually fetched and redacted; anything skipped is named in `notes`, never
 * silently implied to exist.
 */
export function buildRepoBrief(input: {
  repo: RepoBrief["repo"];
  languages?: Record<string, number>;
  entries: RepoTreeEntry[];
  treeTruncated?: boolean;
  files: Record<string, string>;
  skippedFiles?: string[];
  commits?: RepoBriefCommit[];
  now?: Date;
}): RepoBrief {
  const entries = input.entries ?? [];
  const files = input.files ?? {};
  const notes: string[] = [];

  const langTotal = Object.values(input.languages ?? {}).reduce((sum, n) => sum + (Number(n) || 0), 0);
  const languages = Object.entries(input.languages ?? {})
    .filter(([, bytes]) => Number(bytes) > 0)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8)
    .map(([name, bytes]) => ({
      name,
      percent: langTotal > 0 ? Math.round((Number(bytes) / langTotal) * 1000) / 10 : 0,
    }));

  const manifestPaths = Object.keys(files).filter((p) => MANIFEST_RE.test(p));
  if (manifestPaths.length === 0) {
    const inTree = entries.find((e) => e.type === "blob" && MANIFEST_RE.test(e.path));
    if (inTree) notes.push(`${inTree.path} exists but was not read (over the size budget or skipped).`);
  }
  const manifests = manifestPaths.map((path) => {
    const entries = parseManifestEntries(path, files[path] ?? "");
    return {
      path,
      dependencies: entries.map((e) => e.name),
      pinned: pinnedVersions(entries),
    };
  });
  const dependencies = manifests.flatMap((m) => m.dependencies);

  const docs = entries
    .filter((e) => e.type === "blob" && /^(docs\/.*\.md|README\.md|readme\.md)$/i.test(e.path))
    .map((e) => e.path)
    .slice(0, 24);

  const tasksText = files["docs/TASKS.md"] ?? files["TASKS.md"] ?? null;
  const tasksPath = files["docs/TASKS.md"] != null ? "docs/TASKS.md" : files["TASKS.md"] != null ? "TASKS.md" : null;
  let tasks: RepoBrief["tasks"] = null;
  if (tasksText != null && tasksPath) {
    const p = parseTasksProgress(tasksText);
    if (p.tasksTotal > 0) tasks = { path: tasksPath, done: p.tasksDone, total: p.tasksTotal };
  }
  let reports: RepoBrief["reports"] = null;
  if (files["REPORTS.md"] != null) {
    const r = parseReportsProgress(files["REPORTS.md"]);
    if (r.reportsCount > 0) reports = { path: "REPORTS.md", entries: r.reportsCount };
  }

  let todoCount = 0;
  for (const text of Object.values(files)) todoCount += countTodos(text);

  const readme = files["README.md"] ?? files["readme.md"] ?? "";
  const headings = readmeHeadings(readme);
  const missing = readme ? missingReadmeSections(headings) : README_SECTIONS.slice();

  const hasCi = entries.some(
    (e) => /^\.github\/workflows\/.+\.ya?ml$/i.test(e.path) || /^(\.gitlab-ci\.yml|circle\.yml|\.travis\.yml)$/i.test(e.path)
  );
  const hasTests = entries.some(
    (e) =>
      e.type === "blob" &&
      (/(^|\/)(__tests__|tests?|spec)\//i.test(e.path) ||
        /\.(test|spec)\.[a-z]+$/i.test(e.path) ||
        /_test\.go$/i.test(e.path) ||
        /(^|\/)test_[^/]+\.py$/i.test(e.path))
  );
  const secretsFilePresent = entries.some(
    (e) =>
      e.type === "blob" &&
      SECRET_FILENAMES.includes(e.path.split("/").pop() as (typeof SECRET_FILENAMES)[number])
  );

  if (input.treeTruncated) notes.push("GitHub truncated the file listing — the tree shown is partial.");
  if ((input.skippedFiles ?? []).length > 0) {
    const skipped = input.skippedFiles ?? [];
    notes.push(
      `Skipped ${skipped.length} key file(s) (over the 200 KB cap or unreadable): ${skipped.slice(0, 6).join(", ")}.`
    );
  }
  if (secretsFilePresent) notes.push("A secrets file (.env) exists in the repo — its contents were never read or stored.");
  if (!readme) notes.push("No README found at the repo root.");
  if (manifestPaths.length === 0) notes.push("No dependency manifest could be read — the stack comes from languages and folders only.");

  return {
    version: 1,
    repo: input.repo,
    analyzedAt: (input.now ?? new Date()).toISOString(),
    languages,
    stack: detectStack({ languages: input.languages ?? {}, dependencies, entries }),
    packageManager: detectPackageManager(entries),
    entryPoints: detectEntryPoints(entries),
    folders: summarizeFolders(entries),
    fileCount: entries.filter((e) => e.type === "blob").length,
    treeTruncated: input.treeTruncated === true,
    docs,
    keyFiles: Object.keys(files).slice(0, 20),
    manifests,
    tasks,
    reports,
    commits: (input.commits ?? []).slice(0, 20),
    facts: {
      hasCi,
      hasTests,
      todoCount,
      envExample: files[".env.example"] != null,
      secretsFilePresent,
      readmeHeadings: headings,
      missingReadmeSections: missing,
    },
    truncated: input.treeTruncated === true || (input.skippedFiles ?? []).length > 0,
    notes,
  };
}

/** Compact, factual text for prompts (docgen / panel) — no invented numbers. */
export function briefToPrompt(brief: RepoBrief | null | undefined): string {
  if (!brief) return "";
  const lines: string[] = [];
  lines.push(
    `Repository: ${brief.repo.fullName} (${brief.repo.private ? "private" : "public"}, branch ${brief.repo.defaultBranch})`
  );
  if (brief.repo.description) lines.push(`Description: ${brief.repo.description}`);
  lines.push(`Analyzed at import: ${brief.analyzedAt}`);
  if (brief.stack.length) lines.push(`Detected stack: ${brief.stack.join(", ")}`);
  if (brief.packageManager) lines.push(`Package manager: ${brief.packageManager}`);
  if (brief.languages.length) {
    lines.push(`Languages: ${brief.languages.map((l) => `${l.name} ${l.percent}%`).join(", ")}`);
  }
  lines.push(`Files in tree: ${brief.fileCount}${brief.treeTruncated ? " (listing truncated by GitHub)" : ""}`);
  if (brief.folders.length) {
    lines.push(`Top folders: ${brief.folders.map((f) => `${f.path} (${f.files})`).join(", ")}`);
  }
  if (brief.entryPoints.length) lines.push(`Entry points: ${brief.entryPoints.join(", ")}`);
  if (brief.docs.length) lines.push(`Existing docs: ${brief.docs.join(", ")}`);
  for (const m of brief.manifests) {
    lines.push(`${m.path} dependencies (${m.dependencies.length}): ${m.dependencies.slice(0, 30).join(", ")}`);
  }
  if (brief.tasks) {
    lines.push(`TASKS file: ${brief.tasks.path} — ${brief.tasks.done}/${brief.tasks.total} tasks checked`);
  }
  if (brief.reports) lines.push(`REPORTS file: ${brief.reports.path} — ${brief.reports.entries} entries`);
  if (brief.commits.length) {
    lines.push("Recent commits:");
    for (const c of brief.commits.slice(0, 10)) {
      lines.push(`- ${c.date ? c.date.slice(0, 10) : "unknown date"}: ${c.message}`);
    }
  }
  lines.push(
    `Facts: CI ${brief.facts.hasCi ? "present" : "not detected"}; tests ${brief.facts.hasTests ? "present" : "not detected"}; ` +
      `TODO/FIXME markers ${brief.facts.todoCount}; .env.example ${brief.facts.envExample ? "present" : "missing"}; ` +
      `secrets file ${brief.facts.secretsFilePresent ? "present (never read)" : "absent"}`
  );
  if (brief.facts.readmeHeadings.length) {
    lines.push(`README headings: ${brief.facts.readmeHeadings.slice(0, 12).join(" | ")}`);
  }
  if (brief.facts.missingReadmeSections.length) {
    lines.push(`README sections not found: ${brief.facts.missingReadmeSections.join(", ")}`);
  }
  for (const n of brief.notes) lines.push(`Note: ${n}`);
  return lines.join("\n").slice(0, 6000);
}
