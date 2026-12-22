import { NextResponse } from "next/server";
import { requireUser } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { toMessageDto, toRoomDto } from "@/lib/scout/rooms";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/scout/rooms/[id] — one room of the signed-in user with every
 * message, oldest first. Someone else's room is a 404 (privacy).
 */
export async function GET(req: Request, { params }: { params: { id: string } }) {
  const auth = await requireUser(req);
  if ("response" in auth) return auth.response;
  try {
    const room = await prisma.scoutRoom.findFirst({
      where: { id: params.id, userId: auth.user.id },
      include: { messages: { orderBy: { createdAt: "asc" } } },
    });
    if (!room) return NextResponse.json({ error: "Room not found." }, { status: 404 });
    return NextResponse.json({ room: toRoomDto(room), messages: room.messages.map(toMessageDto) });
  } catch (err) {
    console.error("scout room read failed:", err);
    return NextResponse.json({ error: "Could not load the room." }, { status: 500 });
  }
}

/** DELETE /api/scout/rooms/[id] — delete one of your rooms (messages cascade). */
export async function DELETE(req: Request, { params }: { params: { id: string } }) {
  const auth = await requireUser(req);
  if ("response" in auth) return auth.response;
  try {
    const res = await prisma.scoutRoom.deleteMany({ where: { id: params.id, userId: auth.user.id } });
    if (!res.count) return NextResponse.json({ error: "Room not found." }, { status: 404 });
    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error("scout room delete failed:", err);
    return NextResponse.json({ error: "Could not delete the room." }, { status: 500 });
  }
}
