/**
 * Repo snapshot (BUILD-PLAN-CLINE-REPO-IMPORT Task 3): fetches a bounded
 * picture of an existing repo with the owner's own GitHub token and turns it
 * into the stored import brief.
 *
 * Bounds (deliberate, never silent): key files over 200 KB are skipped, the
 * total fetched text is capped at 400 KB, the tree is capped at 3000 entries.
 * Every fetched string is redacted for secret patterns before it is stored;
 * a real `.env` is never requested at all — only its presence is recorded.
 */
import { getGitHubFile, getGitHubLanguages, getGitHubRepo, getGitHubTree, listGitHubCommits } from "@/lib/github";
import {
  buildRepoBrief,
  KEY_FILE_PATHS,
  redactSecrets,
  type RepoBrief,
  type RepoBriefCommit,
  type RepoTreeEntry,
} from "./repo-analysis.ts";

export const MAX_KEY_FILE_BYTES = 200_000;
export const MAX_TOTAL_FILE_BYTES = 400_000;
export const MAX_TREE_ENTRIES = 3_000;

export type RepoSnapshot = {
  brief: RepoBrief;
  /** Files actually read (paths), for the panel's transparency line. */
  readFiles: string[];
  skippedFiles: string[];
};

/**
 * Build the analysis brief for one repo. Throws GitHubError (401/404/403) so
 * the route can answer honestly; every other partial failure degrades to a
 * note in the brief instead of losing the whole snapshot.
 */
export async function buildRepoSnapshot(
  token: string,
  repoFullName: string,
  opts: { defaultBranch?: string | null; now?: Date } = {}
): Promise<RepoSnapshot> {
  const repo = await getGitHubRepo(token, repoFullName);
  const branch = opts.defaultBranch || repo.defaultBranch || "main";

  const [languagesRes, treeRes, commitsRes] = await Promise.all([
    getGitHubLanguages(token, repo.fullName).catch(() => ({}) as Record<string, number>),
    getGitHubTree(token, repo.fullName, branch).catch(() => ({ entries: [] as RepoTreeEntry[], truncated: false })),
    listGitHubCommits(token, repo.fullName, 20).catch(() => [] as RepoBriefCommit[]),
  ]);

  const entries = treeRes.entries.slice(0, MAX_TREE_ENTRIES);
  const treeTruncated = treeRes.truncated || treeRes.entries.length > MAX_TREE_ENTRIES;

  // Key files: only the documented names, only blobs that exist, only if the
  // tree already told us they fit the size cap.
  const byPath = new Map(entries.filter((e) => e.type === "blob").map((e) => [e.path, e]));
  const files: Record<string, string> = {};
  const readFiles: string[] = [];
  const skippedFiles: string[] = [];
  let budget = MAX_TOTAL_FILE_BYTES;

  for (const candidate of KEY_FILE_PATHS) {
    const entry = byPath.get(candidate);
    if (!entry) continue;
    if (entry.size != null && entry.size > MAX_KEY_FILE_BYTES) {
      skippedFiles.push(candidate);
      continue;
    }
    if (budget <= 0) {
      skippedFiles.push(candidate);
      continue;
    }
    try {
      const raw = await getGitHubFile(token, repo.fullName, candidate);
      if (raw == null) continue;
      const capped = raw.slice(0, Math.min(MAX_KEY_FILE_BYTES, budget));
      budget -= capped.length;
      files[candidate] = redactSecrets(capped).text;
      readFiles.push(candidate);
    } catch {
      // A single unreadable key file must not lose the snapshot.
      skippedFiles.push(candidate);
    }
  }

  const commits: RepoBriefCommit[] = commitsRes.map((c) => ({
    message: redactSecrets(c.message).text,
    date: c.date,
  }));

  const brief = buildRepoBrief({
    repo: {
      fullName: repo.fullName,
      description: repo.description,
      defaultBranch: branch,
      private: repo.private,
      archived: repo.archived,
      pushedAt: repo.pushedAt,
      htmlUrl: repo.htmlUrl,
    },
    languages: languagesRes,
    entries,
    treeTruncated,
    files,
    skippedFiles,
    commits,
    now: opts.now ?? new Date(),
  });

  return { brief, readFiles, skippedFiles };
}

/** Parse the stored brief JSON defensively (a bad row must not crash a page). */
export function parseRepoBrief(raw: string | null | undefined): RepoBrief | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as RepoBrief;
    if (!parsed || typeof parsed !== "object" || parsed.version !== 1) return null;
    if (!parsed.repo || typeof parsed.repo.fullName !== "string") return null;
    return parsed;
  } catch {
    return null;
  }
}
