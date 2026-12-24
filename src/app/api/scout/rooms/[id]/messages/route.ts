import { requireUser } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { poolFor, scopeLabel } from "@/lib/scout/files";
import { createPrdProject } from "@/lib/scout/project";
import { resolveScoutModel, streamProviderChat } from "@/lib/scout/providers";
import { aiSystemPrompt, brief, type HistoryMessage } from "@/lib/scout/refine";
import type { ChatMeta, PoolItem } from "@/lib/scout/types";
import { sanitizeRefineLinks } from "@/lib/scout/links";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// Make-PRD creation may draft MVP features with the AI.
export const maxDuration = 120;

type Send = (obj: unknown) => void;

/**
 * Parse the trailing ```json {"shortlist":[1],"ready":false,"chosen":null,"chips":["…"]}```
 * fence the model ends its reply with (shortlist = pool numbers, chips =
 * tappable next-step suggestions).
 */
function parseFence(
  text: string
): { shortlist: number[]; ready: boolean; chosen: number | null; chips: string[] } | null {
  const m = text.match(/```(?:json)?\s*([\s\S]*?)```\s*$/);
  if (!m) return null;
  try {
    const j = JSON.parse(m[1]) as { shortlist?: unknown; ready?: unknown; chosen?: unknown; chips?: unknown };
    return {
      shortlist: Array.isArray(j.shortlist)
        ? j.shortlist.map((n) => Number(n)).filter((n) => Number.isFinite(n))
        : [],
      ready: Boolean(j.ready),
      chosen: j.chosen == null ? null : Number(j.chosen),
      chips: Array.isArray(j.chips)
        ? j.chips
            .map((c) => String(c).trim())
            .filter((c) => c.length > 0 && c.length <= 40)
            .slice(0, 4)
        : [],
    };
  } catch {
    return null;
  }
}

/** "my idea is X" / "none of these — my idea is X" → the user's own idea text. */
const IDEA_RE =
  /^\s*(?:none of (?:these|them)\s*[—\-,.:-]*\s*)?(?:my idea is|my idea:|i want to build|i have an idea(?: for|:)?|build me)\s*([\s\S]{3,})$/i;

/** System prompt for the one-line confirmation after a PRD was created in a room. */
const PRD_CONFIRM_PROMPT = [
  "You are the idea partner inside Megah's idea app.",
  "The app has just created a project from the user's idea and written its PRD.md into Docs.",
  "Confirm in two short sentences: name the project, say PRD.md is saved in Docs, and that the next step is Refine (step 2 of 5).",
  "Do not paste or summarise the PRD. No markdown headings.",
].join("\n");

/**
 * POST /api/scout/rooms/[id]/messages — one AI chat turn in your own room (SSE).
 * Body: { message, model? }. Events: {notice}, {token}, {error}, {done:true}.
 * The assistant reply is saved (with meta: shortlist / ready / chosenUrl /
 * chips / PRD project link) before `done` — the client can re-read the room.
 * Rooms are AI-only: "<provider>:<model>" picks the model, empty falls back to
 * the configured provider's default model. There is no local-engine answer —
 * a model failure is reported as an error.
 */
