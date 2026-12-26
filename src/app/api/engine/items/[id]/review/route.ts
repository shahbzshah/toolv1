import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { requireUser } from "@/lib/auth";
import { checkAiAccess } from "@/lib/ai-quota";
import { aiErrorRetryable, aiErrorMessage } from "@/lib/ai";
import {
  normalizeAnswers,
  reviseIdeaReview,
  runIdeaReview,
  type IdeaCandidate,
} from "@/lib/scout/idea-review";
import type { IdeaReview } from "@/lib/scout/types";
import type { EngineIdeaBrief } from "@/lib/engine/idea";
import type { EngineAnalysis } from "@/lib/engine/sources";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// Reasoning-model gateway latency is variable: specialists + lead synthesis.
export const maxDuration = 300;

/**
 * GET  /api/engine/items/[id]/review — newest cached panel review + item meta.
 * POST /api/engine/items/[id]/review — run the review panel (SSE: notice /
 *      agent / review / error / done). Body: { refresh?: boolean }; without
 *      refresh a cached review is returned instead of re-running.
 *
 * Phase 2 of the Idea Room: the same five-specialist + lead panel used on
 * Hunter opportunities, fed from the engine item's deterministic idea brief
 * (+ AI analysis when one exists). User-triggered and quota-gated.
 */

const enc = new TextEncoder();
const sse = (obj: unknown) => enc.encode(`data: ${JSON.stringify(obj)}\n\n`);

async function loadOwned(id: string, userId: string) {
  return prisma.engineItem.findFirst({
    where: { id, userId },
    select: {
      id: true,
      title: true,
      url: true,
      sourceKey: true,
      type: true,
      summary: true,
      tags: true,
      platformHint: true,
      signalScore: true,
      ideaBrief: true,
      analysis: true,
    },
  });
}

type OwnedItem = NonNullable<Awaited<ReturnType<typeof loadOwned>>>;

function parseJson<T>(raw: string | null | undefined): T | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as T;
    return v && typeof v === "object" ? v : null;
  } catch {
    return null;
  }
}

function candidateFor(item: OwnedItem): IdeaCandidate {
  const brief = parseJson<Partial<EngineIdeaBrief>>(item.ideaBrief);
  const analysis = parseJson<Partial<EngineAnalysis>>(item.analysis);
  const cleanTitle = item.title.replace(/^(show hn|launch)\s*[:\-]\s*/i, "").trim() || item.title;
  const category =
    (brief?.category && brief.category !== "General" ? brief.category : analysis?.category) || null;
  const keyword =
    (category ? String(category).toLowerCase() : "") ||
    cleanTitle
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length > 3)
      .slice(0, 3)
      .join(" ") ||
    cleanTitle;

  const facts: string[] = [];
  facts.push(
    `Source: ${item.sourceKey}${item.type ? ` · type ${item.type}` : ""}${
      item.platformHint && item.platformHint !== "unknown" ? ` · platform ${item.platformHint}` : ""
    } · signal score ${Math.round(item.signalScore)}/100`
  );
  facts.push(
    `Original signal: ${cleanTitle}${item.summary ? ` — ${item.summary.slice(0, 260)}` : ""}`
  );
  if (item.url) facts.push(`Signal URL: ${item.url}`);
  if (item.tags) facts.push(`Tags: ${item.tags.slice(0, 140)}`);
  if (brief) {
    if (brief.idea) facts.push(`Idea brief: ${String(brief.idea).slice(0, 240)}`);
    if (brief.platform) {
      facts.push(
        `Platform: ${brief.platform}${brief.category ? ` · category ${brief.category}` : ""}`
      );
    }
    if (brief.targetUser) facts.push(`Target user (brief guess): ${String(brief.targetUser).slice(0, 160)}`);
    if (brief.problem) facts.push(`Problem: ${String(brief.problem).slice(0, 240)}`);
    if (brief.wedge) facts.push(`Wedge: ${String(brief.wedge).slice(0, 240)}`);
  }
  if (analysis) {
    if (analysis.summary) facts.push(`AI analysis: ${String(analysis.summary).slice(0, 300)}`);
    if (analysis.wedge) facts.push(`AI wedge: ${String(analysis.wedge).slice(0, 240)}`);
    if (typeof analysis.confidence === "number") {
      facts.push(`AI confidence: ${analysis.confidence}/100`);
    }
  }

  return {
    title: cleanTitle,
    keyword,
    category,
    pitch: String(analysis?.idea || brief?.idea || item.summary || "") || null,
    facts,
    unknowns: [],
  };
}

