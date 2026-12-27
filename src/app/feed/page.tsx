"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { apiFetch, readJson } from "@/lib/api";
import { usePageTitle } from "@/lib/usePageTitle";
import { Button, Card, EmptyState, LoadingState, toast } from "@/components/ui";
import { DEMAND_BAND_LABEL, type DemandBand } from "@/lib/demand";

type FeedItem = {
  id: string;
  sourceKey: string;
  title: string;
  url: string;
  summary: string | null;
  publishedAt: string | null;
  fetchedAt: string;
  platformHint: string | null;
  signalScore: number;
  demandPercent: number;
  demandBand: DemandBand;
  status: string;
  ideaBrief: { idea?: string; category?: string; problem?: string } | null;
};

type TrendSpike = {
  id: string;
  query: string;
  growth: string;
  geos: string[];
  score: number;
  summary?: string | null;
  fetchedAt?: string | null;
};

const BAND_CLASS: Record<DemandBand, string> = {
  booming: "text-score-high",
  rising: "text-score-medium",
  watch: "text-muted-foreground",
};

function platformLabel(hint: string | null): string {
  if (hint === "mobile") return "Android APK";
  if (hint === "web") return "Web App";
  return "Web + APK";
}

function timeAgo(iso: string | null): string {
  if (!iso) return "";
  const mins = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.round(hours / 24)}d ago`;
}

/**
 * Auto-Pilot feed: ideas the automatic daily Engine search found,
 * auto-posted as cards with % On-Demand. Per-user standalone — every
 * user sees only their own feed. Save / build / dismiss reuse the
 * existing Engine item actions.
 */
export default function FeedPage() {
  usePageTitle("Auto-Pilot Feed");
  const router = useRouter();
  const [items, setItems] = useState<FeedItem[]>([]);
  const [spikes, setSpikes] = useState<TrendSpike[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [filter, setFilter] = useState<"all" | "web" | "mobile">("all");

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [res, spikeRes] = await Promise.all([
        apiFetch("/api/engine/items?limit=30"),
        apiFetch("/api/engine/trends/spikes", undefined, { redirectOn401: false }),
      ]);
      const data = (await readJson(res)) as { items?: FeedItem[] } | null;
      setItems(data?.items ?? []);
      if (spikeRes.ok) {
        const spikeData = (await readJson(spikeRes)) as { spikes?: TrendSpike[] } | null;
        setSpikes(spikeData?.spikes ?? []);
      }
    } catch {
      toast("Could not load the feed", "error");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function setStatus(id: string, status: string) {
    setBusyId(id);
    try {
      const res = await apiFetch(`/api/engine/items/${id}/status`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status }),
      });
      if (!res.ok) {
        toast("Could not update item", "error");
        return;
      }
      if (status === "dismissed") {
        setItems((prev) => prev.filter((it) => it.id !== id));
      } else {
        setItems((prev) => prev.map((it) => (it.id === id ? { ...it, status } : it)));
      }
    } catch {
      toast("Could not update item", "error");
    } finally {
      setBusyId(null);
    }
  }

  async function buildThis(id: string) {
    setBusyId(id);
    try {
      const res = await apiFetch(`/api/engine/items/${id}/to-refine`, { method: "POST" });
      const data = (await readJson(res)) as { refineUrl?: string; error?: string } | null;
      if (!res.ok || !data?.refineUrl) {
        toast(data?.error || "Could not create project", "error");
        return;
      }
      router.push(data.refineUrl);
    } catch {
      toast("Could not create project", "error");
    } finally {
      setBusyId(null);
    }
  }

  const visible = items.filter(
    (it) => filter === "all" || it.platformHint === filter || it.platformHint === "both"
  );

  return (
    <main className="mx-auto w-full max-w-3xl px-4 py-6">
      <header>
        <h1 className="font-serif text-3xl font-semibold">Auto-Pilot Feed</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Booming app ideas found by the automatic daily search, posted here with
          their % On-Demand. Save one, or build it straight into a project.
        </p>
      </header>

      <div className="mt-4 flex gap-2" role="tablist" aria-label="Platform filter">
        {(
          [
            ["all", "All"],
            ["web", "Web Apps"],
            ["mobile", "Android APKs"],
          ] as const
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={filter === key}
            onClick={() => setFilter(key)}
            className={`rounded-full px-3 py-1.5 text-sm transition-colors ${
              filter === key
                ? "bg-primary font-semibold text-primary-foreground"
                : "text-muted-foreground hover:bg-muted hover:text-foreground"
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {spikes.length > 0 && (
        <section className="mt-5" aria-label="Trend spikes">
          <div className="flex flex-wrap items-center gap-2">
            <span aria-hidden className="material-symbols text-[18px] leading-none text-primary">trending_up</span>
            <h2 className="font-serif text-lg font-semibold">Trend spikes</h2>
            <span className="font-mono text-[11px] text-muted-foreground">Google Trends · breakout today · max 3/day</span>
          </div>
          <div className="mt-2 flex flex-col gap-2">
            {spikes.map((s) => (
              <Card key={s.id} className="flex flex-wrap items-center justify-between gap-3 border-primary/30 p-3.5">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="pill bg-primary text-primary-foreground">▲ Breakout</span>
                    {s.geos.map((g) => (
                      <span key={g} className="pill bg-muted text-muted-foreground">{g}</span>
                    ))}
                    <h3 className="truncate font-serif text-base font-semibold">{s.query}</h3>
                  </div>
                  {s.summary && (
                    <p className="mt-1 line-clamp-2 text-xs leading-relaxed text-muted-foreground">{s.summary}</p>
                  )}
                </div>
                <Button size="sm" loading={busyId === s.id} onClick={() => void buildThis(s.id)}>
                  Refine this idea
                </Button>
              </Card>
            ))}
          </div>
        </section>
      )}

      {loading ? (
        <LoadingState />
      ) : visible.length === 0 ? (
        <EmptyState
          icon="dynamic_feed"
          title="No ideas in your feed yet"
          description="The automatic search runs daily and posts what it finds here. You can also run the Idea Engine now to fill it immediately."
          action={
            <Button onClick={() => router.push("/engine")}>Open Idea Engine</Button>
          }
        />
      ) : (
        <div className="mt-4 flex flex-col gap-3">
          {visible.map((item) => (
            <Card key={item.id} className="p-4">
              <div className="flex items-start gap-4">
                <div className="min-w-[76px] text-center">
                  <div className={`font-mono text-3xl font-bold leading-none ${BAND_CLASS[item.demandBand]}`}>
                    {item.demandPercent}%
                  </div>
                  <div className="mt-1 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                    On-Demand
                  </div>
                  <div className={`text-xs font-semibold ${BAND_CLASS[item.demandBand]}`}>
                    {DEMAND_BAND_LABEL[item.demandBand]}
                  </div>
                </div>
                <div className="min-w-0 flex-1">
                  <h2 className="font-serif text-lg font-semibold leading-snug">
                    {item.ideaBrief?.idea || item.title}
                  </h2>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    {platformLabel(item.platformHint)} · {item.sourceKey} ·{" "}
                    {timeAgo(item.publishedAt ?? item.fetchedAt)}
                    {item.status === "saved" ? " · Saved" : ""}
                  </p>
                  {(item.ideaBrief?.problem || item.summary) && (
                    <p className="mt-2 line-clamp-3 text-sm leading-relaxed text-muted-foreground">
                      {item.ideaBrief?.problem || item.summary}
                    </p>
                  )}
                  <div className="mt-3 flex flex-wrap gap-2">
                    <Button
                      size="sm"
                      loading={busyId === item.id}
                      onClick={() => void buildThis(item.id)}
                    >
                      Build this
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={busyId === item.id || item.status === "saved"}
                      onClick={() => void setStatus(item.id, "saved")}
                    >
                      {item.status === "saved" ? "Saved" : "Save"}
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={busyId === item.id}
                      onClick={() => void setStatus(item.id, "dismissed")}
                    >
                      Dismiss
                    </Button>
                    <a
                      href={item.url}
                      target="_blank"
                      rel="noreferrer"
                      className="btn-ghost px-3 py-1.5 text-sm"
                    >
                      Source
                    </a>
                  </div>
                </div>
              </div>
            </Card>
          ))}
        </div>
      )}
    </main>
  );
}
