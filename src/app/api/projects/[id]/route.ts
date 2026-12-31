import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { requireUser } from "@/lib/auth";
import { parseTechDecisions } from "@/lib/decisions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Ownership check: the project must belong to the signed-in user (404 otherwise). */
async function ownedProject(userId: string, id: string) {
  return prisma.project.findFirst({
    where: { id, userId },
    select: {
      id: true,
      name: true,
      stackLock: true,
      decisions: true,
      techDecisions: true,
      platform: true,
      coverageOverrides: true,
      coverageAi: true,
      shippedAt: true,
      shippedUrl: true,
      repoFullName: true,
      repoUrl: true,
      repoPushedAt: true,
    },
  });
}

/** GET /api/projects/[id] — project incl. stack lock. */
export async function GET(
  req: Request,
  { params }: { params: { id: string } }
) {
  const auth = await requireUser(req);
  if ("response" in auth) return auth.response;

  const project = await ownedProject(auth.user.id, params.id);
  if (!project) {
    return NextResponse.json({ error: "Project not found." }, { status: 404 });
  }
  return NextResponse.json({ project });
}

/**
 * PATCH /api/projects/[id] — update project fields.
 * Body may include any of:
 *   { stackLock: string | null }   — set or clear the canonical tech stack lock
 *   { name: string }                — rename (non-empty, max 200 chars)
 *   { notes: string | null }        — free-text notes (empty string clears)
 *   { archived: boolean }           — true sets archivedAt, false clears it
 *   { decisions: string | null }     — JSON array string of applied refine
 *                                     decisions (null clears the log)
 *   { techDecisions: string | null } — JSON object string of locked technical
 *                                     decisions (null clears the lock)
 *   { platform: "mobile" | "web" | null } — target platform; null clears it
 *                                     (AI decides). The Design page's platform
 *                                     switch sends this together with the
 *                                     matching stack lock + decisions.
 */
