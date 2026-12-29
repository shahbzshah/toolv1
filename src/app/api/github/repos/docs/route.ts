import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { requireUser } from "@/lib/auth";
import { checkAiAccess } from "@/lib/ai-quota";
import { getGitHubConnection } from "@/lib/github-connection";
import { GitHubError, getGitHubFile } from "@/lib/github";
import { buildRepoSnapshot, parseRepoBrief } from "@/lib/repo-snapshot";
import { redactSecrets, type RepoBrief } from "@/lib/repo-analysis";
import {
  deriveStackLock,
  deriveTechDecisions,
  gapAnalysisSection,
  mapRepoDocPathToKind,
  planRepoDocImport,
  reverseMarker,
} from "@/lib/repo-docs";
import { saveDocWithSnapshot } from "@/lib/docgen";
import { parseTechDecisions, TECH_DECISION_DEFS, type TechDecisions } from "@/lib/decisions";
import { runDocPack, type DocPackResult } from "@/lib/doc-pack";
import { AIConfigError } from "@/lib/ai";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

const MAX_DOC_FILES = 20;
const MAX_DOC_BYTES = 200_000;

/**
 * POST /api/github/repos/docs — { projectId }
 *
 * "Generate docs from repo" for an imported project:
 *  1. make sure the repo analysis brief exists (build it if missing),
 *  2. read the repo's own docs (docs/*.md) and import them as the starting
 *     documents for their canonical kinds — NEVER overwriting a doc that
 *     already exists in this project,
 *  3. derive the canonical stack + the detectable tech decisions (only where
 *     the project has none — a user edit always wins),
 *  4. run one Finish-pack slice through the EXISTING docgen pipeline so the
 *     remaining canonical docs are generated (each marked reverse-engineered).
 */
