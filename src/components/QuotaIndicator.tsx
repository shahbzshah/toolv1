"use client";

import { useEffect, useState } from "react";

/**
 * Compact AI quota pill (progress ring + compact used count, e.g. "108k").
 * Fetches /api/usage on mount and stays live: refetches when the tab regains
 * focus/visibility and when a page dispatches the "tt:ai-usage" event after
 * an AI call. Hides silently if the fetch fails so it can never break the
 * page. Turns amber past 150/200 and rust-red past 180/200 as a pre-429
 * warning. Used in the header and inline on Refine/Docs.
 * The full "used of quota" figure stays in the aria-label/title.
 */
export default function QuotaIndicator() {
  const [used, setUsed] = useState<number | null>(null);
  const [quota, setQuota] = useState<number | null>(null);

  useEffect(() => {
    let cancelled = false;
    const load = () => {
      fetch("/api/usage", { cache: "no-store" })
        .then((res) => (res.ok ? res.json() : Promise.reject()))
        .then((data) => {
          if (cancelled) return;
          if (typeof data?.used === "number" && typeof data?.quota === "number") {
            setUsed(data.used);
            setQuota(data.quota);
          }
        })
        .catch(() => {
          /* hide silently on failure */
        });
    };
    load();
    const onFocus = () => load();
    const onVisibility = () => {
      if (document.visibilityState === "visible") load();
    };
    const onUsage = () => load();
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("tt:ai-usage", onUsage);
    // Safety net: poll while the tab is visible so a call made from another
    // page/tab still lands here within 30 s even if no event reached us.
    const poll = window.setInterval(() => {
      if (document.visibilityState === "visible") load();
    }, 30000);
    return () => {
      cancelled = true;
      window.clearInterval(poll);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("tt:ai-usage", onUsage);
    };
  }, []);

  if (used === null || quota === null || quota <= 0) return null;

  const overRed = used >= 180;
  const overAmber = used >= 150;
  const tone = overRed
    ? "text-score-low"
    : overAmber
      ? "text-score-medium"
      : "text-muted-foreground";
  const ringTone = overRed
    ? "text-score-low"
    : overAmber
      ? "text-score-medium"
      : "text-score-high";
  const pct = Math.min(100, Math.round((used / quota) * 100));
  const compact = (n: number) =>
    n >= 1000 ? `${parseFloat((n / 1000).toFixed(1))}k` : `${n}`;

  // Progress ring geometry (r=7 in a 16x16 viewBox).
  const R = 7;
  const C = 2 * Math.PI * R;

  return (
    <span
      className="hidden items-center gap-1.5 rounded-md border border-border bg-card px-2.5 py-1.5 sm:inline-flex"
      title={`Daily AI quota — ${used} of ${quota} used (${pct}%)`}
      role="status"
      aria-label={`AI quota used today: ${used} of ${quota}`}
    >
      <svg
        width="16"
        height="16"
        viewBox="0 0 16 16"
        className="-rotate-90"
        aria-hidden="true"
      >
        <circle
          cx="8"
          cy="8"
          r={R}
          fill="none"
          strokeWidth="2"
          style={{ stroke: "var(--muted)" }}
        />
        <circle
          cx="8"
          cy="8"
          r={R}
          fill="none"
          strokeWidth="2"
          strokeLinecap="round"
          strokeDasharray={C}
          strokeDashoffset={C - (pct / 100) * C}
          className={ringTone}
          style={{ stroke: "currentColor" }}
        />
      </svg>
      <span className={`font-mono text-[11px] font-semibold ${tone}`}>
        {compact(used)}
      </span>
    </span>
  );
}
