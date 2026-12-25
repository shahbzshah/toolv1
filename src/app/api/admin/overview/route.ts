import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { requireAdmin } from "@/lib/admin-guard";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/admin/overview — platform-wide oversight for the admin
 * dashboard: totals, per-user activity (incl. BYOK status), recent
 * projects, and recent scan failures (24h).
 */
export async function GET(req: Request) {
  const gate = await requireAdmin(req);
  if ("response" in gate) return gate.response;

  const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const [users, projects, ideas, scansToday, aiToday, tokenAgg, failedScans] =
    await Promise.all([
      prisma.user.findMany({
        orderBy: { createdAt: "desc" },
        take: 100,
        select: {
          id: true,
          email: true,
          name: true,
          isAdmin: true,
          emailVerifiedAt: true,
          createdAt: true,
          _count: { select: { projects: true, scanJobs: true } },
          aiConfig: { select: { provider: true, apiKeyEnc: true } },
        },
      }),
      prisma.project.count(),
      prisma.idea.count(),
      prisma.scanJob.count({ where: { createdAt: { gte: since } } }),
      prisma.aiUsage.count({ where: { createdAt: { gte: since } } }),
      prisma.aiUsage.aggregate({
        where: { createdAt: { gte: since } },
        _sum: { tokensIn: true, tokensOut: true },
      }),
      prisma.scanJob.count({ where: { status: "failed", createdAt: { gte: since } } }),
    ]);

  // Per-user AI calls today (AiUsage has no User relation, so groupBy).
  const byUser = await prisma.aiUsage.groupBy({
    by: ["userId"],
    where: { createdAt: { gte: since } },
    _count: { _all: true },
  });
  const callsByUser = new Map(byUser.map((r) => [r.userId, r._count._all]));

  const recentProjects = await prisma.project.findMany({
    orderBy: { updatedAt: "desc" },
    take: 5,
    select: {
      id: true,
      name: true,
      status: true,
      updatedAt: true,
      user: { select: { email: true } },
    },
  });
  const recentFailures = await prisma.scanJob.findMany({
    where: { status: "failed" },
    orderBy: { createdAt: "desc" },
    take: 5,
    select: {
      id: true,
      keyword: true,
      error: true,
      createdAt: true,
      user: { select: { email: true } },
    },
  });

  const events = await prisma.analyticsEvent.findMany({
    where: { createdAt: { gte: new Date(Date.now() - 30 * 24 * 60 * 60 * 1000) } },
    select: { name: true, sourceKey: true, props: true },
  });
  const funnelMap = new Map<string, number>();
  const sourceMap = new Map<
    string,
    { sourceKey: string; inserted: number; analyzed: number; saved: number; sent: number }
  >();
  for (const ev of events) {
    funnelMap.set(ev.name, (funnelMap.get(ev.name) ?? 0) + 1);
    if (!ev.sourceKey) continue;
    const row =
      sourceMap.get(ev.sourceKey) ??
      { sourceKey: ev.sourceKey, inserted: 0, analyzed: 0, saved: 0, sent: 0 };
    let props: Record<string, unknown> = {};
    try {
      props = JSON.parse(ev.props ?? "{}") as Record<string, unknown>;
    } catch {
      props = {};
    }
    if (ev.name === "engine_sync_completed") {
      row.inserted += Number(props.inserted) || 0;
      row.analyzed += Number(props.analyzed) || 0;
    }
    if (ev.name === "engine_item_saved") row.saved += 1;
    if (ev.name === "engine_item_sent_to_refine") row.sent += 1;
    sourceMap.set(ev.sourceKey, row);
  }
  const analytics = {
    funnel: [...funnelMap.entries()]
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count),
    bySource: [...sourceMap.values()].sort((a, b) => b.sent - a.sent || b.inserted - a.inserted),
  };

  return NextResponse.json({
    ok: true,
    analytics,
    totals: {
      users: users.length,
      projects,
      ideas,
      scansToday,
      aiCallsToday: aiToday,
      tokensToday: (tokenAgg._sum.tokensIn ?? 0) + (tokenAgg._sum.tokensOut ?? 0),
      failedScans24h: failedScans,
    },
    users: users.map((u) => ({
      id: u.id,
      email: u.email,
      name: u.name,
      isAdmin: u.isAdmin,
      emailVerified: !!u.emailVerifiedAt,
      emailVerifiedAt: u.emailVerifiedAt ? u.emailVerifiedAt.toISOString() : null,
      createdAt: u.createdAt.toISOString(),
      projects: u._count.projects,
      scans: u._count.scanJobs,
      aiCallsToday: callsByUser.get(u.id) ?? 0,
      byok: u.aiConfig?.provider === "openai" && !!u.aiConfig.apiKeyEnc,
    })),
    recentProjects: recentProjects.map((p) => ({
      id: p.id,
      name: p.name,
      status: p.status,
      updatedAt: p.updatedAt.toISOString(),
      ownerEmail: p.user?.email ?? null,
    })),
    recentFailures: recentFailures.map((s) => ({
      id: s.id,
      keyword: s.keyword,
      error: s.error,
      createdAt: s.createdAt.toISOString(),
      ownerEmail: s.user?.email ?? null,
    })),
  });
}
