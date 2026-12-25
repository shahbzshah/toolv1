"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { apiFetch, readJson } from "@/lib/api";
import { usePageTitle } from "@/lib/usePageTitle";
import { toast } from "@/components/ui";
import ScoutComposer, { type ScoutSendOpts } from "@/components/scout/ScoutComposer";
import ScoutMarkdown from "@/components/scout/ScoutMarkdown";
import ScIcon from "@/components/scout/ScIcon";
import ResearchAgents from "@/components/scout/ResearchAgents";
import type { ResearchAgent, SourceRef } from "@/lib/scout/types";
import { sanitizeRefineLinks } from "@/lib/scout/links";
import {
  isApprovalIntent,
  looksLikeResearchAnswer,
} from "@/lib/scout/refine-handoff";

type HomeResult = { projectId: string; ideaId: string; title: string; refineUrl: string; docsUrl: string; exportUrl: string };

type ThreadMsg =
  | { id: string; role: "user"; text: string }
  | { id: string; role: "assistant"; text: string; engine?: string; result?: HomeResult | null; error?: string; sources?: SourceRef[]; agents?: ResearchAgent[] }
  | { id: string; role: "notice"; text: string };

type DigestStatus = {
  hasData: boolean;
  lastRunAt: string | null;
  selected: { meta: { shown: number; candidates: number; unseen: number; run: string; day: string } } | null;
  crawlers: Array<{ key: string; ideaCount: number }>;
};

type SseEvent = { engine?: string; token?: string; notice?: string; result?: HomeResult; sources?: SourceRef[]; agent?: ResearchAgent; error?: string; done?: boolean };

/** Numbered web sources under a research answer — each opens in a new tab. */
function SourcesBlock({ sources }: { sources?: SourceRef[] }) {
  if (!sources || sources.length === 0) return null;
  return (
    <div className="sc-sources" aria-label="Sources">
      <span className="sc-sources-title">Sources</span>
      <ol>
        {sources.map((s) => (
          <li key={s.id}>
            <a href={s.url} target="_blank" rel="noopener noreferrer" title={s.title}>
              <span className="sc-source-num">[{s.id}]</span>
              <span className="sc-source-title">{s.title}</span>
              <span className="sc-source-domain">{s.domain}</span>
            </a>
          </li>
        ))}
      </ol>
    </div>
  );
}

/**
 * Home — the Megahent orb screen: orb, greeting, glass composer, 3 starter
 * cards (Idea from your mind · Browse ideas · Narrow with AI). The composer is
 * a live AI chat (/api/scout/chat): the model answers whatever is typed, and
 * when the idea is concrete it writes the PRD — a real Project + approved Idea
 * + its PRD.md document in Docs appear, and the reply's bar offers Continue to
 * Refine / Projects (no direct jump to Docs). Every idea walks the same road:
 * 1 Ideas → 2 Refine → 3 Design → 4 Docs → 5 Export.
 */
