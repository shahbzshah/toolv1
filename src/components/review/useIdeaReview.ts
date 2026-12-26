"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { apiFetch } from "@/lib/api";
import { notifyAiUsage } from "@/lib/ai-usage-notify";
import type { IdeaReview, IdeaReviewAgent, IdeaReviewAnswer } from "@/lib/scout/types";

/**
 * Client state for one idea-review panel: loads the cached review (GET),
 * then runs the panel over SSE (POST { refresh: true }) collecting notices,
 * agent states and the final review. Shared by the Hunter opportunity page
 * and the Idea Engine item review page — endpoint is the only difference.
 *
 * Single-flight: while a run or an answer save is in flight every further
 * run/answer/retry call is dropped, so a double click can never fire two
 * panel POSTs (the 502 storm). Failures surface as one human reason plus a
 * `retryable` flag; only a manual `retry()` sends another request — nothing
 * retries on its own, and a cached review always stays on screen.
 */
export function useIdeaReview(endpoint: string) {
  const [review, setReview] = useState<IdeaReview | null>(null);
  const [reviewing, setReviewing] = useState(false);
  const [revising, setRevising] = useState(false);
  const [agents, setAgents] = useState<IdeaReviewAgent[]>([]);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  /** Whether the last error is worth a manual Retry (false = fix Settings first). */
  const [errorRetryable, setErrorRetryable] = useState(true);
  /** Epoch ms when the current/last run started — drives the elapsed timer. */
  const [startedAt, setStartedAt] = useState<number | null>(null);
  /** Single-flight lock: one panel POST at a time, no duplicate requests. */
  const inFlight = useRef(false);
  /** What a manual Retry should repeat (the last run, or the last answers). */
  const lastAction = useRef<
    { kind: "run" } | { kind: "answer"; answers: IdeaReviewAnswer[] } | null
  >(null);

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
    if (inFlight.current) return;
    inFlight.current = true;
    lastAction.current = { kind: "run" };
    setReviewing(true);
    setError("");
    setErrorRetryable(true);
    setAgents([]);
    setNotice("Spinning up the review panel — five specialists…");
    setStartedAt(Date.now());
    let gotAnything = false;
    let finalReview = false;
    let streamError = "";
    let streamRetryable = true;
    try {
      const res = await apiFetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
        body: JSON.stringify({ refresh: true }),
      });
      if (res.status === 401) return; // apiFetch already redirected to /login
      if (!res.ok) {
        const d = (await res.json().catch(() => null)) as
          | { error?: string; retryable?: boolean }
          | null;
        const fallback =
          res.status === 504 || res.status === 502
            ? "The review panel hit the server's time limit before finishing — the AI was too slow that run. Try again."
            : "The review panel could not run — try again.";
        setError(typeof d?.error === "string" && d.error ? d.error : fallback);
        setErrorRetryable(d?.retryable !== false);
        return;
      }
      if (!res.body) {
        setError("The review panel returned no stream — try again.");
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
          if (!line.startsWith("data:")) continue; // skips ": ping" keep-alives
          let ev: {
            agent?: IdeaReviewAgent;
            notice?: string;
            review?: IdeaReview;
            error?: string;
            retryable?: boolean;
          } | null = null;
          try {
            ev = JSON.parse(line.slice(5).trim());
          } catch {
            continue;
          }
          if (!ev) continue;
          if (ev.agent) {
            gotAnything = true;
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
          } else if (ev.notice) {
            gotAnything = true;
            setNotice(ev.notice);
          } else if (ev.review) {
            gotAnything = true;
            finalReview = true;
            setReview(ev.review);
          } else if (ev.error) {
            gotAnything = true;
            streamError = ev.error;
            streamRetryable = ev.retryable !== false;
          }
        }
      }
      if (streamError) {
        setError(streamError);
        setErrorRetryable(streamRetryable);
      } else if (!finalReview) {
        setError(
          gotAnything
            ? "The review stream ended before the lead finished (most likely the server time limit — the AI was slow that run). The partial progress is above; run the review again to finish."
            : "The review stream closed before any specialist answered — usually the server time limit on a slow AI call. Try again."
        );
      }
    } catch {
      setError(
        gotAnything
          ? "The connection to the review panel dropped mid-run. Run the review again to finish."
          : "Couldn't reach the review panel — check your connection and try again."
      );
    } finally {
      setReviewing(false);
      inFlight.current = false;
      // The panel makes 6+ AI calls — move the header quota pill right away.
      notifyAiUsage();
    }
  }, [endpoint]);

  // Phase 3: fold the founder's answers into the plan (one lead re-plan call).
  const answer = useCallback(
    async (answers: IdeaReviewAnswer[]) => {
      if (answers.length === 0 || inFlight.current) return;
      inFlight.current = true;
      lastAction.current = { kind: "answer", answers };
      setRevising(true);
      setError("");
      setErrorRetryable(true);
      try {
        const res = await apiFetch(endpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ answers }),
        });
        if (res.status === 401) return; // apiFetch already redirected to /login
        const j = (await res.json().catch(() => null)) as
          | {
              review?: IdeaReview;
              revised?: boolean;
              cached?: boolean;
              error?: string;
              retryable?: boolean;
            }
          | null;
        // A cached review always stays visible — success or not.
        if (j?.review) setReview(j.review);
        if (!res.ok || !j?.review || j.revised === false || j.error) {
          setError(j?.error || "Could not update the plan from your answers.");
          setErrorRetryable(j?.retryable !== false);
          return;
        }
      } catch {
        setError("Could not update the plan from your answers — try again.");
      } finally {
        setRevising(false);
        inFlight.current = false;
        notifyAiUsage();
      }
    },
    [endpoint]
  );

  /** Manual Retry — repeats the last failed action (never fires twice). */
  const retry = useCallback(() => {
    if (inFlight.current) return;
    const last = lastAction.current;
    if (last?.kind === "answer" && last.answers.length > 0) {
      void answer(last.answers);
      return;
    }
    void run();
  }, [answer, run]);

  return {
    review,
    reviewing,
    revising,
    agents,
    notice,
    error,
    errorRetryable,
    startedAt,
    run,
    answer,
    retry,
  };
}

export type IdeaReviewState = ReturnType<typeof useIdeaReview>;
