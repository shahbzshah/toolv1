/**
 * Repo import (BUILD-PLAN-CLINE-REPO-IMPORT).
 *
 * Pure helpers for turning an existing GitHub repo into a TheTool project:
 * the mapping is deterministic so the route and the tests share one source of
 * truth. Later tasks extend this module (repo analysis brief, PR export).
 */
import { prettifyRepoName, type RepoRow } from "./github-repos.ts";

export type RepoImportProjectDraft = {
  name: string;
  category: string;
  status: string;
  repoFullName: string;
  repoUrl: string;
  repoPushedAt: Date | null;
  importedAt: Date;
  defaultBranch: string;
  preferences: string;
};

export type RepoImportIdeaDraft = {
  title: string;
  pitch: string;
  features: string;
  targetAudience: string;
  status: string;
};

export type RepoImportPlan =
  | { action: "reuse"; projectId: string; ideaId: string | null; docsUrl: string | null; refineUrl: string | null }
  | { action: "create"; project: RepoImportProjectDraft; idea: RepoImportIdeaDraft };

/** What an already-imported project looks like to the planner. */
export type ExistingImport = { id: string; ideaId: string | null } | null;

/** The response for a repo this user already imported (idempotent re-import). */
export function reuseImportPayload(existing: NonNullable<ExistingImport>): {
  projectId: string;
  ideaId: string | null;
  docsUrl: string | null;
  refineUrl: string | null;
} {
  const ideaId = existing.ideaId ?? null;
  return {
    projectId: existing.id,
    ideaId,
    docsUrl: ideaId ? `/docs/${ideaId}` : null,
    refineUrl: ideaId ? `/refine/${existing.id}/${ideaId}` : null,
  };
}

const IMPORT_CATEGORY = "imported repo";

function pushDate(value: string | null | undefined): Date | null {
  if (!value) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

/**
 * Decide what an import request does: reuse the project that already links
 * this repo for this user (idempotent — never two projects for one repo), or
 * create the project + its one idea.
 */
export function planRepoImport(
  repo: Pick<
    RepoRow,
    "fullName" | "name" | "description" | "defaultBranch" | "htmlUrl" | "pushedAt" | "private" | "language"
  >,
  existing: ExistingImport,
  now: Date = new Date()
): RepoImportPlan {
  if (existing) {
    return { action: "reuse", ...reuseImportPayload(existing) };
  }
  const name = prettifyRepoName(repo.fullName || repo.name);
  const defaultBranch = repo.defaultBranch || "main";
  const preferences = [
    `Imported from GitHub: ${repo.fullName} (${repo.private ? "private" : "public"} repo, default branch ${defaultBranch})`,
    repo.description ? `Repo description: ${repo.description}` : "",
    repo.language ? `Main language: ${repo.language}` : "",
  ]
    .filter(Boolean)
    .join("\n")
    .slice(0, 4000);
  return {
    action: "create",
    project: {
      name: name.slice(0, 200),
      category: IMPORT_CATEGORY,
      status: "docs",
      repoFullName: repo.fullName,
      repoUrl: repo.htmlUrl,
      repoPushedAt: pushDate(repo.pushedAt),
      importedAt: now,
      defaultBranch,
      preferences,
    },
    idea: {
      title: name.slice(0, 240),
      pitch: (repo.description?.trim() || `Imported from GitHub: ${repo.fullName}`).slice(0, 4000),
      features: "[]",
      targetAudience: "",
      status: "approved",
    },
  };
}
