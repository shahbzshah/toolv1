/**
 * GitHub push for the export pack: creates a repo (or updates the existing
 * one) and pushes the pack's files as a single commit via the Git Data API
 * — one tree, one commit, not one API call per file.
 *
 * Auth is the requesting user's own OAuth token (see lib/github-connection:
 * stored per user, encrypted). The token never leaves the server.
 */

const API = "https://api.github.com";

export class GitHubError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

async function gh(
  token: string,
  path: string,
  init?: RequestInit
): Promise<unknown> {
  const res = await fetch(`${API}${path}`, {
    cache: "no-store",
    ...init,
    headers: {
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      ...(init?.headers ?? {}),
    },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const message =
      (data as { message?: string }).message ||
      `GitHub API error ${res.status}.`;
    throw new GitHubError(message, res.status);
  }
  return data;
}

/** The OAuth callback URL — the same one registered in the GitHub OAuth App. */
export function githubCallbackUrl(req: Request): string {
  const env = process.env.GITHUB_OAUTH_CALLBACK_URL;
  if (env) return env;
  return `${new URL(req.url).origin}/api/github/callback`;
}

export type GitHubProfile = {
  id: string;
  login: string;
  avatarUrl: string | null;
  email: string | null;
  emailVerified: boolean;
};

/**
 * Full GitHub identity for login/connect: numeric id (stable across renames),
 * login, avatar and the best email GitHub exposes. Prefers the primary
 * VERIFIED email from /user/emails; falls back to the public profile email.
 * Never returns or logs the token.
 */
export async function getGitHubProfile(token: string): Promise<GitHubProfile> {
  const me = (await gh(token, "/user")) as {
    id?: number | string;
    login?: string;
    avatar_url?: string | null;
    email?: string | null;
  };
  if (me.id === undefined || me.id === null || !String(me.id).trim() || !me.login) {
    throw new GitHubError("Could not read the GitHub user.", 401);
  }
  let email =
    typeof me.email === "string" && me.email.trim()
      ? me.email.trim().toLowerCase()
      : null;
  let emailVerified = !!email;
  try {
    const rows = (await gh(token, "/user/emails")) as unknown;
    if (Array.isArray(rows)) {
      const list = rows.filter(
        (r): r is { email: string; primary?: boolean; verified?: boolean } =>
          !!r &&
          typeof r === "object" &&
          typeof (r as { email?: unknown }).email === "string" &&
          !!(r as { email: string }).email.trim()
      );
      const verifiedPrimary = list.find((r) => r.primary && r.verified);
      const verifiedAny = list.find((r) => r.verified);
      const primaryAny = list.find((r) => r.primary);
      const chosen = verifiedPrimary ?? verifiedAny ?? primaryAny ?? list[0] ?? null;
      if (chosen) {
        email = chosen.email.trim().toLowerCase();
        emailVerified = !!chosen.verified;
      }
    }
  } catch {
    // Missing user:email scope or API hiccup — keep public profile email.
  }
  return {
    id: String(me.id),
    login: me.login,
    avatarUrl: typeof me.avatar_url === "string" && me.avatar_url.trim() ? me.avatar_url.trim() : null,
    email,
    emailVerified,
  };
}

/** Who the token belongs to — used to confirm the connection + as the repo owner. */
export async function getGitHubLogin(token: string): Promise<string> {
  const me = (await gh(token, "/user")) as { login?: string };
  if (!me.login) throw new GitHubError("Could not read the GitHub user.", 401);
  return me.login;
}

/** Repo names: letters, digits, . _ - ; must not start with . or -. */
export function isValidRepoName(name: string): boolean {
  return (
    name.length >= 1 &&
    name.length <= 100 &&
    /^[A-Za-z0-9._-]+$/.test(name) &&
    !name.startsWith(".") &&
    !name.startsWith("-")
  );
}

export type GitHubCommitSummary = {
  sha: string;
  message: string;
  date: string | null;
  url: string | null;
};

/**
 * Read a text file from a repo's default branch via the Contents API.
 * Returns null when the file doesn't exist (404); auth/rate errors propagate
 * so callers can tell "not pushed yet" apart from "GitHub unreachable".
 */
export async function getGitHubFile(
  token: string,
  repoFullName: string,
  path: string
): Promise<string | null> {
  const encodedPath = String(path ?? "")
    .split("/")
    .filter(Boolean)
    .map((p) => encodeURIComponent(p))
    .join("/");
  try {
    const data = (await gh(
      token,
      `/repos/${repoFullName}/contents/${encodedPath}`
    )) as { content?: unknown; encoding?: unknown };
    if (typeof data?.content !== "string") return null;
    if (data.encoding === "base64") {
      return Buffer.from(data.content.replace(/\s+/g, ""), "base64").toString("utf8");
    }
    return data.content;
  } catch (err) {
    if (err instanceof GitHubError && err.status === 404) return null;
    throw err;
  }
}

/**
 * The signed-in user's repositories, newest push first (BUILD-PLAN-CLINE-REPO-IMPORT
 * Task 1). Includes private repos via affiliation=owner,collaborator,organization_member.
 * Returns the raw rows + the next page parsed from GitHub's Link header (gh()
 * drops headers, and the list needs it for pagination). cache: "no-store" —
 * repo lists must never be served stale.
 */
export async function listGitHubRepos(
  token: string,
  page = 1
): Promise<{ rows: unknown[]; nextPage: number | null }> {
  const { parseNextPage, REPOS_PER_PAGE } = await import("./github-repos.ts");
  const current = Math.max(1, Math.floor(page) || 1);
  const params = new URLSearchParams({
    per_page: String(REPOS_PER_PAGE),
    sort: "pushed",
    affiliation: "owner,collaborator,organization_member",
    page: String(current),
  });
  const res = await fetch(`${API}/user/repos?${params.toString()}`, {
    cache: "no-store",
    headers: {
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const message =
      (data as { message?: string }).message || `GitHub API error ${res.status}.`;
    throw new GitHubError(message, res.status);
  }
  return {
    rows: Array.isArray(data) ? data : [],
    nextPage: parseNextPage(res.headers.get("link")),
  };
}

/**
 * One repo's metadata (GET /repos/{owner}/{repo}) — used by repo import to
 * verify the repo is reachable with THIS user's token before creating a
 * project. A 404 propagates as GitHubError so the route can say "not
 * reachable" instead of a generic failure.
 */
export async function getGitHubRepo(
  token: string,
  fullName: string
): Promise<import("./github-repos.ts").RepoRow> {
  const { isValidRepoFullName, mapRepoRow } = await import("./github-repos.ts");
  if (!isValidRepoFullName(fullName)) {
    throw new GitHubError("That is not a valid owner/repo name.", 400);
  }
  const data = await gh(token, `/repos/${String(fullName).trim()}`);
  const row = mapRepoRow(data);
  if (!row) throw new GitHubError("GitHub returned an unexpected repo payload.", 502);
  return row;
}

/** Byte counts per language (GET /repos/{full}/languages). */
export async function getGitHubLanguages(
  token: string,
  repoFullName: string
): Promise<Record<string, number>> {
  const data = await gh(token, `/repos/${repoFullName}/languages`);
  const out: Record<string, number> = {};
  if (data && typeof data === "object") {
    for (const [name, bytes] of Object.entries(data as Record<string, unknown>)) {
      const n = Number(bytes);
      if (Number.isFinite(n) && n > 0) out[name] = n;
    }
  }
  return out;
}

/**
 * Full recursive file tree for a ref. `truncated` is GitHub's own flag (the
 * listing stops at its internal limit) — callers must surface it honestly.
 */
export async function getGitHubTree(
  token: string,
  repoFullName: string,
  ref: string
): Promise<{ entries: Array<{ path: string; type: "blob" | "tree"; size: number | null }>; truncated: boolean }> {
  const { parseTree } = await import("./repo-analysis.ts");
  const data = await gh(
    token,
    `/repos/${repoFullName}/git/trees/${encodeURIComponent(ref)}?recursive=1`
  );
  return parseTree(data);
}

/** Most recent commits (message + date), newest first. Empty repo → []. */
export async function listGitHubCommits(
  token: string,
  repoFullName: string,
  limit = 20
): Promise<Array<{ message: string; date: string | null }>> {
  try {
    const rows = (await gh(
      token,
      `/repos/${repoFullName}/commits?per_page=${Math.max(1, Math.min(50, limit))}`
    )) as Array<{
      commit?: { message?: string; author?: { date?: string }; committer?: { date?: string } };
    }>;
    if (!Array.isArray(rows)) return [];
    return rows.slice(0, limit).map((r) => ({
      message: String(r?.commit?.message ?? "").split(/\r?\n/)[0]?.slice(0, 240) ?? "",
      date: r?.commit?.committer?.date ?? r?.commit?.author?.date ?? null,
    }));
  } catch (err) {
    // Empty repo answers 409 "Git Repository is empty." — no commits is a fact, not a failure.
    if (err instanceof GitHubError && (err.status === 409 || err.status === 404)) return [];
    throw err;
  }
}

/** Latest commit on the repo's default branch (null for an empty repo). */
export async function getLatestGitHubCommit(
  token: string,
  repoFullName: string
): Promise<GitHubCommitSummary | null> {
  try {
    const rows = (await gh(
      token,
      `/repos/${repoFullName}/commits?per_page=1`
    )) as Array<{
      sha?: string;
      html_url?: string;
      commit?: {
        message?: string;
        author?: { date?: string };
        committer?: { date?: string };
      };
    }>;
    const first = Array.isArray(rows) ? rows[0] : null;
    if (!first?.sha) return null;
    return {
      sha: first.sha,
      message: String(first.commit?.message ?? "").split(/\r?\n/)[0]?.slice(0, 240) ?? "",
      date: first.commit?.committer?.date ?? first.commit?.author?.date ?? null,
      url: first.html_url ?? null,
    };
  } catch (err) {
    // Empty repo → GitHub answers 409 "Git Repository is empty."
    if (err instanceof GitHubError && (err.status === 409 || err.status === 404)) {
      if (err.status === 404) throw err;
      return null;
    }
    throw err;
  }
}

/**
 * Best-effort server-side revocation of a stored OAuth token at GitHub
 * (`DELETE /applications/{client_id}/token`). Never logs the token. Returns
 * true when GitHub confirmed it is gone (or already gone), false otherwise —
 * callers delete the local encrypted row either way.
 */
export async function revokeGitHubToken(
  token: string,
  clientId: string,
  clientSecret: string
): Promise<boolean> {
  try {
    const basic = Buffer.from(`${clientId}:${clientSecret}`).toString("base64");
    const res = await fetch(
      `https://api.github.com/applications/${encodeURIComponent(clientId)}/token`,
      {
        method: "DELETE",
        headers: {
          Accept: "application/vnd.github+json",
          "X-GitHub-Api-Version": "2022-11-28",
          Authorization: `Basic ${basic}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ access_token: token }),
      }
    );
    return res.ok || res.status === 404;
  } catch {
    return false;
  }
}

export type PushResult = {
  repoUrl: string;
  /** owner/repo — stored on the project for Build Progress. */
  repoFullName: string;
  commitSha: string;
  branch: string;
  filesPushed: number;
  created: boolean;
};

/**
 * Push a file map to a repo. Creates the repo when it doesn't exist;
 * otherwise commits on top of its default branch. Returns the repo URL
 * and the new commit SHA.
 */
export async function pushPackToGitHub(opts: {
  token: string;
  repo: string;
  isPrivate: boolean;
  description?: string;
  files: Record<string, string>;
}): Promise<PushResult> {
  const { token, repo, isPrivate, description, files } = opts;
  const owner = await getGitHubLogin(token);
  const paths = Object.keys(files);
  if (paths.length === 0) throw new GitHubError("Nothing to push.", 400);

  // Does the repo already exist?
  let created = false;
  let defaultBranch = "main";
  let headSha: string | null = null;
  let baseTreeSha: string | null = null;
  let repoFullName = `${owner}/${repo}`;
  let repoUrl = `https://github.com/${owner}/${repo}`;
  try {
    const existing = (await gh(token, `/repos/${owner}/${repo}`)) as {
      default_branch?: string;
      full_name?: string;
      html_url?: string;
    };
    defaultBranch = existing.default_branch ?? "main";
    if (existing.full_name) repoFullName = existing.full_name;
    if (existing.html_url) repoUrl = existing.html_url;
  } catch (err) {
    if (!(err instanceof GitHubError) || err.status !== 404) throw err;
    const createdRepo = (await gh(token, "/user/repos", {
      method: "POST",
      body: JSON.stringify({
        name: repo,
        private: isPrivate,
        description: description ?? "",
        auto_init: true,
      }),
    })) as { default_branch?: string; full_name?: string; html_url?: string };
    defaultBranch = createdRepo.default_branch ?? "main";
    if (createdRepo.full_name) repoFullName = createdRepo.full_name;
    if (createdRepo.html_url) repoUrl = createdRepo.html_url;
    created = true;
  }

  // Current HEAD of the default branch, if the repo has any commit yet.
  // (Also for a just-created repo: auto_init seeds an initial commit,
  // because the Git Data API refuses blobs/trees in a truly empty repo
  // with 409 "Git Repository is empty".)
  {
    try {
      const ref = (await gh(
        token,
        `/repos/${owner}/${repo}/git/ref/heads/${defaultBranch}`
      )) as { object?: { sha?: string } };
      headSha = ref.object?.sha ?? null;
      if (headSha) {
        const commit = (await gh(
          token,
          `/repos/${owner}/${repo}/git/commits/${headSha}`
        )) as { tree?: { sha?: string } };
        baseTreeSha = commit.tree?.sha ?? null;
      }
    } catch (err) {
      if (!(err instanceof GitHubError) || (err.status !== 404 && err.status !== 409)) throw err;
      // Empty repo (no commits yet) — the tree below is built from scratch.
      headSha = null;
      baseTreeSha = null;
    }
  }

  if (!headSha) {
    // Existing empty repo (created before auto_init): seed one file via
    // the Contents API, which works on empty repos, then read HEAD again.
    await gh(token, `/repos/${owner}/${repo}/contents/README.md`, {
      method: "PUT",
      body: JSON.stringify({
        message: "Initial commit",
        content: Buffer.from("# " + repo + "\n").toString("base64"),
      }),
    });
    const ref = (await gh(
      token,
      `/repos/${owner}/${repo}/git/ref/heads/${defaultBranch}`
    )) as { object?: { sha?: string } };
    headSha = ref.object?.sha ?? null;
    if (headSha) {
      const commit = (await gh(
        token,
        `/repos/${owner}/${repo}/git/commits/${headSha}`
      )) as { tree?: { sha?: string } };
      baseTreeSha = commit.tree?.sha ?? null;
    }
  }

  const commitSha = await commitFilesToRef({
    token,
    repoFullName,
    branch: defaultBranch,
    files,
    message: created
      ? "Initial commit: export pack from TheTool"
      : "Update export pack from TheTool",
    headSha,
    baseTreeSha,
  });

  return {
    repoUrl,
    repoFullName,
    commitSha,
    branch: defaultBranch,
    filesPushed: paths.length,
    created,
  };
}

/**
 * The shared Git Data write path (blobs → tree → commit → ref move → verify).
 * pushPackToGitHub uses it for the default branch, pushFilesToBranch for a PR
 * branch — one implementation, never two.
 */
async function commitFilesToRef(opts: {
  token: string;
  repoFullName: string;
  branch: string;
  files: Record<string, string>;
  message: string;
  headSha: string | null;
  baseTreeSha: string | null;
}): Promise<string> {
  const { token, repoFullName, branch, files, message, headSha, baseTreeSha } = opts;
  const paths = Object.keys(files);

  // Blobs first, in parallel batches of 10 (a pack is ~110 files).
  const entries: { path: string; mode: "100644"; type: "blob"; sha: string }[] = [];
  for (let i = 0; i < paths.length; i += 10) {
    const batch = paths.slice(i, i + 10);
    const blobs = await Promise.all(
      batch.map(async (path) => {
        const blob = (await gh(token, `/repos/${repoFullName}/git/blobs`, {
          method: "POST",
          body: JSON.stringify({ content: files[path], encoding: "utf-8" }),
        })) as { sha?: string };
        if (!blob.sha) throw new GitHubError("GitHub did not return a blob SHA.", 502);
        return { path, mode: "100644" as const, type: "blob" as const, sha: blob.sha };
      })
    );
    entries.push(...blobs);
  }

  const tree = (await gh(token, `/repos/${repoFullName}/git/trees`, {
    method: "POST",
    body: JSON.stringify({
      ...(baseTreeSha ? { base_tree: baseTreeSha } : {}),
      tree: entries,
    }),
  })) as { sha?: string };
  if (!tree.sha) throw new GitHubError("GitHub did not return a tree SHA.", 502);

  const commit = (await gh(token, `/repos/${repoFullName}/git/commits`, {
    method: "POST",
    body: JSON.stringify({
      message,
      tree: tree.sha,
      ...(headSha ? { parents: [headSha] } : {}),
    }),
  })) as { sha?: string };
  if (!commit.sha) throw new GitHubError("GitHub did not return a commit SHA.", 502);

  if (headSha) {
    await gh(token, `/repos/${repoFullName}/git/refs/heads/${branch}`, {
      method: "PATCH",
      body: JSON.stringify({ sha: commit.sha, force: false }),
    });
  } else {
    await gh(token, `/repos/${repoFullName}/git/refs`, {
      method: "POST",
      body: JSON.stringify({ ref: `refs/heads/${branch}`, sha: commit.sha }),
    });
  }

  const verify = (await gh(
    token,
    `/repos/${repoFullName}/git/ref/heads/${branch}`
  )) as { object?: { sha?: string } };
  if (verify.object?.sha !== commit.sha) {
    throw new GitHubError("Push did not land on GitHub (ref mismatch).", 502);
  }
  return commit.sha;
}

/** HEAD sha of a branch, or null when the branch doesn't exist yet. */
async function getRefSha(
  token: string,
  repoFullName: string,
  branch: string
): Promise<string | null> {
  try {
    const ref = (await gh(
      token,
      `/repos/${repoFullName}/git/ref/heads/${encodeURIComponent(branch)}`
    )) as { object?: { sha?: string } };
    return ref.object?.sha ?? null;
  } catch (err) {
    if (err instanceof GitHubError && (err.status === 404 || err.status === 409)) return null;
    throw err;
  }
}

async function getCommitTreeSha(
  token: string,
  repoFullName: string,
  sha: string
): Promise<string | null> {
  const commit = (await gh(token, `/repos/${repoFullName}/git/commits/${sha}`)) as {
    tree?: { sha?: string };
  };
  return commit.tree?.sha ?? null;
}

export type BranchPushResult = {
  commitSha: string;
  branch: string;
  filesPushed: number;
  branchCreated: boolean;
};

/**
 * Push a file map to a NON-default branch (BUILD-PLAN-CLINE-REPO-IMPORT Task 5):
 * creates the branch from the base branch HEAD when missing, then commits on
 * top of it as one commit. Never touches the base branch.
 */
export async function pushFilesToBranch(opts: {
  token: string;
  repoFullName: string;
  branch: string;
  baseBranch: string;
  files: Record<string, string>;
  message: string;
}): Promise<BranchPushResult> {
  const { token, repoFullName, branch, baseBranch, files, message } = opts;
  if (Object.keys(files).length === 0) throw new GitHubError("Nothing to push.", 400);
  if (branch === baseBranch) {
    throw new GitHubError("Refusing to push the pack straight to the default branch.", 400);
  }
  let headSha = await getRefSha(token, repoFullName, branch);
  let branchCreated = false;
  if (!headSha) {
    const baseSha = await getRefSha(token, repoFullName, baseBranch);
    if (!baseSha) {
      throw new GitHubError(
        `The repo has no commits on ${baseBranch} yet — nothing to branch the PR from.`,
        409
      );
    }
    await gh(token, `/repos/${repoFullName}/git/refs`, {
      method: "POST",
      body: JSON.stringify({ ref: `refs/heads/${branch}`, sha: baseSha }),
    });
    headSha = baseSha;
    branchCreated = true;
  }
  const baseTreeSha = await getCommitTreeSha(token, repoFullName, headSha);
  const commitSha = await commitFilesToRef({
    token,
    repoFullName,
    branch,
    files,
    message,
    headSha,
    baseTreeSha,
  });
  return { commitSha, branch, filesPushed: Object.keys(files).length, branchCreated };
}

export type PullRequestSummary = {
  number: number;
  url: string;
  state: "open" | "merged" | "closed";
  title: string;
  head: string;
  base: string;
};

function pullRequestFrom(raw: unknown): PullRequestSummary | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const number = Number(r.number);
  const url = typeof r.html_url === "string" ? r.html_url : "";
  if (!Number.isFinite(number) || !url) return null;
  const merged = r.merged === true || typeof r.merged_at === "string";
  const state: PullRequestSummary["state"] =
    merged ? "merged" : r.state === "open" ? "open" : "closed";
  const head = (r.head ?? {}) as { ref?: string };
  const base = (r.base ?? {}) as { ref?: string };
  return {
    number,
    url,
    state,
    title: String(r.title ?? ""),
    head: String(head.ref ?? ""),
    base: String(base.ref ?? ""),
  };
}

/**
 * Open a PR, or return the existing open one for that head branch. GitHub
 * answers 422 "A pull request already exists for …" — that is the duplicate-PR
 * guard, not an error to surface.
 */
export async function openOrGetPullRequest(opts: {
  token: string;
  repoFullName: string;
  title: string;
  body: string;
  head: string;
  base: string;
}): Promise<PullRequestSummary & { created: boolean }> {
  const { token, repoFullName, title, body, head, base } = opts;
  try {
    const created = (await gh(token, `/repos/${repoFullName}/pulls`, {
      method: "POST",
      body: JSON.stringify({ title, body, head, base }),
    })) as unknown;
    const pr = pullRequestFrom(created);
    if (!pr) throw new GitHubError("GitHub did not return the new pull request.", 502);
    return { ...pr, created: true };
  } catch (err) {
    if (!(err instanceof GitHubError) || err.status !== 422 || !/already exists/i.test(err.message)) {
      throw err;
    }
    const owner = repoFullName.split("/")[0] ?? "";
    const rows = (await gh(
      token,
      `/repos/${repoFullName}/pulls?state=open&head=${encodeURIComponent(`${owner}:${head}`)}`
    )) as unknown;
    const first = Array.isArray(rows) ? pullRequestFrom(rows[0]) : null;
    if (!first) throw err;
    return { ...first, created: false };
  }
}

/** Current state of one PR (open / merged / closed), or null when unknown. */
export async function getPullRequest(
  token: string,
  repoFullName: string,
  number: number
): Promise<PullRequestSummary | null> {
  try {
    const raw = (await gh(token, `/repos/${repoFullName}/pulls/${number}`)) as unknown;
    return pullRequestFrom(raw);
  } catch (err) {
    if (err instanceof GitHubError && (err.status === 404 || err.status === 410)) return null;
    throw err;
  }
}
