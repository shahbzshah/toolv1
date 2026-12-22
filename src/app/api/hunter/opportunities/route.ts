import { NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { requireUser } from "@/lib/auth";

export const dynamic = "force-dynamic";

/** Escape LIKE wildcards so the search term matches literally (ESCAPE '\'). */
function escapeLike(s: string): string {
  return s.replace(/[\\%_]/g, (m) => `\\${m}`);
}

/**
 * GET /api/hunter/opportunities — the signed-in user's opportunities across
 * all their scans. Query: ?search= &bookmarked=1 &keyword= &page=1 &perPage=20
 *
 * Dedupe + sort + pagination run in Postgres (window function), not in JS
 * over the whole table: the same app never appears twice for a keyword even
 * if racing scans ever wrote duplicate rows, and request cost no longer
 * grows with the table.
 */
export async function GET(req: Request) {
  const auth = await requireUser(req);
  if ("response" in auth) return auth.response;
  const { user } = auth;

  const url = new URL(req.url);
  const search = url.searchParams.get("search")?.trim() ?? "";
  const bookmarkedOnly = url.searchParams.get("bookmarked") === "1";
  const keywordFilter = url.searchParams.get("keyword")?.trim() ?? "";
  const page = Math.max(1, parseInt(url.searchParams.get("page") ?? "1", 10) || 1);
  const perPage = Math.min(
    50,
    Math.max(1, parseInt(url.searchParams.get("perPage") ?? "20", 10) || 20)
  );

  // Filters shared by the count and page queries.
  const filters: Prisma.Sql[] = [Prisma.sql`sj."userId" = ${user.id}`];
  if (bookmarkedOnly) filters.push(Prisma.sql`o."isBookmarked" = true`);
  if (search) {
    filters.push(
      Prisma.sql`o.title ILIKE ${"%" + escapeLike(search) + "%"} ESCAPE '\\'`
    );
  }
  if (keywordFilter) filters.push(Prisma.sql`sj.keyword = ${keywordFilter}`);
  const whereSql = Prisma.join(filters, " AND ");

  // Defensive collapse: one row per (appId, keyword) — keep the bookmarked
  // row first, then the newest — then order by score for display.
  const dedupedCte = Prisma.sql`
    WITH ranked AS (
      SELECT o.id, o.score,
             ROW_NUMBER() OVER (
               PARTITION BY o."appId", sj.keyword
               ORDER BY o."isBookmarked" DESC, o."createdAt" DESC, o.id DESC
             ) AS rn
      FROM "Opportunity" o
      JOIN "ScanJob" sj ON sj.id = o."scanJobId"
      WHERE ${whereSql}
    ),
    deduped AS (SELECT id, score FROM ranked WHERE rn = 1)
  `;
  const [countRows, pageRows] = await Promise.all([
    prisma.$queryRaw<{ n: number }[]>(
      Prisma.sql`${dedupedCte} SELECT COUNT(*)::int AS n FROM deduped`
    ),
    prisma.$queryRaw<{ id: string }[]>(
      Prisma.sql`${dedupedCte}
        SELECT id FROM deduped
        ORDER BY score DESC NULLS LAST, id
        LIMIT ${perPage} OFFSET ${(page - 1) * perPage}`
    ),
  ]);
  const total = countRows[0]?.n ?? 0;
  const ids = pageRows.map((r) => r.id);

  // Fetch only the page's rows, then restore the SQL order.
  let opportunities: any[] = [];
  if (ids.length > 0) {
    const rows = await prisma.opportunity.findMany({
      where: { id: { in: ids } },
      include: { scanJob: { select: { keyword: true, createdAt: true } } },
    });
    const byId = new Map(rows.map((r) => [r.id, r]));
    opportunities = ids
      .map((id) => byId.get(id))
      .filter((o): o is NonNullable<typeof o> => Boolean(o));
  }

  return NextResponse.json({
    opportunities: opportunities.map((o) => ({
      ...o,
      installsMin: o.installsMin?.toString() ?? null,
      reviewsCount: o.reviewsCount?.toString() ?? null,
    })),
    total,
    page,
    perPage,
    totalPages: Math.max(1, Math.ceil(total / perPage)),
  });
}