export default function HomePage() {
  usePageTitle("Home");
  const router = useRouter();
  const [name, setName] = useState("Megah");
  const [greet, setGreet] = useState("Good Evening");
  const [status, setStatus] = useState<DigestStatus | null>(null);
  const [msgs, setMsgs] = useState<ThreadMsg[]>([]);
  const [streamText, setStreamText] = useState("");
  const [streamNotice, setStreamNotice] = useState("");
  const [streamEngine, setStreamEngine] = useState("");
  const [streamSources, setStreamSources] = useState<SourceRef[]>([]);
  const [streamAgents, setStreamAgents] = useState<ResearchAgent[]>([]);
  const [streaming, setStreaming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [refineBusy, setRefineBusy] = useState(false);
  const [handoffError, setHandoffError] = useState("");
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const h = new Date().getHours();
    setGreet(h < 12 ? "Good Morning" : h < 18 ? "Good Afternoon" : "Good Evening");
  }, []);

  useEffect(() => {
    (async () => {
      try {
        const res = await apiFetch("/api/me/profile", undefined, { redirectOn401: false });
        const j = (await readJson(res)) as { profile?: { name?: string | null } } | null;
        const n = j?.profile?.name;
        if (typeof n === "string" && n.trim()) setName(n.trim().split(/\s+/)[0]);
      } catch {
        /* keep the default greeting name */
      }
    })();
    (async () => {
      try {
        const res = await apiFetch("/api/scout/digests", undefined, { redirectOn401: false });
        const j = (await readJson(res)) as DigestStatus | null;
        if (j && Array.isArray(j.crawlers)) setStatus(j);
      } catch {
        /* status line falls back to the static note */
      }
    })();
  }, []);
  useEffect(() => {
    if (!streaming) return;
    const t = window.setInterval(() => endRef.current?.scrollIntoView({ block: "end" }), 350);
    return () => window.clearInterval(t);
  }, [streaming]);

  const onSend = useCallback(async (text: string, opts: ScoutSendOpts) => {
    // The whole thread so far goes to the model, so it answers in context.
    const history = msgs
      .filter((m): m is Extract<ThreadMsg, { role: "user" | "assistant" }> => m.role !== "notice")
      .map((m) => ({ role: m.role, content: m.text }))
      .filter((m) => m.content.trim());
    setBusy(true);
    setMsgs((m) => [...m, { id: `u${Date.now()}`, role: "user", text }]);
    setStreaming(true);
    setStreamText("");
    setStreamNotice("");
    setStreamEngine("");
    setStreamSources([]);
    setStreamAgents([]);
    let acc = "";
    let engine = "";
    let result: HomeResult | null = null;
    let sources: SourceRef[] = [];
    let agents: ResearchAgent[] = [];
    try {
      const res = await apiFetch("/api/scout/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: text, history, web: opts.web, attach: opts.attach }),
      });
      if (!res.ok || !res.body) {
        const j = (await res.json().catch(() => null)) as { error?: string } | null;
        throw new Error(j?.error || `HTTP ${res.status}`);
      }
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let idx: number;
        while ((idx = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, idx).trim();
          buf = buf.slice(idx + 1);
          if (!line.startsWith("data:")) continue;
          let ev: SseEvent = {};
          try {
            ev = JSON.parse(line.slice(5).trim()) as SseEvent;
          } catch {
            continue;
          }
          if (ev.engine) {
            engine = ev.engine;
            setStreamEngine(engine);
          }
          if (ev.token) {
            acc += ev.token;
            setStreamText(acc);
          }
          if (ev.notice) setStreamNotice(ev.notice);
          if (ev.sources) {
            sources = ev.sources;
            setStreamSources(ev.sources);
          }
          if (ev.agent) {
            const nextAgent = ev.agent;
            const idx = agents.findIndex((a) => a.id === nextAgent.id);
            agents = idx >= 0 ? agents.map((a, i) => (i === idx ? nextAgent : a)) : [...agents, nextAgent];
            setStreamAgents(agents);
          }
          if (ev.result) result = ev.result;
          if (ev.error) throw new Error(ev.error);
        }
      }
      if (!acc && !result) throw new Error("No reply came back — try again.");
      setMsgs((m) => [
        ...m,
        {
          id: `a${Date.now()}`,
          role: "assistant",
          text: acc,
          engine,
          result,
          sources: sources.length ? sources : undefined,
          agents: agents.length ? agents : undefined,
        },
      ]);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Something went wrong.";
      toast(msg);
      if (acc) {
        setMsgs((m) => [
          ...m,
          {
            id: `a${Date.now()}`,
            role: "assistant",
            text: acc,
            engine,
            result: null,
            error: msg,
            sources: sources.length ? sources : undefined,
            agents: agents.length ? agents : undefined,
          },
        ]);
      } else {
        setMsgs((m) => [...m, { id: `n${Date.now()}`, role: "notice", text: msg }]);
      }
    } finally {
      setStreaming(false);
      setStreamText("");
      setStreamNotice("");
      setStreamEngine("");
      setStreamSources([]);
      setStreamAgents([]);
      setBusy(false);
    }
  }, [msgs]);

  function focusComposer() {
    document.querySelector<HTMLTextAreaElement>(".sc-composer-area")?.focus();
  }

  /** One click from research findings/approval → Refine with features prefilled. */
  async function refineFromChat() {
    if (refineBusy) return;
    setHandoffError("");
    setRefineBusy(true);
    try {
      const thread = msgs.flatMap((m) => {
        if (m.role === "notice") return [];
        return [
          {
            role: m.role,
            content: m.text,
            ...(m.role === "assistant" && m.sources?.length
              ? {
                  sources: m.sources.map((s) => ({
                    id: s.id,
                    title: s.title,
                    url: s.url,
                    domain: s.domain,
                  })),
                }
              : {}),
          },
        ];
      });
      const res = await apiFetch("/api/scout/refine", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ messages: thread }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        refineUrl?: string;
        error?: string;
      };
      if (!res.ok || !data.refineUrl) {
        throw new Error(data.error || "Could not prepare Refine from this chat.");
      }
      router.push(data.refineUrl);
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : "Could not prepare Refine from this chat.";
      setHandoffError(msg);
      toast(msg, "error");
    } finally {
      setRefineBusy(false);
    }
  }


  // "Find ideas" in the composer: hand the keyword to Ideas, which scans the Play Store for it.
  function findIdeas(keyword: string) {
    router.push(`/ideas?probe=${encodeURIComponent(keyword)}`);
  }


  const meta = status?.selected?.meta;
  const shownNote = status
    ? meta
      ? `${meta.candidates} candidates · ${meta.shown}/10 shown · run ${meta.run || meta.day}`
      : "Today's digest isn't ready yet — run a crawl to see fresh ideas"
    : "AI chat · ideas from the morning crawl land in Ideas";

  const assistantMsgs = msgs.filter(
    (m): m is Extract<ThreadMsg, { role: "assistant" }> => m.role === "assistant"
  );
  const lastAssistant = assistantMsgs.length
    ? assistantMsgs[assistantMsgs.length - 1]
    : null;
  const hasResearchFindings = assistantMsgs.some((m) =>
    looksLikeResearchAnswer(m.text, !!m.sources?.length, !!m.agents?.length)
  );
  const hasApprovalIntent = msgs.some(
    (m) => m.role === "user" && isApprovalIntent(m.text)
  );
  const readyForRefine =
    !streaming &&
    !!lastAssistant &&
    !lastAssistant.result &&
    (hasResearchFindings || hasApprovalIntent);
  const refineAnchorId = readyForRefine && lastAssistant ? lastAssistant.id : null;

  const empty = msgs.length === 0 && !streaming;

  return (
    <main className="w-full px-4 md:px-6">
      <div className="sc-page" style={{ maxWidth: 840 }}>
        {empty ? (
          <div className="sc-home">
            <div className="sc-orb-wrap" aria-hidden="true">
              <div className="sc-orb-halo" />
              <div className="sc-orb-sphere" />
            </div>
            <h1 className="sc-greeting">
              {greet}, {name}.
            </h1>
            <p className="sc-greeting-sub">What do you want to build today?</p>
            <div className="w-full">
              <ScoutComposer
                onSend={onSend}
                busy={busy}
                autoFocus
                allowFindIdeas
                onFindIdeas={findIdeas}
              />
            </div>
            <div className="sc-starters">
              <button type="button" className="sc-starter sc-glass" onClick={focusComposer}>
                <span className="sc-starter-top">
                  <b>Idea from your mind</b>
                  <ScIcon name="file" />
                </span>
                <span className="sc-starter-sub">
                  Chat your idea through with the AI — when it is concrete, PRD.md lands in Docs and the project starts at Refine.
                </span>
              </button>
              <button type="button" className="sc-starter sc-glass" onClick={() => router.push("/ideas")}>
                <span className="sc-starter-top">
                  <b>Browse ideas</b>
                  <ScIcon name="spark" />
                </span>
                <span className="sc-starter-sub">
                  One inbox from every source — the morning crawl, Play Store scans and news feeds.
                </span>
              </button>
              <button type="button" className="sc-starter sc-glass" onClick={() => router.push("/ideas?narrow=1")}>
                <span className="sc-starter-top">
                  <b>Narrow with AI</b>
                  <ScIcon name="chat" />
                </span>
                <span className="sc-starter-sub">
                  Chat the ideas down until one fits — then turn it into a PRD.
                </span>
              </button>
            </div>

            <p className="sc-home-note">
              {shownNote} · <Link href="/ideas">Ideas</Link> · <Link href="/projects">Projects</Link>
            </p>
          </div>
        ) : (
          <div className="sc-home" style={{ justifyContent: "flex-start", minHeight: "auto", paddingTop: 14 }}>
            <div className="sc-chat-head w-full">
              <span className="sc-scope-chip mind">
                <ScIcon name="file" small />
                Idea from your mind
              </span>
              <span className="sc-pool-note">1 Ideas ✓ → 2 Refine → 3 Design → 4 Docs → 5 Export</span>
              <button type="button" className="sc-btn ml-auto" onClick={() => setMsgs([])}>
                <ScIcon name="refresh" small />
                New idea
              </button>
            </div>
            <div className="sc-thread w-full">
              {msgs.map((m) => {
                if (m.role === "notice") {
                  return (
                    <div key={m.id} className="sc-notice">
                      {m.text}
                    </div>
                  );
                }
                if (m.role === "user") {
                  return (
                    <div key={m.id} className="sc-msg user">
                      <div className="sc-msg-body">{m.text}</div>
                    </div>
                  );
                }
                const result = m.result;
                return (
                  <div key={m.id} className="sc-msg assistant">
                    <span className="sc-msg-avatar" aria-hidden="true">
                      A
                    </span>
                    <div className="sc-msg-body w-full">
                      <div className="sc-msg-eng">
                        {m.engine ? <span className="sc-eng-tag">{m.engine}</span> : null}
                        {result ? <span>project created</span> : null}
                      </div>
                      <ScoutMarkdown
                        text={sanitizeRefineLinks(m.text, result?.refineUrl)}
                        sources={m.sources}
                      />
                      <ResearchAgents agents={m.agents} />
                      <SourcesBlock sources={m.sources} />
                      {m.id === refineAnchorId && !result ? (
                        <div className="sc-ready-bar sc-refine-bar" style={{ marginTop: 10 }}>
                          <b>
                            {hasResearchFindings
                              ? "Research findings ready — refine this into a buildable idea?"
                              : "Ready to turn this into your refined idea?"}
                          </b>
                          <div className="sc-ready-row">
                            <button
                              type="button"
                              className="sc-primary"
                              onClick={() => void refineFromChat()}
                              disabled={refineBusy}
                            >
                              <ScIcon name="compass" small />
                              {refineBusy ? "Preparing Refine…" : "Refine this idea →"}
                            </button>
                            <button
                              type="button"
                              className="sc-btn"
                              onClick={focusComposer}
                              disabled={refineBusy}
                            >
                              <ScIcon name="chat" small />
                              Keep researching
                            </button>
                          </div>
                        </div>
                      ) : null}
                      {result ? (
                        <div className="sc-ready-bar" style={{ marginTop: 10 }}>
                          <b>{result.title} — in your pipeline now</b>
                          <div className="sc-ready-row">
                            <button type="button" className="sc-primary" onClick={() => router.push(result.refineUrl)}>
                              <ScIcon name="compass" small />
                              Continue to Refine
                            </button>
                            <button type="button" className="sc-btn" onClick={() => router.push("/projects")}>
                              Projects
                            </button>
                          </div>
                        </div>
                      ) : null}
                      {m.error ? (
                        <p className="sc-notice" style={{ marginTop: 8 }}>
                          {m.error}
                        </p>
                      ) : null}
                    </div>
                  </div>
                );
              })}
              {streaming ? (
                <div className="sc-msg assistant">
                  <span className="sc-msg-avatar" aria-hidden="true">
                    A
                  </span>
                  <div className="sc-msg-body w-full">
                    <div className="sc-msg-eng">
                      {streamEngine ? <span className="sc-eng-tag">{streamEngine}</span> : null}
                    </div>
                    {streamNotice ? (
                      <p className="sc-notice" style={{ marginBottom: 8 }}>
                        {streamNotice}
                      </p>
                    ) : null}
                    {streamAgents.length > 0 ? <ResearchAgents agents={streamAgents} live /> : null}
                    {streamText ? (
                      <ScoutMarkdown text={streamText} sources={streamSources} />
                    ) : (
                      <p className="sc-empty">Thinking…</p>
                    )}
                    <SourcesBlock sources={streamSources} />
                  </div>
                </div>
              ) : null}
              <div ref={endRef} />
            </div>
            <div className="w-full" style={{ marginTop: 18 }}>
              {readyForRefine ? (
                <div className="sc-next-bar" role="region" aria-label="Next step: Refine">
                  <div className="sc-next-text">
                    <span className="sc-next-label">Next: Refine</span>
                    <span>
                      Research findings stay with this chat — one click prefills the idea,
                      features and audience in Refine.
                    </span>
                  </div>
                  <button
                    type="button"
                    className="sc-primary"
                    onClick={() => void refineFromChat()}
                    disabled={refineBusy}
                  >
                    <ScIcon name="compass" small />
                    {refineBusy ? "Preparing Refine…" : "Next: Refine"}
                  </button>
                </div>
              ) : null}
              {handoffError ? (
                <p className="sc-notice" role="alert" style={{ marginBottom: 8 }}>
                  {handoffError}
                </p>
              ) : null}
              <ScoutComposer
                onSend={onSend}
                busy={busy}
                placeholder="Add details — who pays, how money moves, what the MVP is…"
              />
            </div>
          </div>
        )}
      </div>
    </main>
  );
}
