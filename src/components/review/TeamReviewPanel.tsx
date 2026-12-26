"use client";

import { useEffect, useState } from "react";
import { Expander } from "@/components/ui";
import ResearchAgents from "@/components/scout/ResearchAgents";
import { timeAgo } from "@/lib/hunter/ui";
import type {
  IdeaReview,
  IdeaReviewAgent,
  IdeaReviewAnswer,
  IdeaReviewFeature,
} from "@/lib/scout/types";

/**
 * The Idea Room review panel — shared by every source (Hunter opportunity
 * page, Idea Engine item page). Renders the agent strip, verdict, feature
 * plan (add / cut / keep with [n] source links), panel disagreements, open
 * questions and per-specialist reviews. State comes from useIdeaReview().
 */

function Icon({ name, className = "text-[20px]" }: { name: string; className?: string }) {
  return (
    <span className={`material-symbols ${className}`} aria-hidden="true">
      {name}
    </span>
  );
}

const REVIEW_VERDICT_STYLE: Record<string, string> = {
  go: "border-score-high/40 bg-score-high/10 text-score-high",
  caution: "border-score-medium/40 bg-score-medium/10 text-score-medium",
  stop: "border-score-low/40 bg-score-low/10 text-score-low",
};

export function reviewVerdictCls(v: string): string {
  return REVIEW_VERDICT_STYLE[v] ?? REVIEW_VERDICT_STYLE.caution;
}

function featureActionMeta(a: IdeaReviewFeature["action"]): {
  label: string;
  cls: string;
  icon: string;
} {
  if (a === "cut") {
    return { label: "Cut", cls: "border-score-low/40 bg-score-low/10 text-score-low", icon: "remove" };
  }
  if (a === "keep") {
    return { label: "Keep", cls: "border-border bg-muted text-foreground", icon: "check" };
  }
  return { label: "Add", cls: "border-score-high/40 bg-score-high/10 text-score-high", icon: "add" };
}

function CiteRefs({ ids, sources }: { ids?: number[]; sources: IdeaReview["sources"] }) {
  if (!ids || ids.length === 0) return null;
  return (
    <span className="ml-1 inline-flex items-center gap-1 whitespace-nowrap">
      {ids.map((id) => {
        const s = sources.find((x) => x.id === id);
        return s ? (
          <a
            key={id}
            href={s.url}
            target="_blank"
            rel="noopener noreferrer"
            title={s.title}
            className="font-mono text-[11px] text-primary hover:underline"
          >
            [{id}]
          </a>
        ) : null;
      })}
    </span>
  );
}

