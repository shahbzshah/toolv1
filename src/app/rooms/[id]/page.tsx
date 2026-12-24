"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useParams, useRouter } from "next/navigation";
import { apiFetch, readJson } from "@/lib/api";
import { usePageTitle } from "@/lib/usePageTitle";
import { toast } from "@/components/ui";
import ScoutComposer from "@/components/scout/ScoutComposer";
import ScoutMarkdown from "@/components/scout/ScoutMarkdown";
import ScIcon from "@/components/scout/ScIcon";
import { readScoutModel, shortModel, SCOUT_MODEL_EVENT } from "@/components/scout/ScoutModelPicker";
import type { ChatMeta, ScoutMessageDto, ScoutRoomDto } from "@/lib/scout/types";
import { sanitizeRefineLinks } from "@/lib/scout/links";

type SseEvent = { token?: string; notice?: string; error?: string; done?: boolean };

function engineLabel(meta: ChatMeta | null | undefined): string {
  if (!meta || !meta.engine) return "AI";
  if (meta.engine === "local") return "local engine"; // legacy messages from the removed engine
  const id = meta.engine.replace(/^provider:/, "");
  const name = id === "megahai" ? "Megahent AI" : id === "openai" ? "OpenAI-compatible" : id;
  return `${name}${meta.model ? ` · ${meta.model}` : ""}`;
}

/**
 * One Scout room: a private chat (only its owner can open it) over a crawler's
 * scored ideas. The AI answers every turn over the pool — shortlist cards,
 * "Lock #n", then "Generate PRD" turns the locked idea into a real Project.
 * Picking a provider model in the header switches the chat to that model.
 */
