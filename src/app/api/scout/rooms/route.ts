import { NextResponse } from "next/server";
import { requireUser } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { AIConfigError, chat } from "@/lib/ai";
import { checkAiAccess } from "@/lib/ai-quota";
import { completeAiUsage, estimateTokens, logAiUsage } from "@/lib/usage";
import { CRAWLERS, poolFor, scopeLabel } from "@/lib/scout/files";
import { resolveScoutModel } from "@/lib/scout/providers";
import { normalizeScope, toMessageDto, toRoomDto, toRoomListItem } from "@/lib/scout/rooms";
import type { ChatMeta, PoolItem } from "@/lib/scout/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const INTRO_PROMPT = [
  "You are the idea scout inside Megah's idea app, opening a room over a pool of scored ideas.",
  "Greet in one short line, list the three strongest ideas from the pool below with their score (x/20) and one clause on why, then ask what he is hunting for.",
  "Max 90 words. Plain markdown, no code fences. Never invent an idea that is not in the list.",
].join("\n");

/**
 * AI-written opener for a crawler room (top 3 from the pool). Returns null
 * when the pool is empty or the model is unavailable — the room then opens
 * empty instead of showing a scripted message.
 */
async function aiScopeIntro(
  userId: string,
  scope: string,
  pool: PoolItem[]
): Promise<{ content: string; meta: ChatMeta } | null> {
  if (!pool.length) return null;
  const gate = await checkAiAccess(userId);
  if (!gate.ok) return null;
  const top = pool
    .slice(0, 3)
    .map((e, i) => `${i + 1}. ${e.title} — ${e.total}/20 · build ${e.buildSize} · ${(e.why || "").split(".")[0]}.`)
    .join("\n");
  const attemptId = await logAiUsage({
    userId,
    kind: "scout-chat",
    tokensIn: estimateTokens(INTRO_PROMPT.length + top.length),
  });
  try {
    const content = await chat(
      [
        { role: "system", content: `${INTRO_PROMPT}\nRoom: ${scopeLabel(scope)} · ${pool.length} scored ideas in the pool.` },
        { role: "user", content: `Strongest 3 in the pool:\n${top}` },
      ],
      { temperature: 0.5, maxTokens: 260, userId }
    );
    await completeAiUsage(attemptId, estimateTokens(content.length));
    const resolved = await resolveScoutModel(userId, "");
    const meta: ChatMeta = resolved.ok
      ? { engine: `provider:${resolved.cfg.id}`, model: resolved.modelId }
      : {};
    return { content: content.trim(), meta };
  } catch (err) {
    if (!(err instanceof AIConfigError)) console.error("scout room intro failed:", err);
    return null;
  }
}

/** GET /api/scout/rooms — the signed-in user's own rooms, newest first. */
export async function GET(req: Request) {
  const auth = await requireUser(req);
  if ("response" in auth) return auth.response;
  try {
    const rooms = await prisma.scoutRoom.findMany({
      where: { userId: auth.user.id },
      orderBy: { updatedAt: "desc" },
      take: 30,
      include: { messages: { orderBy: { createdAt: "desc" }, take: 1, select: { content: true } } },
    });
    return NextResponse.json({ rooms: rooms.map(toRoomListItem) });
  } catch (err) {
    console.error("scout rooms list failed:", err);
    return NextResponse.json({ error: "Could not load your rooms." }, { status: 500 });
  }
}

/**
 * POST /api/scout/rooms — open a new private room in a scope ("mind" or a
 * crawler key). Crawler rooms start with an AI-written opener (the 3 strongest
 * ideas in the pool); with no AI available the room simply opens empty.
 * Returns { room, messages }.
 */
export async function POST(req: Request) {
  const auth = await requireUser(req);
  if ("response" in auth) return auth.response;
  let body: { scope?: string };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    body = {};
  }
  const scope = normalizeScope(body?.scope, CRAWLERS.map((c) => c.key));
  if (!scope) return NextResponse.json({ error: "Unknown crawler." }, { status: 400 });
  try {
    const pool = scope === "mind" ? [] : poolFor(scope);
    const intro = scope === "mind" ? null : await aiScopeIntro(auth.user.id, scope, pool);
    const room = await prisma.scoutRoom.create({
      data: {
        userId: auth.user.id,
        scope,
        title: scopeLabel(scope),
        messages: intro
          ? {
              create: {
                role: "assistant",
                content: intro.content,
                meta: JSON.parse(JSON.stringify(intro.meta)),
              },
            }
          : undefined,
      },
      include: { messages: { orderBy: { createdAt: "asc" } } },
    });
    return NextResponse.json({
      room: toRoomDto(room, pool.length),
      messages: room.messages.map(toMessageDto),
    });
  } catch (err) {
    console.error("scout room create failed:", err);
    return NextResponse.json({ error: "Could not open the room." }, { status: 500 });
  }
}
