"use client";

import { useCallback, useEffect, useState } from "react";
import { apiFetch } from "@/lib/api";
import type { IdeaReview, IdeaReviewAgent, IdeaReviewAnswer } from "@/lib/scout/types";

/**
 * Client state for one idea-review panel: loads the cached review (GET),
 * then runs the panel over SSE (POST { refresh: true }) collecting notices,
 * agent states and the final review. Shared by the Hunter opportunity page
 * and the Idea Engine item review page — endpoint is the only difference.
 */
export function useIdeaReview(endpoint: string) {
  const [review, setReview] = useState<IdeaReview | null>(null);
  const [reviewing, setReviewing] = useState(false);
  const [revising, setRevising] = useState(false);
  const [agents, setAgents] = useState<IdeaReviewAgent[]>([]);
  const [error, setError] = useState("");

  // Cached review for this idea (best-effort, silent failure).
  useEffect(() => {
    let alive = true;
    apiFetch(endpoint)
      .then(async (r) => (r.ok ? ((await r.json()) as { review?: IdeaReview | null }) : null))
      .then((d) => {
        if (alive && d?.review) setReview(d.review);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [endpoint]);

  const run = useCallback(async () => {
    setReviewing(true);
    setError("");
    setAgents([]);
    try {
      const res = await apiFetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
        body: JSON.stringify({ refresh: true }),
      });
      if (res.status === 401) return; // apiFetch already redirected to /login
      if (!res.ok) {
        const d = await res.json().catch(() => null);
        setError(
          typeof d?.error === "string" && d.error ? d.error : "The review panel could not run."
        );
        return;
      }
      if (!res.body) {
        setError("The review panel returned no stream.");
        return;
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
          let ev: {
            agent?: IdeaReviewAgent;
            review?: IdeaReview;
            error?: string;
          } | null = null;
          try {
            ev = JSON.parse(line.slice(5).trim());
          } catch {
            continue;
          }
          if (!ev) continue;
          if (ev.agent) {
            const agent = ev.agent;
            setAgents((prev) => {
              const i = prev.findIndex((a) => a.id === agent.id);
              if (i >= 0) {
                const next = [...prev];
                next[i] = agent;
                return next;
              }
              return [...prev, agent];
            });
          } else if (ev.review) {
            setReview(ev.review);
          } else if (ev.error) {
            setError(ev.error);
          }
        }
      }
    } catch {
      setError("The review panel could not run — try again.");
    } finally {
      setReviewing(false);
    }
  }, [endpoint]);

  // Phase 3: fold the founder's answers into the plan (one lead re-plan call).
  const answer = useCallback(
    async (answers: IdeaReviewAnswer[]) => {
      if (answers.length === 0) return;
      setRevising(true);
      setError("");
      try {
        const res = await apiFetch(endpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ answers }),
        });
        if (res.status === 401) return; // apiFetch already redirected to /login
        const j = (await res.json().catch(() => null)) as
          | { review?: IdeaReview; error?: string }
          | null;
        if (!res.ok || !j?.review) {
          setError(j?.error || "Could not update the plan from your answers.");
          return;
        }
        setReview(j.review);
      } catch {
        setError("Could not update the plan from your answers — try again.");
      } finally {
        setRevising(false);
      }
    },
    [endpoint]
  );

  return { review, reviewing, revising, agents, error, run, answer };
}

export type IdeaReviewState = ReturnType<typeof useIdeaReview>;
