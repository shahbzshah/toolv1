"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { apiFetch } from "@/lib/api";
import { usePageTitle } from "@/lib/usePageTitle";
import TeamReviewPanel from "@/components/review/TeamReviewPanel";
import { useIdeaReview } from "@/components/review/useIdeaReview";

type EngineItemMeta = { id: string; title: string; url: string; sourceKey: string };

/**
 * Idea Engine item → team review page (Idea Room, phase 2). Same panel as
 * the Hunter opportunity page, fed from the item's deterministic idea brief
 * (+ AI analysis when present). Arriving here means "review this idea", so
 * with no cached review the panel starts automatically once.
 */
export default function EngineItemReviewPage({ params }: { params: { id: string } }) {
  usePageTitle("Idea review");
  const endpoint = `/api/engine/items/${params.id}/review`;
  const {
    review,
    reviewing,
    revising,
    agents,
    notice,
    startedAt,
    error,
    errorRetryable,
    run,
    answer,
    retry,
  } = useIdeaReview(endpoint);
  const [item, setItem] = useState<EngineItemMeta | null>(null);
  const autoStarted = useRef(false);

  useEffect(() => {
    let alive = true;
    apiFetch(endpoint)
      .then(async (r) =>
        r.ok ? ((await r.json()) as { item?: EngineItemMeta; review?: unknown }) : null
      )
      .then((d) => {
        if (!alive) return;
        if (d?.item) setItem(d.item);
        // First visit with no cached review: start the panel (once).
        if (d && !d.review && !autoStarted.current) {
          autoStarted.current = true;
          void run();
        }
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [endpoint, run]);

  return (
    <main className="mx-auto w-full max-w-[900px] px-4 py-6 md:px-6 md:py-8">
      <div className="mb-4 flex items-center justify-between gap-3">
        <Link
          href="/ideas"
          className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"
        >
          <span className="material-symbols text-[18px] leading-none" aria-hidden="true">
            arrow_back
          </span>
          Ideas
        </Link>
        {item?.url ? (
          <a
            href={item.url}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 text-sm font-medium text-primary hover:underline"
          >
            Open source signal
            <span className="material-symbols text-[16px] leading-none" aria-hidden="true">
              open_in_new
            </span>
          </a>
        ) : null}
      </div>
      <header className="mb-5">
        <p className="label-caps text-primary">Ideas · Team review</p>
        <h1 className="mt-1 font-serif text-2xl font-semibold tracking-tight text-foreground md:text-3xl">
          {item?.title ?? "Reviewing idea…"}
        </h1>
        {item ? (
          <p className="mt-1 font-mono text-[12px] text-muted-foreground">source: {item.sourceKey}</p>
        ) : null}
      </header>
      <TeamReviewPanel
        review={review}
        reviewing={reviewing}
        revising={revising}
        agents={agents}
        notice={notice}
        startedAt={startedAt}
        error={error}
        errorRetryable={errorRetryable}
        onRun={() => void run()}
        onAnswer={(a) => void answer(a)}
        onRetry={() => retry()}
      />
    </main>
  );
}
