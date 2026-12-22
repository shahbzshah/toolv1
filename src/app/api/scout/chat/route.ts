import { NextResponse } from "next/server";
import { requireUser } from "@/lib/auth";
import { checkAiAccess } from "@/lib/ai-quota";
import {
  aiErrorMessage,
  chatStream,
  getAiProviderInfo,
  type ChatMessage,
} from "@/lib/ai";
import { completeAiUsage, estimateTokens, logAiUsage } from "@/lib/usage";
import { createPrdProject } from "@/lib/scout/project";
import { runWebResearch } from "@/lib/scout/research-agents";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 180;

type Send = (obj: unknown) => void;

type Turn = { role: "user" | "assistant"; content: string };

/**
 * The Home composer ("Idea from your mind") is a real AI chat. The model
 * answers whatever is typed — greetings, questions, half-formed ideas — in
 * its own words. When the idea is concrete it appends a fenced
 * ```json {"title","idea"}``` block; the app strips that block from the reply
 * and turns it into a Project + approved Idea + PRD.md document (the same
 * pipeline every other idea walks: 1 Ideas → 2 Refine → 3 Design → 4 Docs →
 * 5 Export).
 */
const SYSTEM_PROMPT = [
  "You are the idea partner inside Megah's idea app, on the \"Idea from your mind\" screen.",
  "Talk like a sharp product partner: concrete, opinionated. Answer whatever he writes — greetings, small talk, questions, half-formed ideas — in your own words. Never say you are a script, a template or a local engine.",
  "Keep normal replies short (at most 120 words) unless WEB RESEARCH MODE below is active.",
  "",
  "WHEN AN IDEA IS READY FOR A PRD",
  "Once you have a concrete product idea — who it is for, what it does, how money moves, what the MVP is — stop asking questions and end your reply with a fenced json block exactly like:",
  "```json",
  '{"title":"Short Product Name","idea":"the whole idea in 2-3 sentences: who it is for, what it does, how money moves, the MVP","features":["concrete MVP feature","..."],"audience":"who this is for","monetization":"how money moves"}',
  "```",
  "Rules for the block:",
  "- Emit it ONLY when the idea is concrete enough to build — the user is defining THEIR OWN product. Never for greetings, questions, pure market research (\"what exists / who are the players / what are the gaps\"), or brainstorming that is still open.",
  "- \"idea\" must stand on its own: it is the text the PRD is written from.",
  "- \"features\" is 3-8 concrete MVP features. When web research was used, take them from the real products and recurring user complaints in the sources; otherwise propose the sharpest MVP scope yourself.",
  "- \"audience\" and \"monetization\" are optional one-liners when known.",
  "- The user never sees the block. Right after it the app creates the project and writes PRD.md into Docs, so say that in one short line at the end of your visible reply.",
  "- Put the block at the very end, after your visible reply.",
].join("\n");

/**
 * Added when the composer's "Search the web" toggle is on and sources exist:
 * the reply is grounded in the numbered sources and cites them inline.
 */
const RESEARCH_PROMPT = [
  "WEB RESEARCH MODE — the user turned on \"Search the web\".",
  "The user message starts with your research team's condensed findings and a numbered list of live sources ([1], [2], …) gathered by search plus page text.",
  "Rules:",
  "- Ground every factual claim in those sources and cite it inline as [1] or [2][3]. Only cite numbers that exist in the list. Never invent URLs, products or numbers.",
  "- Trust the sources over memory. If sources disagree, say so. If the sources do not answer something, say what is missing instead of guessing.",
  "- If the sources are thin or off-topic, say so in one line and then answer from general product knowledge without fake citations.",
  "- Do not write a sources list or raw URLs in your reply — the app shows the numbered sources under your answer.",
  "- Do NOT emit the {\"title\",\"idea\"} json block for market research questions — only when the user is defining their own concrete product to build. A research answer ends with the MVP feature list, not with the block.",
  "",
  "When the user is exploring an idea or a market, research it like a product analyst and cover:",
  "1. What already exists — name the real products found in the sources.",
  "2. The features users expect or praise (list them concretely).",
  "3. The gaps and complaints that create an opportunity.",
  "4. Pricing or monetization signals.",
  "5. A concrete MVP feature list to build.",
  "Use short bold headings and bullets. Be specific and opinionated, no filler. Up to ~350 words unless the user asks for less.",
].join("\n");

