"use client";

import { useCallback, useEffect, useState } from "react";
import { apiFetch, readJson } from "@/lib/api";
import { Spinner } from "@/components/ui";

type TrendPoint = { d: string; t: number; g: string };

type TrendDemand = {
  query: string;
  found: boolean;
  status: "ok" | "no-data" | "paused" | "disabled";
  fact: {
    query: string;
    growth: string;
    geos: string[];
    trafficLabel: string | null;
    points: TrendPoint[];
    exploreUrl: string;
  } | null;
  note: string;
  related: string[];
  exploreUrl: string;
};

const GROWTH_TONE: Record<string, string> = {
  Breakout: "bg-primary/20 text-primary",
  Rising: "bg-score-high/15 text-score-high",
  New: "bg-muted text-foreground",
  Steady: "bg-muted text-muted-foreground",
  Falling: "bg-score-low/15 text-score-low",
};

/** Tiny bar sparkline of the stored traffic buckets (no axes, no invented scale). */
function BucketBars({ points }: { points: TrendPoint[] }) {
  const max = Math.max(1, ...points.map((p) => p.t));
  return (
    <span className="inline-flex h-6 items-end gap-[3px]" aria-hidden>
      {points.slice(-14).map((p, i) => (
        <span
          key={`${p.d}-${p.g}-${i}`}
          title={`${p.d} · ${p.g} · ${p.t > 0 ? `${p.t}+` : "unknown"}`}
          className="w-1.5 rounded-sm bg-primary/60"
          style={{ height: `${Math.max(2, Math.round((p.t / max) * 22))}px` }}
        />
      ))}
    </span>
  );
}

/**
 * Demand panel (BUILD-PLAN-CLINE-GOOGLE-TRENDS Task 3). Shows Google Trends
 * demand proof for the idea's title and lets the user check any keyword.
 * Every number shown comes from stored daily traffic buckets — there are no
 * invented percentages, and "no data" is a first-class answer.
 */
export default function TrendDemandPanel({ query }: { query: string }) {
  const [demand, setDemand] = useState<TrendDemand | null>(null);
  const [checking, setChecking] = useState(false);
  const [keyword, setKeyword] = useState("");
  const [lookupBusy, setLookupBusy] = useState(false);
  const [lookup, setLookup] = useState<TrendDemand | null>(null);

  const checkTitle = useCallback(async (q: string) => {
    if (!q.trim()) return;
    setChecking(true);
    try {
      const res = await apiFetch(
        `/api/trends/demand?q=${encodeURIComponent(q.trim())}`,
        undefined,
        { redirectOn401: false }
      );
      const data = (await readJson(res)) as { demand?: TrendDemand } | null;
      if (res.ok && data?.demand) setDemand(data.demand);
    } catch {
      /* the panel simply stays empty — Refine is never blocked by Trends */
    } finally {
      setChecking(false);
    }
  }, []);

  useEffect(() => {
    if (query.trim()) void checkTitle(query);
  }, [query, checkTitle]);

  async function checkKeyword() {
    const q = keyword.trim();
    if (!q || lookupBusy) return;
    setLookupBusy(true);
    try {
      const res = await apiFetch(`/api/trends/demand?q=${encodeURIComponent(q)}`, undefined, {
        redirectOn401: false,
      });
      const data = (await readJson(res)) as { demand?: TrendDemand } | null;
      if (res.ok && data?.demand) setLookup(data.demand);
    } catch {
      setLookup({
        query: q,
        found: false,
        status: "no-data",
        fact: null,
        note: "Couldn't check demand right now — try again shortly.",
        related: [],
        exploreUrl: "",
      });
    } finally {
      setLookupBusy(false);
    }
  }

  function DemandBody({ d }: { d: TrendDemand }) {
    if (d.status === "ok" && d.fact) {
      const tone = GROWTH_TONE[d.fact.growth] ?? "bg-muted text-muted-foreground";
      return (
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center gap-2">
            {d.fact.growth && (
              <span className={`pill ${tone}`}>{d.fact.growth === "Breakout" ? "▲ Breakout" : d.fact.growth}</span>
            )}
            {d.fact.geos.map((g) => (
              <span key={g} className="pill bg-muted text-muted-foreground">
                {g}
              </span>
            ))}
            {d.fact.trafficLabel && (
              <span className="font-mono text-[11px] text-muted-foreground">
                latest bucket {d.fact.trafficLabel} searches
              </span>
            )}
            {d.fact.points.length > 0 && <BucketBars points={d.fact.points} />}
          </div>
          <p className="text-[11px] leading-relaxed text-muted-foreground">{d.note}</p>
          <p className="text-[11px] text-muted-foreground">
            Related queries: not carried by Google&apos;s public RSS feed — showing only what is real.
          </p>
          <a
            href={d.fact.exploreUrl}
            target="_blank"
            rel="noreferrer"
            className="inline-flex w-fit items-center gap-1 font-mono text-[11px] text-primary hover:underline"
          >
            <span aria-hidden className="material-symbols text-[14px] leading-none">open_in_new</span>
            Google Trends explore: {d.fact.query}
          </a>
        </div>
      );
    }
    return (
      <p className="text-[11px] leading-relaxed text-muted-foreground">
        {d.status === "paused" ? "⏸ " : ""}
        {d.note}
      </p>
    );
  }

  return (
    <section className="rounded-lg border border-border bg-card p-3.5" aria-label="Demand proof">
      <div className="flex items-center gap-2">
        <span aria-hidden className="material-symbols text-[18px] leading-none text-primary">
          trending_up
        </span>
        <h3 className="label-caps text-muted-foreground">Demand · Google Trends</h3>
        {checking && <Spinner className="h-3.5 w-3.5" />}
      </div>

      <div className="mt-2.5">
        {checking && !demand ? (
          <p className="text-[11px] text-muted-foreground">Checking demand for “{query}”…</p>
        ) : demand ? (
          <DemandBody d={demand} />
        ) : (
          <p className="text-[11px] text-muted-foreground">
            Demand for “{query}” isn&apos;t checked yet.
          </p>
        )}
      </div>

      <div className="mt-3 border-t border-border pt-3">
        <label className="flex flex-wrap items-center gap-2">
          <span className="sr-only">Check demand for a keyword</span>
          <input
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                void checkKeyword();
              }
            }}
            placeholder="Check demand for a keyword…"
            className="input-paper min-h-[34px] min-w-[180px] flex-1 text-xs"
          />
          <button
            type="button"
            onClick={() => void checkKeyword()}
            disabled={lookupBusy || keyword.trim().length < 3}
            className="btn-secondary inline-flex min-h-[34px] items-center gap-1.5 text-xs disabled:opacity-40"
          >
            {lookupBusy && <Spinner className="h-3.5 w-3.5" />}
            {lookupBusy ? "Checking…" : "Check demand"}
          </button>
        </label>
        {lookup && (
          <div className="mt-2.5">
            <p className="mb-1.5 font-mono text-[11px] text-muted-foreground">“{lookup.query}”</p>
            <DemandBody d={lookup} />
          </div>
        )}
      </div>
    </section>
  );
}