export default function RoomPage() {
  const params = useParams<{ id: string }>();
  const id = String(params?.id || "");
  const router = useRouter();
  usePageTitle("Room");

  const [room, setRoom] = useState<ScoutRoomDto | null>(null);
  const [msgs, setMsgs] = useState<ScoutMessageDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [optimistic, setOptimistic] = useState("");
  const [stream, setStream] = useState<{ text: string; notice: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [prdBusy, setPrdBusy] = useState(false);
  const [hideReady, setHideReady] = useState(false);
  const [model, setModel] = useState("");
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setModel(readScoutModel());
    const onEv = () => setModel(readScoutModel());
    const onStorage = (e: StorageEvent) => {
      if (!e.key || e.key === "scout_model") setModel(readScoutModel());
    };
    window.addEventListener(SCOUT_MODEL_EVENT, onEv);
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener(SCOUT_MODEL_EVENT, onEv);
      window.removeEventListener("storage", onStorage);
    };
  }, []);

  const load = useCallback(async () => {
    try {
      const res = await apiFetch(`/api/scout/rooms/${id}`, undefined, { redirectOn401: false });
      const j = (await readJson(res)) as { room?: ScoutRoomDto; messages?: ScoutMessageDto[]; error?: string } | null;
      if (!res.ok || !j?.room) {
        setError(j?.error || "Room not found.");
        setRoom(null);
        return;
      }
      setError("");
      setRoom(j.room);
      setMsgs(j.messages || []);
    } catch {
      setError("Could not load the room.");
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: "end" });
  }, [msgs, stream, optimistic]);

  const lastAssistant = useMemo(
    () => [...msgs].reverse().find((m) => m.role === "assistant") || null,
    [msgs]
  );
  const readyMeta = useMemo(() => {
    const meta = lastAssistant?.meta;
    return meta && meta.ready && meta.chosenUrl ? meta : null;
  }, [lastAssistant]);

  const send = useCallback(
    async (raw: string) => {
      const text = String(raw || "").trim();
      if (!text || busy || !room) return;
      setBusy(true);
      setOptimistic(text);
      setStream({ text: "", notice: "" });
      setHideReady(false);
      let acc = "";
      try {
        const res = await apiFetch(`/api/scout/rooms/${room.id}/messages`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ message: text, model }),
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
            if (ev.token) {
              acc += ev.token;
              setStream({ text: acc, notice: "" });
            }
            if (ev.notice) setStream({ text: acc, notice: ev.notice });
            if (ev.error) throw new Error(ev.error);
          }
        }
      } catch (err) {
        toast(err instanceof Error ? err.message : "Something went wrong in the room.");
      } finally {
        setStream(null);
        setOptimistic("");
        setBusy(false);
        await load();
      }
    },
    [busy, room, model, load]
  );

  async function makePrd(url: string | null | undefined) {
    if (!url) {
      toast("Nothing locked yet — say “Lock #1” or pick an idea first.");
      return;
    }
    if (prdBusy) return;
    setPrdBusy(true);
    try {
      const res = await apiFetch("/api/scout/prd", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url }),
      });
      const j = (await readJson(res)) as { refineUrl?: string; error?: string } | null;
      if (!res.ok || !j?.refineUrl) throw new Error(j?.error || "Could not create the project.");
      // Same funnel as every idea: PRD.md lands in Docs, the idea opens at
      // Refine (step 2 of 5) and walks the pipeline in order.
      toast("Project created — PRD.md is in Docs, opening Refine");
      router.push(j.refineUrl);
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not create the project.");
    } finally {
      setPrdBusy(false);
    }
  }

  async function newRoom() {
    if (!room || busy) return;
    try {
      const res = await apiFetch("/api/scout/rooms", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ scope: room.scope }),
      });
      const j = (await readJson(res)) as { room?: { id: string }; error?: string } | null;
      if (!res.ok || !j?.room?.id) throw new Error(j?.error || "Could not start a new room.");
      router.push(`/rooms/${j.room.id}`);
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not start a new room.");
    }
  }

  if (loading) {
    return (
      <main className="w-full px-4 md:px-6">
        <div className="sc-page" style={{ maxWidth: 860 }}>
          <p className="sc-empty">Loading room…</p>
        </div>
      </main>
    );
  }
  if (error || !room) {
    return (
      <main className="w-full px-4 md:px-6">
        <div className="sc-page" style={{ maxWidth: 860 }}>
          <p className="sc-empty">{error || "Room not found."}</p>
          <button type="button" className="sc-btn" onClick={() => router.push("/ideas")}>
            ← Back to Ideas
          </button>
        </div>
      </main>
    );
  }

  const isMind = room.scope === "mind";
  const chosenItem = readyMeta
    ? (readyMeta.shortlist || []).find((s) => s.url === readyMeta.chosenUrl) || null
    : null;
  const chosenTitle = chosenItem?.title || readyMeta?.chosenUrl || "";

  return (
    <main className="w-full px-4 md:px-6">
      <div className="sc-page" style={{ maxWidth: 860 }}>
        <div className="sc-chat-head">
          <button type="button" className="sc-btn" onClick={() => router.push("/ideas")}>
            ← Ideas
          </button>
          <span className={`sc-scope-chip${isMind ? " mind" : ""}`}>
            <ScIcon name={isMind ? "file" : "chat"} small />
            {room.scopeLabel}
          </span>
          <span className="sc-pool-note">
            {isMind ? "PRD writer" : `${room.poolCount} scored ideas in the pool`} · {model ? `model ${shortModel(model)}` : "default AI model"}
          </span>
          <button type="button" className="sc-btn ml-auto" onClick={newRoom} disabled={busy}>
            <ScIcon name="refresh" small />
            New room
          </button>
        </div>

        <div className="sc-thread" style={{ marginTop: 4 }}>
          {msgs.length === 0 && !optimistic && !stream ? (
            <p className="sc-empty">
              {isMind
                ? "Describe your idea in the box below — first line is enough. Every message writes a PRD and creates a Project."
                : "The room is empty. Say what you are hunting for below."}
            </p>
          ) : null}
          {msgs.map((m, i) => {
            if (m.role === "user") {
              return (
                <div key={m.id} className="sc-msg user">
                  <div className="sc-msg-body">{m.content}</div>
                </div>
              );
            }
            const meta = m.meta;
            const isLast = i === msgs.length - 1;
            const shortlist = meta?.shortlist || [];
            const chips = meta?.chips || [];
            const showChips = isLast && !busy && chips.length > 0;
            return (
              <div key={m.id} className="sc-msg assistant">
                <span className="sc-msg-avatar" aria-hidden="true">
                  A
                </span>
                <div className="sc-msg-body w-full">
                  <div className="sc-msg-eng">
                    <span className="sc-eng-tag">{engineLabel(meta)}</span>
                    {meta?.prd ? <span className="sc-eng-tag">PRD</span> : null}
                    {meta?.applied && meta.applied.length > 0 ? (
                      <span>filters: {meta.applied.join(" · ")}</span>
                    ) : null}
                  </div>
                  <ScoutMarkdown text={sanitizeRefineLinks(m.content, meta?.refineUrl)} />
                  {shortlist.length > 0 ? (
                    <div className="sc-shortlist">
                      {shortlist.map((s, idx) => (
                        <div key={s.url || idx} className="sc-sl-card">
                          <div className="sc-sl-num">#{idx + 1}</div>
                          <div className="sc-sl-main">
                            <div className="sc-sl-title">
                              <a href={s.url} target="_blank" rel="noopener noreferrer">
                                {s.title}
                              </a>
                            </div>
                            <div className="sc-sl-meta">
                              {s.total}/20 · build {s.buildSize || "?"} · {s.sourceLabel} · {s.stats}
                            </div>
                            <div className="sc-sl-why">{s.why || (s.summary || []).join(" ")}</div>
                          </div>
                          <div className="sc-sl-actions">
                            <button
                              type="button"
                              className="sc-mini go"
                              onClick={() => makePrd(s.url)}
                              disabled={prdBusy || busy}
                            >
                              Make PRD
                            </button>
                            <button
                              type="button"
                              className="sc-mini"
                              onClick={() => send(`Lock #${idx + 1}`)}
                              disabled={busy}
                            >
                              Lock #{idx + 1}
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : null}
                  {meta?.prd && meta.docsUrl ? (
                    <div className="sc-ready-bar" style={{ marginTop: 10 }}>
                      <b>{meta.title || "PRD"} — in your pipeline</b>
                      <div className="sc-ready-row">
                        {meta.refineUrl ? (
                          <button
                            type="button"
                            className="sc-primary"
                            onClick={() => router.push(String(meta.refineUrl))}
                          >
                            <ScIcon name="compass" small />
                            Continue to Refine
                          </button>
                        ) : null}
                        <button
                          type="button"
                          className="sc-btn"
                          onClick={() => router.push("/projects")}
                        >
                          Projects
                        </button>
                      </div>
                    </div>
                  ) : null}
                  {showChips ? (
                    <div className="sc-qchips">
                      {chips.map((c) => (
                        <button
                          key={c}
                          type="button"
                          className="sc-qchip"
                          onClick={() => {
                            if (/^generate prd$/i.test(c)) {
                              makePrd(meta?.chosenUrl || shortlist[0]?.url || null);
                              return;
                            }
                            send(c);
                          }}
                        >
                          {c}
                        </button>
                      ))}
                    </div>
                  ) : null}
                </div>
              </div>
            );
          })}
          {optimistic ? (
            <div className="sc-msg user">
              <div className="sc-msg-body">{optimistic}</div>
            </div>
          ) : null}
          {stream ? (
            <div className="sc-msg assistant">
              <span className="sc-msg-avatar" aria-hidden="true">
                A
              </span>
              <div className="sc-msg-body w-full">
                <div className="sc-msg-eng">
                  <span className="sc-eng-tag">{model ? shortModel(model) : "AI"}</span>
                </div>
                {stream.notice ? (
                  <p className="sc-notice" style={{ marginBottom: 8 }}>
                    {stream.notice}
                  </p>
                ) : null}
                {stream.text ? <ScoutMarkdown text={stream.text} /> : <p className="sc-empty">Thinking…</p>}
              </div>
            </div>
          ) : null}
          <div ref={endRef} />
        </div>

        {readyMeta && !hideReady && !busy ? (
          <div className="sc-ready-bar" style={{ marginTop: 14 }}>
            <b>Locked: {chosenTitle}</b>
            <div className="sc-ready-row">
              <button
                type="button"
                className="sc-primary"
                onClick={() => makePrd(readyMeta.chosenUrl)}
                disabled={prdBusy}
              >
                <ScIcon name="file" small />
                {prdBusy ? "Creating project…" : "Make PRD"}
              </button>
              <button type="button" className="sc-btn" onClick={() => setHideReady(true)}>
                Keep looking
              </button>
            </div>
          </div>
        ) : null}

        <div style={{ marginTop: 14 }}>
          <ScoutComposer
            onSend={(text) => {
              send(text);
            }}
            busy={busy}
            allowWeb={false}
            placeholder={
              isMind
                ? "Describe your idea — first line is enough…"
                : "What are you hunting for? Try “small build”, “Kenya fit”, “Lock #1”…"
            }
          />
        </div>
      </div>
    </main>
  );
}