type IdeaFence = {
  title?: string;
  idea: string;
  features?: string[];
  audience?: string;
  monetization?: string;
};

/** Last fenced json block that carries an idea → the idea + optional features. */
function parseIdeaFence(text: string): IdeaFence | null {
  const fences = [...text.matchAll(/```(?:json)?\s*([\s\S]*?)```/g)];
  for (let i = fences.length - 1; i >= 0; i -= 1) {
    try {
      const j = JSON.parse(fences[i][1]) as {
        title?: unknown;
        idea?: unknown;
        features?: unknown;
        audience?: unknown;
        monetization?: unknown;
      };
      const idea = typeof j.idea === "string" ? j.idea.trim() : "";
      if (idea.length < 12) continue;
      const title = typeof j.title === "string" ? j.title.trim().slice(0, 120) : undefined;
      const features = Array.isArray(j.features)
        ? j.features
            .filter((f): f is string => typeof f === "string" && f.trim().length > 0)
            .map((f) => f.trim().slice(0, 140))
            .slice(0, 10)
        : [];
      const audience =
        typeof j.audience === "string" && j.audience.trim()
          ? j.audience.trim().slice(0, 200)
          : undefined;
      const monetization =
        typeof j.monetization === "string" && j.monetization.trim()
          ? j.monetization.trim().slice(0, 200)
          : undefined;
      return {
        title: title || undefined,
        idea: idea.slice(0, 4000),
        features: features.length ? features : undefined,
        audience,
        monetization,
      };
    } catch {
      /* not our block — keep looking */
    }
  }
  return null;
}

/**
 * POST /api/scout/chat — one AI chat turn for the Home composer (SSE).
 * Body: { message, history?: [{role, content}], attach?: {name, content}, web?: boolean }.
 * Events: {engine}, {notice}, {token}, {result}, {error}, {done:true}.
 */