export async function PATCH(
  req: Request,
  { params }: { params: { id: string } }
) {
  const auth = await requireUser(req);
  if ("response" in auth) return auth.response;

  try {
    const body = await req.json();
    const data: {
      stackLock?: string | null;
      name?: string;
      notes?: string | null;
      archivedAt?: Date | null;
      decisions?: string | null;
      techDecisions?: string | null;
      coverageOverrides?: string | null;
      coverageAi?: string | null;
      platform?: string | null;
      shippedAt?: Date | null;
      shippedUrl?: string | null;
    } = {};

    // --- Worker F: extended PATCH fields (rename / notes / archive) ---
    if ("name" in body) {
      const name = String(body.name).trim().slice(0, 200);
      if (!name) {
        return NextResponse.json(
          { error: "Name must not be empty." },
          { status: 400 }
        );
      }
      data.name = name;
    }

    if ("notes" in body) {
      const raw = body.notes;
      data.notes =
        raw === null || String(raw).trim() === ""
          ? null
          : String(raw).slice(0, 20000);
    }

    if ("archived" in body) {
      data.archivedAt = body.archived ? new Date() : null;
    }
    if ("shipped" in body) {
      data.shippedAt = body.shipped ? new Date() : null;
    }
    if ("shippedUrl" in body) {
      const raw = body.shippedUrl;
      data.shippedUrl =
        raw === null || String(raw).trim() === ""
          ? null
          : String(raw).trim().slice(0, 500);
    }
    // --- end Worker F addition ---

    if ("stackLock" in body) {
      const raw = body.stackLock;
      data.stackLock =
        raw === null ? null : String(raw).trim().slice(0, 2000) || null;
    }

    // Target platform — "mobile", "web", or null (AI decides).
    if ("platform" in body) {
      const raw = body.platform;
      if (raw === null) {
        data.platform = null;
      } else if (raw === "mobile" || raw === "web" || raw === "desktop") {
        data.platform = raw;
      } else {
        return NextResponse.json(
          { error: "platform must be 'mobile', 'web', 'desktop', or null." },
          { status: 400 }
        );
      }
    }

    // Decisions log — stored as a JSON array string so the Refine page can
    // rebuild the panel after a refresh.
    if ("decisions" in body) {
      const raw = body.decisions;
      if (raw === null) {
        data.decisions = null;
      } else {
        const str = String(raw);
        let parsed: unknown;
        try {
          parsed = JSON.parse(str);
        } catch {
          return NextResponse.json(
            { error: "decisions must be a JSON array string." },
            { status: 400 }
          );
        }
        if (!Array.isArray(parsed)) {
          return NextResponse.json(
            { error: "decisions must be a JSON array string." },
            { status: 400 }
          );
        }
        data.decisions = str.slice(0, 20000);
      }
    }

    // Locked technical decisions — JSON object string, known keys only.
    // Stored verbatim after validation; the Docs page renders/edits it.
    if ("techDecisions" in body) {
      const raw = body.techDecisions;
      if (raw === null) {
        data.techDecisions = null;
      } else {
        const str = String(raw);
        let parsed: unknown;
        try {
          parsed = JSON.parse(str);
        } catch {
          return NextResponse.json(
            { error: "techDecisions must be a JSON object string." },
            { status: 400 }
          );
        }
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          return NextResponse.json(
            { error: "techDecisions must be a JSON object string." },
            { status: 400 }
          );
        }
        // Single source of truth: parseTechDecisions validates against
        // TECH_DECISION_DEFS (the canonical 7: database/frontend/backend/auth/
        // speech/sync/hosting) and drops unknown keys (payments/email) so a
        // project can never lock a non-canonical set.
        const cleaned = parseTechDecisions(str);
        data.techDecisions = JSON.stringify(cleaned);
      }
    }

    // Stitch coverage-audit ticks — JSON object { versionKey: { feature: bool } }.
    // Shared per project (not per browser) so the audit means the same thing
    // for everyone who opens this design version.
    if ("coverageOverrides" in body) {
      const raw = body.coverageOverrides;
      if (raw === null) {
        data.coverageOverrides = null;
      } else {
        const str = String(raw);
        let parsed: unknown;
        try {
          parsed = JSON.parse(str);
        } catch {
          return NextResponse.json(
            { error: "coverageOverrides must be a JSON object string." },
            { status: 400 }
          );
        }
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          return NextResponse.json(
            { error: "coverageOverrides must be a JSON object string." },
            { status: 400 }
          );
        }
        data.coverageOverrides = str.slice(0, 20000);
      }
    }

    // Stitch AI coverage results — JSON { versionKey: { featureIndex: {...} } }.
    // Kept server-side so the audit still reads "Auto-matched" after a refresh.
    if ("coverageAi" in body) {
      const raw = body.coverageAi;
      if (raw === null) {
        data.coverageAi = null;
      } else {
        const str = String(raw);
        try {
          const parsed = JSON.parse(str);
          if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error();
        } catch {
          return NextResponse.json(
            { error: "coverageAi must be a JSON object string." },
            { status: 400 }
          );
        }
        data.coverageAi = str.slice(0, 20000);
      }
    }

    if (Object.keys(data).length === 0) {
      return NextResponse.json(
        { error: "No updatable field provided (name, notes, archived, stackLock, decisions, techDecisions, platform, coverageOverrides, coverageAi)." },
        { status: 400 }
      );
    }

    // C5: user-scoped lookup first so cross-user updates 404, not 403.
    const existing = await ownedProject(auth.user.id, params.id);
    if (!existing) {
      return NextResponse.json({ error: "Project not found." }, { status: 404 });
    }

    const project = await prisma.project.update({
      where: { id: params.id },
      data,
      select: {
        id: true,
        name: true,
        notes: true,
        archivedAt: true,
        stackLock: true,
        decisions: true,
        techDecisions: true,
        platform: true,
        shippedAt: true,
        shippedUrl: true,
      },
    });
    return NextResponse.json({ project });
  } catch {
    return NextResponse.json({ error: "Project not found." }, { status: 404 });
  }
}

// --- Worker F: DELETE /api/projects/[id] ---
/**
 * DELETE /api/projects/[id] — delete a project. Prisma cascades remove its
 * ideas, documents (+ versions), uploads, and stitch prompt records; orphaned
 * AiUsage rows are cleaned up explicitly since they carry no relation.
 */
export async function DELETE(
  req: Request,
  { params }: { params: { id: string } }
) {
  const auth = await requireUser(req);
  if ("response" in auth) return auth.response;

  try {
    // C5: user-scoped lookup first so cross-user deletes 404, not 403.
    const existing = await ownedProject(auth.user.id, params.id);
    if (!existing) {
      return NextResponse.json({ error: "Project not found." }, { status: 404 });
    }
    await prisma.$transaction([
      prisma.aiUsage.deleteMany({ where: { projectId: params.id } }),
      prisma.project.delete({ where: { id: params.id } }),
    ]);
    return NextResponse.json({ ok: true });
  } catch {
    return NextResponse.json({ error: "Project not found." }, { status: 404 });
  }
}
// --- end Worker F addition ---
