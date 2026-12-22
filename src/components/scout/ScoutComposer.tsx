"use client";

import { useEffect, useRef, useState } from "react";
import { toast } from "@/components/ui";
import ScIcon from "@/components/scout/ScIcon";

export type ScoutAttach = { name: string; content: string };
export type ScoutSendOpts = { web: boolean; attach: ScoutAttach | null };

const TEXT_FILE = /\.(txt|md|markdown|json|csv|js|mjs|py|html|css|sql|yml|yaml|ts|tsx|jsx)$/i;

type SpeechAlt = { transcript: string };
type SpeechResult = { 0: SpeechAlt; isFinal?: boolean };
type SpeechEvent = { resultIndex: number; results: ArrayLike<SpeechResult> };
type SpeechRecognitionLike = {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((e: SpeechEvent) => void) | null;
  onend: (() => void) | null;
  onerror: ((e: { error?: string }) => void) | null;
  start: () => void;
  stop: () => void;
};

/**
 * The Megahent glass composer: Attach · Search the web on the left, then (on
 * Home) the "Find ideas" pill — tap it and the same box becomes a keyword
 * probe that scans the Play Store through Ideas — and the green microphone
 * pill for dictation. The green button on the right sends.
 */
export default function ScoutComposer({
  onSend,
  busy,
  placeholder = "What do you want to build today?",
  autoFocus = false,
  allowFindIdeas = false,
  allowWeb = true,
  onFindIdeas,
}: {
  onSend: (text: string, opts: ScoutSendOpts) => void;
  busy: boolean;
  placeholder?: string;
  autoFocus?: boolean;
  allowFindIdeas?: boolean;
  /** Hide the "Search the web" pill where the host route ignores the flag
   * (crawler rooms) so it never looks like a working toggle. */
  allowWeb?: boolean;
  onFindIdeas?: (text: string) => void;
}) {
  const [text, setText] = useState("");
  const [web, setWeb] = useState(false);
  const [attach, setAttach] = useState<ScoutAttach | null>(null);
  const [findMode, setFindMode] = useState(false);
  const [rec, setRec] = useState(false);
  const taRef = useRef<HTMLTextAreaElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const recRef = useRef<SpeechRecognitionLike | null>(null);
  const finding = allowFindIdeas && findMode;

  useEffect(() => {
    if (autoFocus) taRef.current?.focus();
  }, [autoFocus]);

  useEffect(
    () => () => {
      try {
        recRef.current?.stop();
      } catch {
        /* ignore */
      }
    },
    []
  );

  const grow = () => {
    const ta = taRef.current;
    if (!ta) return;
    ta.style.height = "auto";
    ta.style.height = `${Math.min(200, ta.scrollHeight)}px`;
  };

  function send() {
    const t = text.trim();
    if (!t || busy) return;
    setText("");
    if (taRef.current) taRef.current.style.height = "auto";
    if (finding) {
      onFindIdeas?.(t);
      return;
    }
    const opts: ScoutSendOpts = { web, attach };
    setAttach(null);
    onSend(t, opts);
  }

  function toggleFindMode() {
    setFindMode((v) => !v);
    requestAnimationFrame(() => taRef.current?.focus());
  }

  function dictate() {
    if (rec) {
      try {
        recRef.current?.stop();
      } catch {
        /* ignore */
      }
      return;
    }
    const w = window as unknown as {
      SpeechRecognition?: new () => SpeechRecognitionLike;
      webkitSpeechRecognition?: new () => SpeechRecognitionLike;
    };
    const Ctor = w.SpeechRecognition || w.webkitSpeechRecognition;
    if (!Ctor) {
      toast("Voice input isn't available in this browser — try Chrome or Edge.");
      return;
    }
    let base = text;
    const r = new Ctor();
    r.continuous = false;
    r.interimResults = true;
    r.lang = "en-US";
    r.onresult = (e) => {
      let interim = "";
      let final = "";
      for (let i = e.resultIndex; i < e.results.length; i += 1) {
        const res = e.results[i];
        const tr = res[0]?.transcript || "";
        if (res.isFinal) final += tr;
        else interim += tr;
      }
      if (final.trim()) base = `${base ? `${base} ` : ""}${final.trim()}`;
      const next = `${base}${interim ? `${base ? " " : ""}${interim}` : ""}`;
      setText(next);
      requestAnimationFrame(grow);
    };
    r.onend = () => {
      recRef.current = null;
      setRec(false);
    };
    r.onerror = (ev) => {
      recRef.current = null;
      setRec(false);
      const code = ev?.error || "";
      const msg =
        code === "not-allowed" || code === "service-not-allowed"
          ? "Microphone permission is blocked — allow the mic in the browser and try again."
          : code === "no-speech"
            ? "Didn't hear anything — try again."
            : code === "audio-capture"
              ? "No microphone found — check your mic and try again."
              : code === "network"
                ? "Speech recognition needs an internet connection."
                : code === "aborted"
                  ? ""
                  : "Voice input failed — try again.";
      if (msg) toast(msg, "error");
    };
    recRef.current = r;
    setRec(true);
    try {
      r.start();
    } catch {
      recRef.current = null;
      setRec(false);
      toast("Couldn't start the mic — try again.", "error");
    }
  }

  function onFile(f: File | null | undefined) {
    if (!f) return;
    if (!TEXT_FILE.test(f.name)) {
      toast("Text / markdown / code files only.");
      return;
    }
    if (f.size > 5 * 1024 * 1024) {
      toast("Max 5 MB.");
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      setAttach({ name: f.name, content: String(reader.result || "").slice(0, 20000) });
      toast(`Attached ${f.name}`);
    };
    reader.readAsText(f);
  }

  return (
    <div className="sc-composer-shell">
      {attach && (
        <div className="sc-file-chip">
          <ScIcon name="clip" small />
          <span className="truncate">{attach.name}</span>
          <button type="button" onClick={() => setAttach(null)} aria-label="Remove attachment" className="ml-1">
            ×
          </button>
        </div>
      )}
      <textarea
        ref={taRef}
        className="sc-composer-area"
        rows={1}
        value={text}
        placeholder={
          finding
            ? "Find ideas — type a keyword and press Enter to scan the Play Store for it"
            : placeholder
        }
        aria-label={finding ? "Find ideas keyword" : "Message"}
        onChange={(e) => {
          setText(e.target.value);
          grow();
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            send();
          }
        }}
      />
      <div className="sc-composer-bar">
        <div className="sc-composer-left">
          {!finding && (
            <>
              <button
                type="button"
                className="sc-pill"
                onClick={() => fileRef.current?.click()}
                title="Attach a text / markdown / code file"
              >
                <ScIcon name="clip" small />
                Attach
              </button>
              {allowWeb && (
                <button
                  type="button"
                  className={`sc-pill${web ? " active web" : ""}`}
                  onClick={() => setWeb((v) => !v)}
                  aria-pressed={web}
                  title="Research the web: plan searches, read the top pages, and cite sources in the answer"
                >
                  <ScIcon name="globe" small />
                  Search the web
                </button>
              )}
            </>
          )}
          {allowFindIdeas && (
            <button
              type="button"
              className={`sc-pill${findMode ? " active find" : ""}`}
              onClick={toggleFindMode}
              aria-pressed={findMode}
              title={
                findMode
                  ? "Back to writing a PRD from your own idea"
                  : "Find ideas — scan the Play Store for a keyword"
              }
            >
              <ScIcon name="compass" small />
              Find ideas
            </button>
          )}
          {!finding && (
            <button
              type="button"
              className={`sc-pill icon sc-mic${rec ? " rec" : ""}`}
              onClick={dictate}
              aria-pressed={rec}
              aria-label={rec ? "Stop dictating" : "Dictate"}
              title={rec ? "Stop dictating" : "Dictate — speak your idea"}
            >
              <ScIcon name="mic" small />
            </button>
          )}
        </div>
        <div className="sc-composer-right">
          <button
            type="button"
            className="sc-send"
            onClick={send}
            disabled={busy || !text.trim()}
            aria-label={finding ? "Find ideas" : "Send"}
          >
            <ScIcon name={finding ? "search" : "up"} small />
          </button>
        </div>
      </div>
      <input
        ref={fileRef}
        type="file"
        className="hidden"
        accept=".txt,.md,.markdown,.json,.csv,.js,.mjs,.py,.html,.css,.sql,.yml,.yaml,.ts,.tsx,.jsx"
        onChange={(e) => {
          onFile(e.target.files?.[0]);
          e.currentTarget.value = "";
        }}
      />
    </div>
  );
}