export async function POST(req: Request) {
  const auth = await requireUser(req);
  if ("response" in auth) return auth.response;

  // Email verification + daily AI quota — checked before anything streams.
  const aiGate = await checkAiAccess(auth.user.id);
  if (!aiGate.ok) {
    return NextResponse.json({ error: aiGate.error }, { status: aiGate.status });
  }

  let body: {
    message?: string;
    history?: unknown;
    attach?: { name?: string; content?: string };
    web?: boolean;
  };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: "Bad request body." }, { status: 400 });
  }
  const message = String(body?.message ?? "").trim();
  if (!message) return NextResponse.json({ error: "Type a message first." }, { status: 400 });
  if (message.length > 6000) {
    return NextResponse.json(
      { error: "That message is too long — keep it under 6,000 characters." },
      { status: 400 }
    );
  }

  const history: Turn[] = (Array.isArray(body?.history) ? body.history : [])
    .map((t) => t as { role?: unknown; content?: unknown })
    .filter(
      (t) =>
        (t?.role === "user" || t?.role === "assistant") &&
        typeof t?.content === "string" &&
        t.content.trim()
    )
    .map((t) => ({
      role: t.role === "assistant" ? ("assistant" as const) : ("user" as const),
      content: String(t.content).slice(0, 4000),
    }))
    .slice(-12);

  const attachName =
    typeof body?.attach?.name === "string" ? body.attach.name.slice(0, 120).trim() : "";
  const attachText =
    typeof body?.attach?.content === "string" ? body.attach.content.slice(0, 12000) : "";
  const useWeb = Boolean(body?.web);
  const userId = auth.user.id;

  const engineInfo = await getAiProviderInfo(userId).catch(() => null);
  const engineLabel = engineInfo
    ? `${engineInfo.provider === "megahai" ? "Megahent AI" : "Your AI"} · ${engineInfo.model}`
    : "AI";

  const attemptId = await logAiUsage({
    userId,
    kind: "scout-chat",
    tokensIn: estimateTokens(SYSTEM_PROMPT.length + message.length + attachText.length),
  });

  const encoder = new TextEncoder();
  const readable = new ReadableStream({
    async start(controller) {
      const send: Send = (obj) =>
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(obj)}\n\n`));
      let raw = "";
      let emitted = 0;
      let full = "";
      try {
        send({ engine: engineLabel });

        let context = "";
        if (attachText) {
          context += `Attached file ${attachName || "notes"}:\n${attachText}`;
          send({ notice: `Read ${attachName || "attachment"} (${attachText.length} chars) as context.` });
        }
        // Web research (Search the web toggle): a lead plans research facets,
        // researcher agents work in parallel (web + Play Store + HN, page
        // reading, structured findings) and the writer cites the shared sources.
        let webSources: { id: number; title: string; url: string; domain: string }[] = [];
        // The research brief is also saved onto the project (preferences) when
        // this chat creates one — Refine then starts grounded in this research.
        let researchBrief = "";
        if (useWeb) {
          send({ notice: "Spinning up the research team…" });
          let researchNotices = 0;
          const research = await runWebResearch(message, {
            history,
            userId,
            onProgress: (m) => {
              researchNotices += 1;
              send({ notice: m });
            },
            onAgent: (agent) => send({ agent }),
          }).catch(() => null);
          if (research && research.sources.length) {
            context += `${context ? "\n\n" : ""}${research.context}`;
            researchBrief = research.context;
            webSources = research.sources.map((s) => ({
              id: s.id,
              title: s.title,
              url: s.url,
              domain: s.domain,
            }));
            send({ sources: webSources });
          } else if (researchNotices === 0) {
            send({ notice: "Web search returned nothing useful — answering without it." });
          }
        }

        const systemPrompt =
          useWeb && webSources.length ? `${SYSTEM_PROMPT}\n\n${RESEARCH_PROMPT}` : SYSTEM_PROMPT;

        const messages: ChatMessage[] = [
          { role: "system", content: systemPrompt },
          ...history.map((t) => ({ role: t.role, content: t.content })),
          {
            role: "user",
            content: context ? `${context}\n\n${message}` : message,
          },
        ];

        for await (const chunk of chatStream(messages, {
          temperature: 0.6,
          maxTokens: webSources.length ? 2200 : 1000,
          userId,
        })) {
          raw += chunk;
          // Hold back the trailing ```json block: the user sees only the words.
          const cut = raw.indexOf("```");
          const visible = cut >= 0 ? raw.slice(0, cut) : raw;
          if (visible.length > emitted) {
            const delta = visible.slice(emitted);
            emitted = visible.length;
            full += delta;
            send({ token: delta });
          }
        }
        await completeAiUsage(attemptId, estimateTokens(full.length));

        const fence = parseIdeaFence(raw);
        if (fence) {
          const created = await createPrdProject({
            userId,
            idea: fence.idea,
            title: fence.title,
            features: fence.features,
            targetAudience: fence.audience,
            monetization: fence.monetization,
            context:
              (
                researchBrief ||
                (attachText ? `Attached file ${attachName || "notes"}:\n${attachText.slice(0, 4000)}` : "")
              ).slice(0, 12000) || undefined,
            ownerName: auth.user.name?.trim() || undefined,
            category: "from-idea-chat",
          });
          send({
            result: {
              projectId: created.projectId,
              ideaId: created.ideaId,
              title: created.title,
              refineUrl: created.refineUrl,
              docsUrl: created.docsUrl,
              exportUrl: created.exportUrl,
            },
          });
        }
      } catch (err) {
        console.error("scout chat failed:", err);
        send({ error: aiErrorMessage(err) });
      } finally {
        send({ done: true });
        controller.close();
      }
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
