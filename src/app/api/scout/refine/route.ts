import { NextResponse } from "next/server";
import { requireUser } from "@/lib/auth";
import { trackEvent } from "@/lib/analytics";
import { createPrdProject } from "@/lib/scout/project";
import { draftIdeaFromSource } from "@/lib/refine-draft";
import {
  buildRefineHandoff,
  mergeRefineHandoff,
  type HandoffMessage,
} from "@/lib/scout/refine-handoff";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

/**
 * POST /api/scout/refine — the research chat → Refine handoff.
 * Body: { messages: [{ role, content, sources? }] }.
 * Turns the chat context (title, findings, MVP features) into a real
 * Project + approved Idea with 6–10 concrete features, a derived audience,
 * monetization and the full research transcript as Refine context. The
 * client then routes to refineUrl so the user never retypes anything.
 */
export async function POST(req: Request) {
  const auth = await requireUser(req);
  if ("response" in auth) return auth.response;

  const body = (await req.json().catch(() => ({}))) as { messages?: unknown };
  const raw = Array.isArray(body?.messages) ? body.messages : [];
  const messages: HandoffMessage[] = raw
    .map((m) => {
      const row = m as {
        role?: unknown;
        content?: unknown;
        sources?: unknown;
      };
      if (
        (row?.role !== "user" && row?.role !== "assistant") ||
        typeof row?.content !== "string" ||
        !row.content.trim()
      ) {
        return null;
      }
      const sources = Array.isArray(row.sources)
        ? row.sources
            .slice(0, 12)
            .map((s) => {
              const src = s as {
                id?: unknown;
                title?: unknown;
                url?: unknown;
                domain?: unknown;
              };
              return {
                id: typeof src?.id === "number" ? src.id : undefined,
                title: typeof src?.title === "string" ? src.title.slice(0, 200) : "",
                url: typeof src?.url === "string" ? src.url.slice(0, 500) : "",
                domain:
                  typeof src?.domain === "string" ? src.domain.slice(0, 120) : "",
              };
            })
            .filter((s) => s.title || s.url)
        : undefined;
      return {
        role: row.role,
        content: row.content.slice(0, 8000),
        ...(sources && sources.length ? { sources } : {}),
      } as HandoffMessage;
    })
    .filter((m): m is HandoffMessage => m !== null)
    .slice(-20);

  if (!messages.some((m) => m.role === "user")) {
    return NextResponse.json(
      { error: "Chat context is required before opening Refine." },
      { status: 400 }
    );
  }

  try {
    const base = buildRefineHandoff(messages);
    // Draft the refined concept with AI when possible; any failure falls back
    // to deterministic chat extraction (still 6–10 features + audience).
    const draft = await draftIdeaFromSource({
      title: base.title,
      sourceText: base.context,
      userId: auth.user.id,
      timeoutMs: 30_000,
      maxTokens: 2500,
    }).catch(() => null);
    const handoff = mergeRefineHandoff(base, draft);
    const created = await createPrdProject({
      userId: auth.user.id,
      idea: handoff.idea,
      title: handoff.title,
      features: handoff.features,
      targetAudience: handoff.targetAudience,
      monetization: handoff.monetization ?? undefined,
      context: handoff.context,
      category: "from-idea-chat",
      ownerName: auth.user.name?.trim() || undefined,
    });
    await trackEvent({
      userId: auth.user.id,
      name: "scout_refine_handoff",
      projectId: created.projectId,
      ideaId: created.ideaId,
    }).catch(() => {});
    return NextResponse.json({
      ok: true,
      ...created,
      features: handoff.features,
      targetAudience: handoff.targetAudience,
      monetization: handoff.monetization,
    });
  } catch (err) {
    console.error("scout refine handoff failed:", err);
    return NextResponse.json(
      {
        error:
          err instanceof Error && /empty idea|required|not found/i.test(err.message)
            ? err.message
            : "Could not prepare Refine from this chat — try again.",
      },
      { status: 500 }
    );
  }
}