export default function TeamReviewPanel({
  review,
  reviewing,
  revising = false,
  agents,
  notice,
  startedAt,
  error,
  errorRetryable = true,
  onRun,
  onAnswer,
  onRetry,
}: {
  review: IdeaReview | null;
  reviewing: boolean;
  /** True while the lead re-plans from the founder's answers. */
  revising?: boolean;
  agents: IdeaReviewAgent[];
  /** Latest server progress line ("3 of 5 specialist reviews in…"). */
  notice?: string;
  /** Epoch ms when the running review started — drives the elapsed timer. */
  startedAt?: number | null;
  error: string;
  /** False when a blind retry won't help (auth/model settings, quota). */
  errorRetryable?: boolean;
  onRun: () => void;
  /** Phase 3: submit answers to the open questions → plan revision. */
  onAnswer?: (answers: IdeaReviewAnswer[]) => void;
  /** Manual Retry for the error card — repeats the last failed action once. */
  onRetry?: () => void;
}) {
  const cites = review?.sources ?? [];
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const filled = (review?.questions ?? [])
    .map((q) => ({ question: q, answer: (drafts[q] ?? "").trim() }))
    .filter((a) => a.answer.length > 0);
  const busy = reviewing || revising;
  // Honest timing: count real elapsed seconds while a run is in flight
  // instead of promising a fixed duration.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!busy) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [busy]);
  const elapsed = busy && startedAt ? Math.max(0, Math.floor((now - startedAt) / 1000)) : 0;
  const elapsedLabel = `${Math.floor(elapsed / 60)}:${String(elapsed % 60).padStart(2, "0")}`;
  const submitAnswers = () => {
    if (!onAnswer || filled.length === 0) return;
    onAnswer(filled);
  };
  return (
    <section className="space-y-4 border-t border-border pt-5 md:pt-6">
      <div className="border-b border-border pb-3">
        <span className="label-caps text-muted-foreground">Team review</span>
        <div className="mt-1 flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
          <div className="flex items-start gap-3">
            <Icon name="groups" className="mt-0.5 text-primary text-[22px]" />
            <div>
              <h2 className="font-serif text-xl font-semibold text-foreground">Review panel</h2>
              <p className="mt-0.5 text-sm text-muted-foreground">
                Five specialists review this idea with live sources, then a lead merges their
                feature plan, disagreements and open questions.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onRun}
            disabled={reviewing}
            className="btn-secondary inline-flex min-h-[40px] shrink-0 items-center gap-2"
          >
            <Icon
              name={reviewing ? "hourglass_top" : "auto_awesome"}
              className={`text-[16px] ${reviewing ? "animate-pulse" : ""}`}
            />
            {reviewing ? "Panel reviewing…" : review ? "Re-run review" : "Review with the team"}
          </button>
        </div>
      </div>

      <ResearchAgents agents={agents} live={reviewing} title="Review panel" />
      {reviewing && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted-foreground">
          <span className="flex items-center gap-2">
            <Icon name="psychology" className="text-primary text-[18px]" />
            {notice || "Spinning up the panel — specialists are checking sources…"}
          </span>
          {startedAt ? (
            <span className="font-mono text-[11px]">
              {elapsedLabel} elapsed · typically 1.5–3 min; a slow AI can take longer — keep
              this tab open.
            </span>
          ) : null}
        </div>
      )}
      {error && (
        <div
          role="alert"
          data-testid="review-error-card"
          className="flex flex-col gap-3 rounded-lg border border-score-low/35 bg-score-low/10 px-4 py-3 sm:flex-row sm:items-start sm:justify-between"
        >
          <div className="flex min-w-0 items-start gap-2.5">
            <Icon name="error" className="mt-0.5 shrink-0 text-score-low text-[20px]" />
            <div className="min-w-0">
              <p className="text-sm font-medium text-score-low">
                The review panel couldn&apos;t finish
              </p>
              <p className="mt-0.5 text-sm leading-relaxed text-foreground">{error}</p>
              <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                {errorRetryable
                  ? "Nothing retries on its own — press Retry to send one more run."
                  : "Pressing Retry won't help until that is fixed in Settings → AI."}
                {review ? " Your last review below is unchanged." : ""}
              </p>
            </div>
          </div>
          {onRetry && (
            <button
              type="button"
              onClick={onRetry}
              disabled={busy}
              className="btn-secondary inline-flex min-h-[40px] shrink-0 items-center gap-2 self-start"
            >
              <Icon
                name={busy ? "hourglass_top" : "refresh"}
                className={`text-[16px] ${busy ? "animate-pulse" : ""}`}
              />
              {busy ? "Retrying…" : "Retry review"}
            </button>
          )}
        </div>
      )}

      {review && (
        <div className="space-y-4">
          <div className={`rounded-md border px-4 py-3 ${reviewVerdictCls(review.verdict)}`}>
            <p className="flex flex-wrap items-center gap-2">
              <span className="label-caps text-muted-foreground">Panel verdict</span>
              <span className={`pill border ${reviewVerdictCls(review.verdict)}`}>
                {review.verdict.toUpperCase()}
              </span>
              <span className="font-mono text-[11px] text-muted-foreground">
                Reviewed {timeAgo(review.generatedAt)}
                {review.revision && review.revision > 1 ? ` · revision ${review.revision}` : ""}
              </span>
            </p>
            <p className="mt-1 text-sm font-medium leading-relaxed text-foreground break-words">
              {review.headline}
            </p>
          </div>

          {review.missed && review.missed.length > 0 && (
            <p className="rounded-md border border-score-medium/30 bg-score-medium/10 px-3 py-2 text-sm leading-relaxed text-foreground">
              Partial panel —{" "}
              {review.missed.map((m) => `${m.label} didn't answer (${m.reason})`).join("; ")}.
              The rest of the review below is complete.
            </p>
          )}

          {review.changes && review.changes.length > 0 && (
            <div className="rounded-md border border-primary/30 bg-primary/5 px-4 py-3">
              <p className="label-caps text-primary">What changed in this revision</p>
              <ul className="mt-1.5 space-y-1">
                {review.changes.map((c, i) => (
                  <li key={i} className="text-sm leading-relaxed text-foreground">
                    • {c}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {review.featurePlan.length > 0 && (
            <div>
              <h3 className="font-serif text-lg font-medium text-foreground">
                Recommended feature plan
              </h3>
              <ul className="mt-2 space-y-2">
                {review.featurePlan.map((f, i) => {
                  const meta = featureActionMeta(f.action);
                  return (
                    <li key={`${f.feature}-${i}`} className="flex items-start gap-2.5">
                      <span className={`pill mt-0.5 shrink-0 gap-1 border ${meta.cls}`}>
                        <Icon name={meta.icon} className="text-[14px]" />
                        {meta.label}
                      </span>
                      <span className="min-w-0">
                        <span className="text-sm font-medium text-foreground">{f.feature}</span>
                        <CiteRefs ids={f.sources} sources={cites} />
                        {f.why && (
                          <span className="block text-sm leading-relaxed text-muted-foreground">
                            {f.why}
                          </span>
                        )}
                      </span>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}

          <div>
            <h3 className="font-serif text-lg font-medium text-foreground">
              Where the panel disagrees
            </h3>
            {review.disagreements.length === 0 && (
              <p className="mt-1 text-sm leading-relaxed text-muted-foreground">
                No material disagreement between the specialists on this revision.
              </p>
            )}
            <ul className="mt-2 space-y-2.5">
              {review.disagreements.map((d, i) => (
                <li
                  key={`${d.topic}-${i}`}
                  className="rounded-md border border-border bg-background p-3"
                >
                  <p className="text-sm font-medium text-foreground">{d.topic}</p>
                  <ul className="mt-1.5 space-y-1">
                    {d.sides.map((s, j) => (
                      <li key={j} className="text-sm leading-relaxed text-muted-foreground">
                        <span className="font-mono text-[11px] uppercase text-foreground">
                          {s.agent}
                        </span>
                        {" — "}
                        {s.view}
                      </li>
                    ))}
                  </ul>
                </li>
              ))}
            </ul>
          </div>

          {review.answers && review.answers.length > 0 && (
            <div>
              <h3 className="font-serif text-lg font-medium text-foreground">Your answers</h3>
              <ul className="mt-2 space-y-2.5">
                {review.answers.map((a, i) => (
                  <li key={i} className="border-l border-border pl-3">
                    <p className="text-sm text-muted-foreground">{a.question}</p>
                    <p className="mt-0.5 text-sm font-medium leading-relaxed text-foreground">
                      {a.answer}
                    </p>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {review.questions.length > 0 && (
            <div>
              <h3 className="font-serif text-lg font-medium text-foreground">Questions for you</h3>
              <p className="mt-1 text-sm text-muted-foreground">
                Answer what you can — the lead re-plans around your answers (the specialists&apos;
                evidence is kept).
              </p>
              <ul className="mt-2 space-y-2.5">
                {review.questions.map((q, i) => (
                  <li
                    key={`${q}-${i}`}
                    className="rounded-md border border-border bg-background p-3"
                  >
                    <label className="flex items-start gap-2 text-sm leading-relaxed text-foreground">
                      <Icon name="help" className="mt-0.5 text-[16px] text-primary" />
                      <span>{q}</span>
                    </label>
                    <input
                      value={drafts[q] ?? ""}
                      onChange={(e) => setDrafts((d) => ({ ...d, [q]: e.target.value }))}
                      disabled={busy}
                      placeholder="Your answer…"
                      className="input-paper mt-2 w-full text-sm"
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          submitAnswers();
                        }
                      }}
                    />
                  </li>
                ))}
              </ul>
              <div className="mt-3 flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  onClick={submitAnswers}
                  disabled={busy || filled.length === 0 || !onAnswer}
                  className="btn-primary inline-flex min-h-[40px] items-center gap-2"
                >
                  <Icon
                    name={revising ? "hourglass_top" : "psychology_alt"}
                    className={`text-[16px] ${revising ? "animate-pulse" : ""}`}
                  />
                  {revising
                    ? "Lead is updating the plan…"
                    : filled.length > 0
                      ? `Update the plan with ${filled.length} answer${filled.length === 1 ? "" : "s"}`
                      : "Type an answer to update the plan"}
                </button>
                {revising && (
                  <span className="text-xs text-muted-foreground">
                    One re-plan call — usually 20–60 seconds.
                  </span>
                )}
              </div>
            </div>
          )}

          <div>
            <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
              <h3 className="font-serif text-lg font-medium text-foreground">
                Specialist reviews
              </h3>
              <span className="font-mono text-[11px] text-muted-foreground">
                plan revision {review.revision ?? 1}
              </span>
            </div>
            <div className="mt-1 divide-y divide-border">
              {review.agents.map((a) => (
                <Expander
                  key={a.id}
                  title={a.label}
                  badge={
                    <span className={`pill border ${reviewVerdictCls(a.verdict)}`}>
                      {a.verdict.toUpperCase()}
                    </span>
                  }
                >
                  <div className="space-y-2 pb-3 pl-1">
                    {a.summary && (
                      <p className="text-sm leading-relaxed text-muted-foreground">{a.summary}</p>
                    )}
                    {a.claims.length > 0 && (
                      <ul className="space-y-1">
                        {a.claims.map((c, i) => (
                          <li key={i} className="text-sm leading-relaxed text-foreground">
                            • {c.text}
                            <CiteRefs ids={c.sources} sources={cites} />
                          </li>
                        ))}
                      </ul>
                    )}
                    {a.features.length > 0 && (
                      <ul className="space-y-1">
                        {a.features.map((f, i) => (
                          <li key={i} className="text-sm leading-relaxed text-muted-foreground">
                            <span className="font-mono text-[11px] uppercase text-foreground">
                              {featureActionMeta(f.action).label}
                            </span>{" "}
                            {f.feature}
                            <CiteRefs ids={f.sources} sources={cites} />
                            {f.why ? ` — ${f.why}` : ""}
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                </Expander>
              ))}
            </div>
          </div>

          {review.sources.length > 0 && (
            <p className="font-mono text-[11px] leading-relaxed text-muted-foreground">
              Sources: {review.sources.slice(0, 16).map((s) => `[${s.id}] ${s.domain}`).join(" · ")}
            </p>
          )}
        </div>
      )}
    </section>
  );
}
