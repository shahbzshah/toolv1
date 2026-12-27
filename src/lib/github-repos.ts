/**
 * Pure helpers for "My Repos" (BUILD-PLAN-CLINE-REPO-IMPORT Task 1).
 *
 * No network, no DB: the API route maps GitHub's /user/repos rows through
 * these, and the tests use the same fixtures.
 */

export type RepoRow = {
  fullName: string;
  name: string;
  owner: string;
  private: boolean;
  description: string | null;
  language: string | null;
  defaultBranch: string;
  pushedAt: string | null;
  htmlUrl: string;
  archived: boolean;
  fork: boolean;
  size: number;
};

export const REPOS_PER_PAGE = 100;

/** "owner/repo" — letters, digits, . _ - on both sides, no path tricks. */
export function isValidRepoFullName(raw: string): boolean {
  const value = String(raw ?? "").trim();
  if (!value || value.length > 140) return false;
  const parts = value.split("/");
  if (parts.length !== 2) return false;
  return parts.every((p) => /^[A-Za-z0-9_.-]+$/.test(p) && p !== "." && p !== "..");
}

function str(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/** Keep only the fields the list shows — never forward the raw GitHub payload. */
export function mapRepoRow(raw: unknown): RepoRow | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const fullName = str(r.full_name);
  const htmlUrl = str(r.html_url);
  if (!fullName || !fullName.includes("/") || !htmlUrl) return null;
  const ownerObj = (r.owner ?? {}) as Record<string, unknown>;
  const size = Number(r.size);
  return {
    fullName,
    name: str(r.name) || fullName.split("/")[1] || fullName,
    owner: str(ownerObj.login) || fullName.split("/")[0] || "",
    private: r.private === true,
    description: str(r.description) || null,
    language: str(r.language) || null,
    defaultBranch: str(r.default_branch) || "main",
    pushedAt: str(r.pushed_at) || null,
    htmlUrl,
    archived: r.archived === true,
    fork: r.fork === true,
    size: Number.isFinite(size) && size > 0 ? size : 0,
  };
}

export function mapRepoRows(raw: unknown): RepoRow[] {
  if (!Array.isArray(raw)) return [];
  const out: RepoRow[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    const row = mapRepoRow(item);
    if (!row) continue;
    const key = row.fullName.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(row);
  }
  return out;
}

/** Server-side search over the page we received: name, owner or description. */
export function filterRepos(rows: RepoRow[], q: string): RepoRow[] {
  const needle = String(q ?? "").trim().toLowerCase();
  if (!needle) return rows;
  const terms = needle.split(/\s+/).filter(Boolean);
  return rows.filter((r) => {
    const hay = `${r.fullName} ${r.description ?? ""} ${r.language ?? ""}`.toLowerCase();
    return terms.every((t) => hay.includes(t));
  });
}

/** Page number of the `rel="next"` link in GitHub's Link header, or null. */
export function parseNextPage(linkHeader: string | null | undefined): number | null {
  const header = String(linkHeader ?? "");
  if (!header) return null;
  for (const part of header.split(",")) {
    if (!/rel="next"/i.test(part)) continue;
    const m = part.match(/<([^>]+)>/);
    if (!m) return null;
    try {
      const page = Number(new URL(m[1]).searchParams.get("page"));
      return Number.isFinite(page) && page > 0 ? page : null;
    } catch {
      return null;
    }
  }
  return null;
}

/** "my-cool_repo" → "My Cool Repo" for the created project name. */
export function prettifyRepoName(raw: string): string {
  const base = String(raw ?? "").split("/").pop() ?? "";
  const words = base
    .replace(/[_\-.]+/g, " ")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/\s+/g, " ")
    .trim();
  if (!words) return String(raw ?? "Imported repo").trim() || "Imported repo";
  return words
    .split(" ")
    .map((w) => (w.length <= 2 ? w : w[0].toUpperCase() + w.slice(1)))
    .join(" ")
    .slice(0, 200);
}
