/**
 * Shared room/message DTO mappers for the Scout API routes. Rooms are always
 * scoped to their owner (userId) — nothing in here crosses users.
 */
import { poolFor, scopeLabel } from "./files";
import type { ChatMeta, ScoutMessageDto, ScoutRoomDto, ScoutRoomListItem } from "./types";

type RoomRow = {
  id: string;
  scope: string;
  title: string;
  model: string | null;
  createdAt: Date;
  updatedAt: Date;
};

type MessageRow = {
  id: string;
  role: string;
  content: string;
  meta: unknown;
  createdAt: Date;
};

export function toRoomDto(room: RoomRow, poolCount?: number): ScoutRoomDto {
  const count = poolCount ?? (room.scope === "mind" ? 0 : poolFor(room.scope).length);
  return {
    id: room.id,
    scope: room.scope,
    scopeLabel: scopeLabel(room.scope),
    title: room.title,
    model: room.model,
    poolCount: count,
    createdAt: room.createdAt.toISOString(),
    updatedAt: room.updatedAt.toISOString(),
  };
}

export function toMessageDto(m: MessageRow): ScoutMessageDto {
  const meta =
    m.meta && typeof m.meta === "object" && !Array.isArray(m.meta) ? (m.meta as ChatMeta) : null;
  return {
    id: m.id,
    role: m.role,
    content: m.content,
    meta,
    createdAt: m.createdAt.toISOString(),
  };
}

/** Markdown → plain text for one-line previews (links → label, drop ** ` etc.). */
function plainPreview(md: string): string {
  return String(md || "")
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/[*_`>#]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function toRoomListItem(room: RoomRow & { messages?: Array<{ content: string }> }): ScoutRoomListItem {
  const last = room.messages?.[0]?.content ?? "";
  return {
    id: room.id,
    scope: room.scope,
    scopeLabel: scopeLabel(room.scope),
    title: room.title,
    updatedAt: room.updatedAt.toISOString(),
    lastMessage: plainPreview(last).slice(0, 140),
  };
}

/** Valid scopes for a new room: "mind" or one of the crawler keys. */
export function normalizeScope(raw: unknown, allowed: string[]): string | null {
  const s = String(raw ?? "").trim().toLowerCase();
  if (!s) return "all";
  if (s === "mind") return "mind";
  return allowed.includes(s) ? s : null;
}