export async function POST(req: Request) {
  const auth = await requireUser(req, { allowBypass: false });
  if ("response" in auth) return auth.response;

  const body = (await req.json().catch(() => ({}))) as { projectId?: unknown; packOnly?: unknown };
  const projectId = typeof body.projectId === "string" ? body.projectId.trim() : "";
  const packOnly = body.packOnly === true;
  if (!projectId) {
    return NextResponse.json({ error: "Missing projectId." }, { status: 400 });
  }

  const project = await prisma.project.findFirst({
    where: { id: projectId, userId: auth.user.id },
    select: {
      id: true,
      name: true,
      importedAt: true,
      repoFullName: true,
      defaultBranch: true,
      importBrief: true,
      stackLock: true,
      techDecisions: true,
      ideas: {
        orderBy: { createdAt: "asc" },
        take: 1,
        select: { id: true, documents: { select: { kind: true } } },
      },
    },
  });
  if (!project) {
    return NextResponse.json({ error: "Project not found." }, { status: 404 });
  }
  if (!project.importedAt || !project.repoFullName) {
    return NextResponse.json(
      { error: "Only projects imported from a GitHub repo can generate docs from a repo." },
      { status: 400 }
    );
  }
  const idea = project.ideas[0];
  if (!idea) {
    return NextResponse.json(
      { error: "This project has no idea to attach documents to." },
      { status: 400 }
    );
  }

  // Follow-up slices of the Finish pack (the panel loops until `done`): the
  // repo import + stack derivation already ran on the first call.
  if (packOnly) {
    const gate = await checkAiAccess(auth.user.id);
    if (!gate.ok) {
      return NextResponse.json({
        ok: true,
        packOnly: true,
        ideaId: idea.id,
        docsUrl: `/docs/${idea.id}`,
        pack: null,
        aiBlocked: gate.error,
      });
    }
    try {
      const pack = await runDocPack(idea.id, { userId: auth.user.id, budgetMs: 200_000 });
      return NextResponse.json({
        ok: true,
        packOnly: true,
        ideaId: idea.id,
        docsUrl: `/docs/${idea.id}`,
        pack,
        aiBlocked: null,
      });
    } catch (err) {
      if (err instanceof AIConfigError) {
        return NextResponse.json({ error: err.message }, { status: 500 });
      }
      console.error(
        "[github/repos/docs] pack slice failed:",
        err instanceof Error ? err.message.slice(0, 200) : err
      );
      return NextResponse.json(
        { error: "Generating docs failed — try again." },
        { status: 500 }
      );
    }
  }

  const connection = await getGitHubConnection(auth.user.id);
  if (!connection) {
    return NextResponse.json(
      {
        error: "GitHub is not connected for your account — reconnect it and try again.",
        needsReconnect: true,
      },
      { status: 409 }
    );
  }

  try {
    // 1. Brief (a freshly imported project may not have one yet).
    let brief: RepoBrief | null = parseRepoBrief(project.importBrief);
    let briefBuilt = false;
    if (!brief) {
      const snap = await buildRepoSnapshot(connection.token, project.repoFullName, {
        defaultBranch: project.defaultBranch,
      });
      brief = snap.brief;
      briefBuilt = true;
      await prisma.project.update({
        where: { id: project.id },
        data: { importBrief: JSON.stringify(brief) },
      });
    }
    const repoName = brief.repo.fullName || project.repoFullName;
    const marker = reverseMarker(repoName, project.importedAt);

    // 2. Import the repo's own docs as starting documents (no overwrite).
    const candidatePaths = (brief.docs ?? [])
      .filter((p) => /^docs\/.+\.md$/i.test(p) && mapRepoDocPathToKind(p))
      .slice(0, MAX_DOC_FILES);
    const fetched: Array<{ path: string; content: string }> = [];
    for (const path of candidatePaths) {
      try {
        const raw = await getGitHubFile(connection.token, repoName, path);
        if (!raw) continue;
        fetched.push({ path, content: redactSecrets(raw.slice(0, MAX_DOC_BYTES)).text });
      } catch {
        // one unreadable repo doc must not stop the import
      }
    }
    const plan = planRepoDocImport(fetched, marker);
    const existingKinds = new Set(idea.documents.map((d) => d.kind));
    const importedDocs: Array<{ kind: string; path: string }> = [];
    const skippedExisting: Array<{ kind: string; path: string }> = [];
    for (const doc of plan.docs) {
      if (existingKinds.has(doc.kind)) {
        skippedExisting.push({ kind: doc.kind, path: doc.path });
        continue;
      }
      await saveDocWithSnapshot(idea.id, doc.kind, doc.content);
      importedDocs.push({ kind: doc.kind, path: doc.path });
    }

    // 3. Stack + detectable decisions (only where the project has none).
    const derivedStack = deriveStackLock(brief);
    const derivedDecisions = deriveTechDecisions(brief);
    const currentDecisions = parseTechDecisions(project.techDecisions);
    const mergedDecisions: TechDecisions = { ...currentDecisions };
    let decisionsChanged = false;
    // Repo truth beats auto-filled new-app defaults (2026-12-29: Laravel
    // school import kept PostgreSQL/React Native/Vercel defaults and docs
    // contradicted the app). A value the user typed themselves still wins:
    // only known auto-defaults are replaced.
    const AUTO_DEFAULTS = new Set([
      "PostgreSQL", "React Native + Expo", "Next.js", "Node.js + Express",
      "Supabase", "Next.js route handlers + Supabase",
      "Supabase Auth (email + password)", "Email + password (JWT)",
      "Cloud STT/TTS (Google Cloud)", "On-device STT/TTS",
      "Offline-first with outbox + last-write-wins",
      "Online-only, no offline queue", "Vercel", "EAS",
    ]);
    for (const def of TECH_DECISION_DEFS) {
      const key = def.key;
      const derived = derivedDecisions[key as keyof typeof derivedDecisions];
      const current = mergedDecisions[key]?.trim();
      if (derived && (!current || (AUTO_DEFAULTS.has(current) && current !== derived))) {
        mergedDecisions[key] = derived;
        decisionsChanged = true;
      }
    }
    const stackChanged = !project.stackLock?.trim() && !!derivedStack;
    if (stackChanged || decisionsChanged) {
      await prisma.project.update({
        where: { id: project.id },
        data: {
          ...(stackChanged ? { stackLock: derivedStack } : {}),
          ...(decisionsChanged ? { techDecisions: JSON.stringify(mergedDecisions) } : {}),
        },
      });
    }

    // 4. One Finish-pack slice through the existing docgen pipeline.
    let pack: DocPackResult | null = null;
    let aiBlocked: string | null = null;
    const gate = await checkAiAccess(auth.user.id);
    if (!gate.ok) {
      aiBlocked = gate.error;
    } else {
      pack = await runDocPack(idea.id, { userId: auth.user.id, budgetMs: 200_000 });
    }

    return NextResponse.json({
      ok: true,
      projectId: project.id,
      ideaId: idea.id,
      docsUrl: `/docs/${idea.id}`,
      briefBuilt,
      importedDocs,
      skippedExisting,
      unmapped: plan.unmapped,
      duplicates: plan.duplicates,
      stackLock: stackChanged ? derivedStack : project.stackLock,
      stackDerived: stackChanged,
      decisionsUpdated: decisionsChanged,
      hasGapSection: !!gapAnalysisSection(brief, project.importedAt),
      pack,
      aiBlocked,
    });
  } catch (err) {
    if (err instanceof GitHubError) {
      if (err.status === 401) {
        return NextResponse.json(
          {
            error: "GitHub rejected the stored token — reconnect GitHub and try again.",
            needsReconnect: true,
          },
          { status: 401 }
        );
      }
      if (err.status === 404) {
        return NextResponse.json(
          { error: `${project.repoFullName} isn't reachable with your GitHub account.` },
          { status: 404 }
        );
      }
      if (err.status === 403) {
        return NextResponse.json(
          {
            error: /rate limit/i.test(err.message)
              ? "GitHub rate limit hit — wait a few minutes and try again."
              : `GitHub refused the request (${err.message}).`,
          },
          { status: 429 }
        );
      }
      return NextResponse.json({ error: `GitHub error: ${err.message}` }, { status: 502 });
    }
    if (err instanceof AIConfigError) {
      return NextResponse.json({ error: err.message }, { status: 500 });
    }
    console.error(
      "[github/repos/docs] failed:",
      err instanceof Error ? err.message.slice(0, 200) : err
    );
    return NextResponse.json(
      { error: "Generating docs from the repo failed — try again." },
      { status: 500 }
    );
  }
}