function parseReview(content: string | undefined | null): IdeaReview | null {
  if (!content) return null;
  try {
    const j = JSON.parse(content) as IdeaReview;
    return j && typeof j === "object" && Array.isArray(j.agents) ? j : null;
  } catch {
    return null;
  }
}

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireUser(req);
  if ("response" in auth) return auth.response;
  const { id } = await params;

  const item = await prisma.engineItem.findFirst({
    where: { id, userId: auth.user.id },
    select: { id: true, title: true, url: true, sourceKey: true },
  });
  if (!item) return NextResponse.json({ error: "Item not found." }, { status: 404 });

  const row = await prisma.engineReview.findFirst({
    where: { itemId: item.id },
    orderBy: { createdAt: "desc" },
  });
  return NextResponse.json({
    item,
    review: parseReview(row?.content),
    createdAt: row?.createdAt?.toISOString() ?? null,
  });
}

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireUser(req);
  if ("response" in auth) return auth.response;
  const { id } = await params;

  const item = await loadOwned(id, auth.user.id);
  if (!item) return NextResponse.json({ error: "Item not found." }, { status: 404 });

  const body = (await req.json().catch(() => ({}))) as {
    refresh?: boolean;
    answers?: unknown;
  };
  const userId = auth.user.id;
  const itemId = item.id;

  // Phase 3: founder answers → lead re-plan (specialists kept, new revision).
  const answers = normalizeAnswers(body.answers);
  if (answers.length > 0 && !body.refresh) {
    const row = await prisma.engineReview.findFirst({
      where: { itemId },
      orderBy: { createdAt: "desc" },
    });
    const prev = parseReview(row?.content);
    if (!prev) {
      return NextResponse.json(
        { error: "Run the review panel before answering its questions.", retryable: false },
        { status: 409 }
      );
    }
    const gate = await checkAiAccess(userId);
    if (!gate.ok) {
      return NextResponse.json(
        { error: gate.error, retryable: false },
        { status: gate.status }
      );
    }
    try {
      const review = await reviseIdeaReview(candidateFor(item), prev, answers, { userId });
      await prisma.engineReview
        .create({ data: { itemId, content: JSON.stringify(review) } })
        .catch((err) =>
          console.warn("[review] could not cache engine revision:", err?.message ?? err)
        );
      return NextResponse.json({ review, revised: true });
    } catch (err) {
      console.error("[review] engine revise failed:", err);
      // Cached review + human reason + retryable flag instead of a hard 502.
      const reason = aiErrorMessage(err);
      const retryable = aiErrorRetryable(err);
      if (prev) {
        return NextResponse.json({
          review: prev,
          cached: true,
          revised: false,
          error: reason,
          retryable,
        });
      }
      return NextResponse.json({ error: reason, retryable }, { status: 502 });
    }
  }

  // Latest stored revision: served as the cache when refresh is false, and —
  // when the user re-runs the panel — its founder answers and revision number
  // are carried into the new run (a re-run must not discard what the founder
  // already answered).
  const latestRow = await prisma.engineReview.findFirst({
    where: { itemId },
    orderBy: { createdAt: "desc" },
  });
  const latestReview = parseReview(latestRow?.content);

  if (!body.refresh) {
    if (latestReview) return NextResponse.json({ review: latestReview, cached: true });
  }

  const gate = await checkAiAccess(userId);
  if (!gate.ok) {
    return NextResponse.json({ error: gate.error, retryable: false }, { status: gate.status });
  }

  const cand = candidateFor(item);

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (obj: unknown) => {
        try {
          controller.enqueue(sse(obj));
        } catch {
          /* client went away */
        }
      };
      // SSE comment pings keep proxies/gateways from timing out an idle
      // stream while the panel is slow.
      const ping = setInterval(() => {
        try {
          controller.enqueue(enc.encode(": ping\n\n"));
        } catch {
          /* stream closed */
        }
      }, 15000);
      try {
        const review = await runIdeaReview(cand, {
          userId,
          onProgress: (m) => send({ notice: m }),
          onAgent: (a) => send({ agent: a }),
          priorAnswers: latestReview?.answers ?? [],
          priorRevision: latestReview?.revision ?? (latestReview ? 1 : 0),
        });
        await prisma.engineReview
          .create({ data: { itemId, content: JSON.stringify(review) } })
          .catch((err) =>
            console.warn("[review] could not cache engine review:", err?.message ?? err)
          );
        send({ review });
        send({ done: true });
      } catch (err) {
        console.error("[review] engine panel failed:", err);
        const allMissed =
          err instanceof Error && err.message.startsWith("The review panel");
        const msg = allMissed ? (err as Error).message : aiErrorMessage(err);
        send({ error: msg, retryable: allMissed ? true : aiErrorRetryable(err) });
        send({ done: true });
      } finally {
        clearInterval(ping);
        try {
          controller.close();
        } catch {
          /* already closed */
        }
      }
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
