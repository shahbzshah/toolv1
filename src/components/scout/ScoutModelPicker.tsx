"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { apiFetch, readJson } from "@/lib/api";
import ScIcon from "@/components/scout/ScIcon";

/** Shape of GET /api/scout/models (kept local so no server module is imported client-side). */
type ModelInfo = { id: string; name: string; available: boolean };
type ProviderInfo = { id: string; label: string; dot: string; available: boolean; note: string; models: ModelInfo[] };
type ModelList = { providers: ProviderInfo[]; default: string };

export const SCOUT_MODEL_KEY = "scout_model";
export const SCOUT_MODEL_EVENT = "scout:model";

/** Read the model the user picked (localStorage) — "" when nothing is stored (provider default). */
export function readScoutModel(): string {
  try {
    return localStorage.getItem(SCOUT_MODEL_KEY) || "";
  } catch {
    return "";
  }
}

/** Short label for a model string like "megahai:auto" → "auto". */
export function shortModel(model: string): string {
  const m = String(model || "").trim();
  if (!m || m === "local") return "default";
  const idx = m.indexOf(":");
  return idx >= 0 ? m.slice(idx + 1) : m;
}

/**
 * Header model picker for Scout rooms: every chat model the configured
 * providers answer for (Megahent AI key from Settings, or the user's own BYOK
 * key). Rooms are AI-only — with nothing picked the default model answers.
 * Selection is remembered in localStorage and announced via a window event so
 * open room pages pick it up.
 */
export default function ScoutModelPicker() {
  const [data, setData] = useState<ModelList | null>(null);
  const [selected, setSelected] = useState<string>("");
  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState("");
  const [loading, setLoading] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setSelected(readScoutModel());
  }, []);

  const load = useCallback(async (fresh = false) => {
    setLoading(true);
    try {
      const res = await apiFetch(`/api/scout/models${fresh ? "?fresh=1" : ""}`, undefined, {
        redirectOn401: false,
      });
      const j = (await readJson(res)) as ModelList | null;
      if (j && Array.isArray(j.providers)) setData(j);
    } catch {
      /* keep the previous list */
    } finally {
      setLoading(false);
    }
  }, []);

  // Load once on mount so the button shows the real default model straight
  // away (the list is cached server-side for 5 min; "Refresh models" re-probes).
  useEffect(() => {
    load(false);
  }, [load]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  function pick(value: string) {
    setSelected(value);
    try {
      localStorage.setItem(SCOUT_MODEL_KEY, value);
    } catch {
      /* storage blocked */
    }
    window.dispatchEvent(new CustomEvent(SCOUT_MODEL_EVENT, { detail: value }));
    setOpen(false);
  }

  // What the button shows: the picked model, else the provider default.
  const effective = selected || data?.default || "";
  let label = "Default model";
  let dot = "emerald";
  if (effective) {
    const idx = effective.indexOf(":");
    const pid = idx > 0 ? effective.slice(0, idx) : "";
    const mid = idx > 0 ? effective.slice(idx + 1) : effective;
    const p = data?.providers.find((x) => x.id === pid);
    label = p ? `${p.label.replace(" (BYOK)", "")} · ${mid}` : effective;
    dot = p?.dot || "emerald";
  } else if (data) {
    label = "No model configured";
    dot = "zinc";
  }

  const f = filter.trim().toLowerCase();

  return (
    <div className="sc-model-wrap" ref={wrapRef}>
      <button
        type="button"
        className="sc-model-btn"
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="menu"
        aria-expanded={open}
        title="Model for Scout rooms"
      >
        <span className={`sc-dot ${dot}`} aria-hidden />
        <span className="sc-model-label">{label}</span>
        <ScIcon name="chev" small />
      </button>
      {open && (
        <div className="sc-model-menu" role="menu">
          <input
            className="sc-select sc-model-filter"
            placeholder="Filter models…"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            aria-label="Filter models"
          />
          {(!f || "default model".includes(f)) && (
            <button
              type="button"
              role="menuitemradio"
              aria-checked={selected === ""}
              className={`sc-menu-item${selected === "" ? " sel" : ""}`}
              onClick={() => pick("")}
            >
              <span className="sc-dot emerald" aria-hidden />
              <span>Default{data?.default ? ` · ${data.default}` : ""}</span>
              <span className="sc-tag">default</span>
            </button>
          )}
          {(data?.providers || []).map((p) => {
            const models = p.models.filter((m) => !f || m.id.toLowerCase().includes(f));
            if (f && !models.length && !p.label.toLowerCase().includes(f)) return null;
            return (
              <div key={p.id}>
                <div className="sc-menu-title">
                  <span className="sc-menu-head">{p.label}</span>
                  {p.available ? <span className="sc-ready">ready</span> : null}
                </div>
                {!p.available && <p className="sc-menu-note">{p.note || "not answering"}</p>}
                {models.slice(0, 60).map((m) => {
                  const value = `${p.id}:${m.id}`;
                  return (
                    <button
                      key={value}
                      type="button"
                      role="menuitemradio"
                      aria-checked={selected === value}
                      className={`sc-menu-item${selected === value ? " sel" : ""}`}
                      onClick={() => pick(value)}
                    >
                      <span className={`sc-dot ${p.dot}`} aria-hidden />
                      <span>{m.name}</span>
                    </button>
                  );
                })}
              </div>
            );
          })}
          {loading && <p className="sc-menu-note">Checking providers…</p>}
          <div className="sc-menu-sep" />
          <button type="button" className="sc-menu-item" onClick={() => load(true)}>
            <ScIcon name="refresh" small />
            <span>Refresh models</span>
          </button>
        </div>
      )}
    </div>
  );
}

