import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { requireUser } from "@/lib/auth";
import { checkAiAccess } from "@/lib/ai-quota";
import { aiErrorRetryable, aiErrorMessage } from "@/lib/ai";
import { getEvidencePacket, type EvidencePacket } from "@/lib/hunter/evidence";
import {
  normalizeAnswers,
  reviseIdeaReview,
  runIdeaReview,
  type IdeaCandidate,
} from "@/lib/scout/idea-review";
import type { IdeaReview } from "@/lib/scout/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// Reasoning-model gateway latency is variable: 3 waves × up to ~50 s + lead.
export const maxDuration = 300;

/**
 * GET  /api/hunter/opportunities/[id]/review — newest cached panel review.
 * POST /api/hunter/opportunities/[id]/review — run the review panel (SSE:
 *      notice / agent / review / error / done). Body: { refresh?: boolean };
 *      without refresh a cached review is returned instead of re-running.
 *
 * The panel is user-triggered and quota-gated: it costs ~6 LLM calls plus a
 * few tool lookups, so it never runs automatically on every scan result.
 */

const enc = new TextEncoder();
const sse = (obj: unknown) => enc.encode(`data: ${JSON.stringify(obj)}\n\n`);

async function loadOwned(id: string, userId: string) {
  return prisma.opportunity.findFirst({
    where: { id, scanJob: { userId } },
    include: {
      scanJob: { select: { keyword: true } },
      analyses: { orderBy: { createdAt: "desc" }, take: 1, select: { content: true } },
    },
  });
}

type OwnedOpp = NonNullable<Awaited<ReturnType<typeof loadOwned>>>;

