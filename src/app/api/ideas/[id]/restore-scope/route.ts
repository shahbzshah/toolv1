import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { requireUser } from "@/lib/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function parseList(raw: string | null | undefined): string[] {
  try {
    const v = JSON.parse(raw ?? "[]");
    return Array.isArray(v)
      ? v.map((x) => String(x ?? "").trim()).filter(Boolean)
      : [];
  } catch {
    return [];
  }
}

function norm(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9\s]/g, " ").replace(/\s+/g, " ").trim();
}

/**
 * POST /api/ideas/[id]/restore-scope — put the MVP feature list back to the
 * scope the idea started with (the earliest History snapshot, taken before
 * the first AI update). Only applies when the current list is a pure
 * expansion of that baseline (every original feature still present) and has
 * grown past it — e.g. decision rules split out into extra features by an
 * older build. Snapshots the current state first so it stays undoable.
 */
export async function POST(req: Request, { params }: { params: { id: string } }) {
  const auth = await requireUser(req);
  if ("response" in auth) return auth.response;

  const idea = await prisma.idea.findFirst({
    where: { id: params.id, project: { userId: auth.user.id } },
    select: {
      id: true,
      title: true,
      pitch: true,
      features: true,
      targetAudience: true,
      monetization: true,
    },
  });
  if (!idea) return NextResponse.json({ error: "Idea not found." }, { status: 404 });

  const current = parseList(idea.features);
  const earliest = await prisma.ideaVersion.findFirst({
    where: { ideaId: idea.id },
    orderBy: { createdAt: "asc" },
    select: { features: true },
  });
  const baseline = parseList(earliest?.features);
  if (baseline.length === 0 || baseline.length >= current.length) {
    return NextResponse.json(
      { error: "The idea already matches its original feature scope." },
      { status: 400 }
    );
  }
  const currentNorm = current.map(norm);
  const pureExpansion = baseline.every((f) => {
    const n = norm(f);
    return n.length > 0 && currentNorm.some((x) => x.includes(n) || n.includes(x));
  });
  if (!pureExpansion) {
    return NextResponse.json(
      {
        error:
          "The original scope can't be restored automatically — current features were reworded. Ask the chat to merge them back into the original features.",
      },
      { status: 409 }
    );
  }

  let versionCreated = false;
  try {
    await prisma.ideaVersion.create({
      data: {
        ideaId: idea.id,
        title: idea.title,
        pitch: idea.pitch,
        features: idea.features,
        targetAudience: idea.targetAudience,
        monetization: idea.monetization,
        note: `before scope restore: features (${current.length} → ${baseline.length})`,
      },
    });
    versionCreated = true;
  } catch (err) {
    console.error("[ideas] failed to snapshot before scope restore:", err);
  }

  const updated = await prisma.idea.update({
    where: { id: idea.id },
    data: { features: JSON.stringify(baseline) },
  });

  return NextResponse.json({
    ok: true,
    versionCreated,
    features: baseline,
    restoredFrom: current.length,
    idea: {
      id: updated.id,
      title: updated.title,
      pitch: updated.pitch,
      features: baseline,
      targetAudience: updated.targetAudience,
      monetization: updated.monetization,
      updatedAt: updated.updatedAt.toISOString(),
    },
  });
}
