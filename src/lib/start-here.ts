/**
 * START_HERE.md + REPORTS.md for every export pack.
 * The one file the user tells their builder agent to read; it orders the
 * agent through every other file, phase by phase, with a report loop.
 * Pure builder — index is generated from the actual pack file list, so
 * it never names a file that is not in the zip.
 */

const DOC_PURPOSE: Record<string, string> = {
  "REFINED_BRIEF.md": "Locked brief: pitch, audience, monetization, canonical feature list",
  "PRD.md": "Product requirements: every locked feature, screens, non-goals",
  "BRD.md": "Business requirements and success criteria",
  "TECHNICAL_SPEC.md": "Technical specification for the locked stack",
  "USER_STORIES.md": "User stories with acceptance criteria",
  "WORKFLOW.md": "User workflows and flows",
  "DATABASE_SCHEMA.md": "Database schema — tables, fields, relations",
  "API_SPEC.md": "API endpoints, auth, request/response shapes",
  "DESIGN_SYSTEM.md": "Design tokens, components, visual rules",
  "UI.md": "Screens and UI structure (match the design uploads)",
  "FOLDER_STRUCTURE.md": "Project directory tree and where new code goes",
  "RULES.md": "Coding rules + mandatory security checklist",
  "ARCHITECTURE.md": "System architecture and data flow",
  "TASKS.md": "Phased build plan — build ONE phase at a time from here",
  "DECISIONS.md": "Locked technical decisions — these are law, never swap stack",
  "VOICE_SPEC.md": "Voice/interaction specification",
  "SYNC_SPEC.md": "Offline/sync specification",
  "MASTER_PROMPT.md": "Master build prompt summarizing the whole project",
  "BUILD_GUIDE.md": "Step-by-step build playbook for this stack",
  "SITE_MAP.md": "Site/screen map derived from the docs",
  "SEO_CHECKLIST.md": "SEO checklist the shipped product must pass",
};

const READ_ORDER = [
  "REFINED_BRIEF.md", "PRD.md", "DECISIONS.md", "RULES.md",
  "ARCHITECTURE.md", "TECHNICAL_SPEC.md", "DATABASE_SCHEMA.md",
  "API_SPEC.md", "DESIGN_SYSTEM.md", "UI.md", "SITE_MAP.md",
  "WORKFLOW.md", "USER_STORIES.md", "BRD.md", "VOICE_SPEC.md",
  "SYNC_SPEC.md", "FOLDER_STRUCTURE.md", "MASTER_PROMPT.md",
  "BUILD_GUIDE.md", "SEO_CHECKLIST.md", "TASKS.md",
];

export function buildStartHere(opts: {
  ideaTitle: string;
  filePaths: string[];
  missingDocs: string[];
}): string {
  const paths = new Set(opts.filePaths);
  const docRows: string[] = [];
  let n = 0;
  for (const label of READ_ORDER) {
    const path = `docs/${label}`;
    if (!paths.has(path)) continue;
    n++;
    docRows.push(`| ${n} | \`${path}\` | ${DOC_PURPOSE[label] ?? "Project document"} |`);
  }
  const otherFiles = opts.filePaths
    .filter(
      (p) =>
        !p.startsWith("docs/") &&
        p !== "START_HERE.md" &&
        p !== "REPORTS.md" &&
        p !== "README.txt"
    )
    .sort();
  const missing =
    opts.missingDocs.length > 0
      ? `\n## Missing documents (NOT in this pack)\n\n${opts.missingDocs
          .map((m) => `- ${m}`)
          .join("\n")}\n\nDo not invent these. Note the gap in REPORTS.md and ask the owner to regenerate them.\n`
      : "";

  return `# START HERE — ${opts.ideaTitle}

You are the builder agent for this project. The owner will tell you:
**"Read START_HERE.md and follow it."** This file is your operating
instructions. Follow it exactly.

## Step 1 — Read everything before writing code

Read every document below, in this order. Do not skim, do not skip.
The locked feature list and locked technical decisions in these docs
are canonical: never drop a feature, never invent one, never swap the
stack/database/hosting for a different one.

| # | File | What it decides |
|---|------|-----------------|
${docRows.join("\n")}
${missing}
Also read, if present in this pack:
${otherFiles.map((p) => `- \`${p}\``).join("\n") || "- (no extra files)"}

Design uploads under \`uploads/\` are the visual truth for screens —
match them. Skills under \`skills/\` are your working playbooks.

After reading, state back in one short message: the locked stack, the
feature count, and the phase you will build first. Then build.

## Step 2 — Build one phase at a time

Build ONLY the next unfinished phase from \`docs/TASKS.md\`, end to end,
so the app runs after every phase. Do not jump ahead, do not build
features outside the locked list, do not add your own extras — pitch
extras to the owner in one line and wait for a yes. As soon as a task
is finished, tick its checkbox in \`docs/TASKS.md\` (\`- [ ]\` → \`- [x]\`).

## Step 3 — Verify with evidence

Before calling a phase done: run the app/tests, check the acceptance
criteria for that phase in TASKS.md, and collect real evidence (test
output, screenshot, log, live URL). "It should work" is not done.

## Step 4 — Report, every phase

Append an entry to \`REPORTS.md\` after every phase (format is in that
file): status, what was built, files changed, evidence, skipped items
with reasons, blockers, next phase. Never claim done without evidence.
Report skipped/failed items honestly — a named gap beats a silent one.

## Step 5 — Commit and push after every phase

Commit the phase's code, the ticked \`docs/TASKS.md\`, and the new
\`REPORTS.md\` entry, then push to the repo's main branch:

\`\`\`bash
git add -A
git commit -m "Phase <n>: <name>"
git push
\`\`\`

The owner's TheTool Build Progress reads the pushed repo (checked tasks in
TASKS.md, latest REPORTS.md entry, latest commit). Unpushed work shows no
progress. Never force-push and never rewrite pushed history.

## Step 6 — Resume, never restart

If you are interrupted or a new session starts: read the last entry in
\`REPORTS.md\`, then continue from the next phase. Never restart from
zero, never redo finished phases.

## Hard rules

- Locked decisions (DECISIONS.md) are law.
- Secrets/keys never go in code, docs, or reports — use .env.example names only.
- One phase, one report. Tick TASKS.md checkboxes. Commit + push after every phase.
- If docs contradict each other, follow DECISIONS.md + PRD.md, and note
  the contradiction in REPORTS.md.
`;
}

export function buildReportsTemplate(ideaTitle: string): string {
  return `# REPORTS — ${ideaTitle}

Append-only build log. The builder agent appends one entry after every
phase from docs/TASKS.md. Never edit or delete old entries. A new
session resumes from the LAST entry.

Entry format:

## Phase <n> — <name> — <date>
- Status: done / partial / blocked
- Built: <what now works, in plain words>
- Files changed: <list>
- Evidence: <test output, screenshot, log, or live URL proving it works>
- Skipped: <anything not done, with the reason — or "none">
- Blockers: <what is stopping progress — or "none">
- Next phase: <the next phase from TASKS.md>

---

## Phase 0 — Pack received
- Status: partial
- Built: nothing yet — agent must read START_HERE.md first
- Files changed: none
- Evidence: none
- Skipped: none
- Blockers: none
- Next phase: Phase 1 from docs/TASKS.md
`;
}
