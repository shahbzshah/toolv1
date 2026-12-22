"use client";

import type { ResearchAgent } from "@/lib/scout/types";

/**
 * The research team strip: one row per researcher agent showing live state
 * ("reading 3 pages…" → "5 findings"). Fed by the SSE `agent` events from
 * /api/scout/chat; shown live while streaming and kept above the Sources block
 * on the finished answer.
 */
function stateText(agent: ResearchAgent): string {
  switch (agent.state) {
    case "queued":
      return "queued";
    case "searching":
      return agent.note || "searching…";
    case "reading":
      return agent.note || "reading pages…";
    case "analysing":
      return agent.note || "analysing…";
    case "done":
      if (typeof agent.findings === "number") {
        return `${agent.findings} finding${agent.findings === 1 ? "" : "s"}`;
      }
      return agent.note || "done";
    case "failed":
      return agent.note || "failed";
    default:
      return "";
  }
}

export default function ResearchAgents({
  agents,
  live = false,
  title = "Research team",
}: {
  agents?: ResearchAgent[];
  live?: boolean;
  /** Strip heading (the idea-review panel reuses this strip). */
  title?: string;
}) {
  if (!agents || agents.length === 0) return null;
  const working = agents.some((a) => a.state !== "done" && a.state !== "failed");
  return (
    <div className="sc-agents" aria-label={title}>
      <span className="sc-sources-title">
        {title}{live && working ? " · working" : ""}
      </span>
      <ul>
        {agents.map((a) => (
          <li key={a.id} className={`sc-agent state-${a.state}`}>
            <span className="sc-agent-dot" aria-hidden="true" />
            <span className="sc-agent-label">{a.label}</span>
            <span className="sc-agent-state">{stateText(a)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