function candidateFor(
  opp: OwnedOpp,
  packet: EvidencePacket | null,
  summary: string | null
): IdeaCandidate {
  const facts: string[] = [];
  const bits: string[] = [];
  if (opp.category) bits.push(`category ${opp.category}`);
  if (opp.rating != null) bits.push(`rating ${opp.rating}★`);
  if (opp.installs) bits.push(`${opp.installs} installs`);
  if (opp.reviewsCount != null) {
    bits.push(`${Number(opp.reviewsCount).toLocaleString("en-US")} ratings`);
  }
  if (typeof opp.score === "number") bits.push(`opportunity score ${Math.round(opp.score)}/100`);
  if (bits.length) facts.push(`Play Store: ${bits.join(" · ")}`);
  const keyword = opp.scanJob?.keyword || packet?.keyword || opp.title;
  if (opp.scanJob?.keyword) facts.push(`Scanned search keyword: "${opp.scanJob.keyword}"`);
  if (opp.summary) facts.push(`Listing summary: ${opp.summary.slice(0, 220)}`);
  if (opp.offersIap != null) {
    facts.push(
      `Play flags: offers IAP=${opp.offersIap ? "yes" : "no"}${
        opp.containsAds ? ", contains ads" : ""
      }${opp.priceText ? `, price ${opp.priceText}` : ""}`
    );
  }
  if (packet) {
    const w = packet.wedge;
    if (w) {
      facts.push(
        `Wedge audit: ${w.peersConsidered} peers, median ratings ${w.medianRatings ?? "n/a"}, wedge score ${w.wedgeScore}/100${
          w.suggestedWedges?.length
            ? `, suggested long-tail wedges: ${w.suggestedWedges.slice(0, 3).join(", ")}`
            : ""
        }`
      );
    }
    if (packet.velocity?.perDay != null) {
      facts.push(
        `Rating velocity: ${packet.velocity.perDay.toFixed(1)}/day${
          packet.velocity.delta30 != null ? `, 30-day Δ ${packet.velocity.delta30}` : ""
        }`
      );
    }
    const m = packet.monetisation;
    if (m?.line) {
      facts.push(
        `Monetisation: ${m.line}${m.priceText ? ` · app price ${m.priceText}` : ""}${
          m.iapRange ? ` · IAP ${m.iapRange}` : ""
        }${m.adSupported ? " · ads" : ""}`
      );
    }
    const themes = packet.mining?.themes ?? [];
    if (themes.length) {
      facts.push(
        `Review themes (review counts): ${themes
          .slice(0, 4)
          .map((t) => `${t.label} (${t.reviewCount})`)
          .join("; ")}`
      );
    }
    const quotes = themes.flatMap((t) => t.quotes ?? []).slice(0, 3);
    if (quotes.length) {
      facts.push(
        `Verbatim review quotes from the packet: ${quotes
          .map((q) => `"${q.text.slice(0, 150)}" (${q.stars}★)`)
          .join(" | ")}`
      );
    }
    if (packet.range?.line) facts.push(`Download estimate: ${packet.range.line}`);
    if (packet.composite) {
      facts.push(
        `Composite: ${packet.composite.score} (${packet.composite.confidence} confidence)${
          packet.composite.missing?.length
            ? ` · missing: ${packet.composite.missing.join(", ")}`
            : ""
        }`
      );
    }
    if (packet.freshness?.daysSinceUpdate != null) {
      facts.push(`Last Play update ~${packet.freshness.daysSinceUpdate} days ago`);
    }
  }
  return {
    title: opp.title,
    keyword,
    category: opp.category,
    pitch: summary || opp.summary || null,
    facts,
    unknowns: packet?.unknowns ?? [],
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

/** Build the panel candidate from the opportunity row + evidence packet + scorecard. */
async function candidateForOpportunity(opp: OwnedOpp): Promise<IdeaCandidate> {
  let packet: EvidencePacket | null = null;
  try {
    packet = await getEvidencePacket(opp.id);
  } catch {
    /* the panel can still run on the opportunity row alone */
  }
  let summary: string | null = null;
  try {
    const j = JSON.parse(opp.analyses[0]?.content ?? "null") as { summary?: unknown };
    if (typeof j?.summary === "string") summary = j.summary;
  } catch {
    /* no scorecard yet */
  }
  return candidateFor(opp, packet, summary);
}

export async function GET(req: Request, { params }: { params: { id: string } }) {
  const auth = await requireUser(req);
  if ("response" in auth) return auth.response;
  const opp = await prisma.opportunity.findFirst({
    where: { id: params.id, scanJob: { userId: auth.user.id } },
    select: { id: true },
  });
  if (!opp) return NextResponse.json({ error: "Opportunity not found." }, { status: 404 });
  const row = await prisma.opportunityReview.findFirst({
    where: { opportunityId: opp.id },
    orderBy: { createdAt: "desc" },
  });
  return NextResponse.json({
    review: parseReview(row?.content),
    createdAt: row?.createdAt?.toISOString() ?? null,
  });
}

export async function POST(req: Request, { params }: { params: { id: string } }) {
  const auth = await requireUser(req);
  if ("response" in auth) return auth.response;

  const opp = await loadOwned(params.id, auth.user.id);
  if (!opp) return NextResponse.json({ error: "Opportunity not found." }, { status: 404 });

  const body = (await req.json().catch(() => ({}))) as {
    refresh?: boolean;
    answers?: unknown;
  };
  const userId = auth.user.id;
  const opportunityId = opp.id;

  // Phase 3: founder answers → lead re-plan (specialists kept, new revision).
  const answers = normalizeAnswers(body.answers);
  if (answers.length > 0 && !body.refresh) {
    const row = await prisma.opportunityReview.findFirst({
      where: { opportunityId },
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
    const cand = await candidateForOpportunity(opp);
    try {
      const review = await reviseIdeaReview(cand, prev, answers, { userId });
      await prisma.opportunityReview
        .create({ data: { opportunityId, content: JSON.stringify(review) } })
        .catch((err) =>
          console.warn("[review] could not cache revision:", err?.message ?? err)
        );
      return NextResponse.json({ review, revised: true });
    } catch (err) {
      console.error("[review] revise failed:", err);
      // Never hard-fail when a review is already on record: return the cached
      // review plus the human reason and a retryable flag, so the page keeps
      // the review visible and shows one error card with a manual Retry.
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
  const latestRow = await prisma.opportunityReview.findFirst({
    where: { opportunityId },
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

  const cand = await candidateForOpportunity(opp);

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
        await prisma.opportunityReview
          .create({ data: { opportunityId, content: JSON.stringify(review) } })
          .catch((err) =>
            console.warn("[review] could not cache review:", err?.message ?? err)
          );
        send({ review });
        send({ done: true });
      } catch (err) {
        console.error("[review] panel failed:", err);
        const allMissed =
          err instanceof Error && err.message.startsWith("The review panel");
        const msg = allMissed ? (err as Error).message : aiErrorMessage(err);
        // Human reason + retryable flag: the client shows one error card with
        // a manual Retry (no automatic retry loop).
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