export async function POST(req: Request, { params }: { params: { id: string } }) {
  const auth = await requireUser(req);
  if ("response" in auth) return auth.response;
  let body: { message?: string; model?: string };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return new Response(JSON.stringify({ error: "Bad request body." }), { status: 400 });
  }
  const message = String(body?.message ?? "").trim();
  if (!message) return new Response(JSON.stringify({ error: "Type a message first." }), { status: 400 });
  if (message.length > 4000) {
    return new Response(JSON.stringify({ error: "That message is too long — keep it under 4,000 characters." }), { status: 400 });
  }
  const model = String(body?.model ?? "").trim();

  const room = await prisma.scoutRoom.findFirst({
    where: { id: params.id, userId: auth.user.id },
    include: { messages: { orderBy: { createdAt: "asc" } } },
  });
  if (!room) return new Response(JSON.stringify({ error: "Room not found." }), { status: 404 });

  const scope = room.scope;
  const pool: PoolItem[] = scope === "mind" ? [] : poolFor(scope);
  const history: HistoryMessage[] = room.messages.map((m) => ({
    role: m.role,
    content: m.content,
    meta: (m.meta as ChatMeta | null) ?? null,
  }));
  const ownerName = auth.user.name?.trim() || undefined;
  const userId = auth.user.id;

  // Persist the user's message first, then run the turn.
  await prisma.scoutMessage.create({ data: { roomId: room.id, role: "user", content: message } });
  await prisma.scoutRoom.update({
    where: { id: room.id },
    data: { updatedAt: new Date(), model: model || room.model },
  });

  const encoder = new TextEncoder();
  const readable = new ReadableStream({
    async start(controller) {
      const send: Send = (obj) => controller.enqueue(encoder.encode(`data: ${JSON.stringify(obj)}\n\n`));
      let full = "";
      let meta: ChatMeta = {};
      try {
        const resolved = await resolveScoutModel(userId, model);
        if (!resolved.ok) {
          send({ error: resolved.reason });
        } else {
          const engine: ChatMeta = { engine: `provider:${resolved.cfg.id}`, model: resolved.modelId };
          const ownIdeaText = scope === "mind" ? message : (message.match(IDEA_RE)?.[1]?.trim() ?? "");
          if (ownIdeaText) {
          const created = await createPrdProject({
            userId,
            idea: ownIdeaText,
            ownerName,
            category: "from-idea-chat",
          });
          // "my idea is …" → Project + PRD.md exist now; the AI writes the short
          // confirmation (the PRD itself is never pasted into the chat).
          meta = {
            ...engine,
            prd: true,
            projectId: created.projectId,
            ideaId: created.ideaId,
            title: created.title,
            refineUrl: created.refineUrl,
            docsUrl: created.docsUrl,
            shortlist: [],
          };
          try {
            for await (const chunk of streamProviderChat(
              resolved.cfg,
              resolved.modelId,
              [
                { role: "system" as const, content: PRD_CONFIRM_PROMPT },
                { role: "user" as const, content: `My idea: ${ownIdeaText}\nProject: ${created.title}` },
              ],
              { temperature: 0.4, maxTokens: 160 }
            )) {
              full += chunk;
              send({ token: chunk });
            }
            if (!full.trim()) {
              send({ notice: "Project created — PRD.md is in Docs. (The model returned no text.)" });
            }
          } catch (llmErr) {
            console.error("scout room PRD confirmation failed:", llmErr);
            const why = llmErr instanceof Error ? llmErr.message : "provider error";
            send({ notice: `Project created — PRD.md is in Docs. The AI reply failed: ${why.slice(0, 140)}` });
          }
        } else {
          const msgs = [
            { role: "system" as const, content: aiSystemPrompt(scope, pool) },
            ...history.slice(-10).map((m) => ({
              role: (m.role === "user" ? "user" : "assistant") as "user" | "assistant",
              content: m.content,
            })),
            { role: "user" as const, content: message },
          ];
          let raw = "";
          let emitted = 0;
          for await (const chunk of streamProviderChat(resolved.cfg, resolved.modelId, msgs, {
            temperature: 0.4,
            maxTokens: 900,
          })) {
            raw += chunk;
            // Hide the trailing ```json fence from the visible reply.
            const cut = raw.indexOf("```");
            const visible = cut >= 0 ? raw.slice(0, cut) : raw;
            if (visible.length > emitted) {
              const delta = visible.slice(emitted);
              emitted = visible.length;
              full += delta;
              send({ token: delta });
            }
          }
          meta = { ...engine };
          const parsed = parseFence(raw);
          if (parsed) {
            const picked = parsed.shortlist
              .map((n) => pool[n - 1])
              .filter((e): e is PoolItem => Boolean(e));
            const chosen = parsed.chosen ? pool[parsed.chosen - 1] ?? null : null;
            const ready = Boolean(parsed.ready && (chosen || picked.length));
            const list = chosen ? [chosen, ...picked.filter((e) => e.url !== chosen.url)] : picked;
            meta = {
              ...engine,
              shortlist: list.slice(0, 3).map(brief),
              ready,
              chosenUrl: ready && chosen ? chosen.url : null,
              chips: ready ? [] : parsed.chips,
              applied: [],
            };
          }
          if (!full.trim()) {
            send({ error: "The model returned no visible text — try again." });
          }
        }
        }
      } catch (err) {
        console.error("scout room turn failed:", err);
        send({ error: err instanceof Error ? err.message : "Something went wrong in the room." });
      }
      try {
        const content = sanitizeRefineLinks(full.trim(), meta.refineUrl ?? null);
        if (content) {
          await prisma.scoutMessage.create({
            data: {
              roomId: room.id,
              role: "assistant",
              content,
              meta: JSON.parse(JSON.stringify(meta)),
            },
          });
          await prisma.scoutRoom.update({ where: { id: room.id }, data: { updatedAt: new Date() } });
        }
      } catch (saveErr) {
        console.error("scout room save failed:", saveErr);
        send({ error: "The reply could not be saved." });
      }
      send({ done: true, scopeLabel: scopeLabel(scope) });
      controller.close();
    },
  });

  return new Response(readable, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
    },
  });
}