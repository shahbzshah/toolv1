#!/usr/bin/env node
/** FIX 2026-12-26 guards: research → Refine CTA handoff + labeled dock with lock reasons. */
import { readFileSync } from "node:fs";
import {
  buildRefineHandoff,
  isApprovalIntent,
  looksLikeResearchAnswer,
  mergeRefineHandoff,
} from "../src/lib/scout/refine-handoff.ts";
import {
  DOCK_LABELS,
  dockLockMessage,
  dockStepTitle,
} from "../src/lib/pipeline-dock.ts";

const root = new URL("../", import.meta.url);
const read = (p) => readFileSync(new URL(p, root), "utf8");
let fails = 0;
const check = (name, cond) => {
  console.log((cond ? "PASS" : "FAIL") + " " + name);
  if (!cond) fails++;
};

const researchAnswer = `**What already exists**
- BrightPath and TutorHive dominate with monthly subscriptions [1]
- Parents complain tutors cancel and progress is invisible [2]

**Features users expect**
- Verified tutor profiles with background checks
- In-app messaging and lesson scheduling
- Progress reports after every session
- Secure subscription payments
- Parent dashboards with attendance tracking
- Homework upload and feedback

**Who it's for:** Busy parents of primary-school children in Nairobi who need trusted after-school tutoring

**Gaps and complaints**
- No transparent progress tracking between sessions
- Tutors juggle WhatsApp bookings manually

**Pricing signals:** Monthly subscription per child with a free trial lesson

**MVP feature list**
- Parent onboarding and child profile setup`;

const messages = [
  { role: "user", content: "research tutoring apps for busy parents in Nairobi" },
  {
    role: "assistant",
    content: researchAnswer,
    sources: [{ id: 1, title: "Tutoring app reviews", url: "https://example.com/1", domain: "example.com" }],
  },
  { role: "user", content: "am okay with this" },
  {
    role: "assistant",
    content: "Great — want me to develop this into a concrete product concept?",
  },
];

check(
  "R1 approval intent detects 'am okay with this'",
  messages.some((m) => m.role === "user" && isApprovalIntent(m.content))
);
check(
  "R2 research answer detector recognizes findings/sources, not small talk",
  looksLikeResearchAnswer(researchAnswer, false, false) &&
    looksLikeResearchAnswer("short", true, false) &&
    !looksLikeResearchAnswer("Hello, how can I help?")
);

const base = buildRefineHandoff(messages);
check(
  "R3 deterministic handoff extracts title, findings, audience, monetization, context",
  base.title.toLowerCase().includes("tutoring") &&
    base.idea.length > 20 &&
    base.targetAudience.toLowerCase().includes("parents") &&
    (base.monetization || "").toLowerCase().includes("subscription") &&
    base.context.includes("Tutoring app reviews") &&
    base.context.includes("am okay with this")
);
const gapOnly = buildRefineHandoff([
  { role: "user", content: "research habit tracking apps for busy parents" },
  {
    role: "assistant",
    content:
      "### Gaps and complaints\n- **Not built for chaotic schedules:** Generic trackers assume a predictable routine, failing to account for unpredictable parenting disruptions.\n- **All-or-nothing guilt:** Streaks break on chaotic days.",
  },
]);
check(
  "R3b audience never taken from a negative gap bullet; derived from request title",
  !/chaotic schedules/i.test(gapOnly.targetAudience) &&
    /busy parents/i.test(gapOnly.targetAudience) &&
    /habit tracking apps/i.test(gapOnly.targetAudience)
);
const merged = mergeRefineHandoff(base, null);
check(
  "R4 merged handoff guarantees 6–10 concrete MVP features",
  merged.features.length >= 6 &&
    merged.features.length <= 10 &&
    merged.features.every((f) => f.length >= 6) &&
    merged.targetAudience.length > 10
);
const withDraft = mergeRefineHandoff(base, {
  features: [
    "Verified tutor matching with background checks",
    "In-app lesson scheduling and reminders",
    "Secure subscription billing per child",
    "Parent progress dashboard and reports",
    "Lesson notes and homework feedback",
    "Trusted ratings for tutors",
    "Extra feature should cap at 10",
  ],
  pitch: "A trusted tutoring subscription for busy parents in Nairobi.",
  targetAudience: "Busy parents of primary-school children in Nairobi",
  monetization: "Monthly subscription per child",
});
check(
  "R5 AI draft merges, caps at 10, prefers pitch/audience/monetization",
  withDraft.features.length >= 6 &&
    withDraft.features.length <= 10 &&
    withDraft.idea.startsWith("A trusted tutoring subscription") &&
    withDraft.targetAudience.includes("Busy parents") &&
    withDraft.monetization === "Monthly subscription per child"
);
check(
  "R6 dock labels are all five words + locked message explains why and what unlocks",
  DOCK_LABELS.join(",") === "Ideas,Refine,Design,Docs,Export" &&
    dockLockMessage(2, "Design", "Refine").includes("Refine is not done yet") &&
    dockLockMessage(2, "Design", "Refine").includes("save the refined brief") &&
    dockLockMessage(3, "Docs", "Design").includes("finish Design") &&
    dockLockMessage(4, "Export", "Docs").includes("generate every required document") &&
    dockStepTitle({ index: 3, label: "Docs", state: "todo", waitingOn: "Design" }).includes(
      "Locked"
    ) &&
    dockStepTitle({ index: 0, label: "Ideas", state: "done" }).includes("done") &&
    dockStepTitle({ index: 1, label: "Refine", state: "current" }).includes("current")
);

const home = read("src/app/page.tsx");
const endpoint = read("src/app/api/scout/refine/route.ts");
const dock = read("src/components/AppHeader.tsx");
const css = read("src/app/globals.css");
const projectLib = read("src/lib/scout/project.ts");
check(
  "R7 Home: primary Refine this idea → + Keep researching under research/approval answer",
  home.includes("Refine this idea →") &&
    home.includes("Keep researching") &&
    home.includes('className="sc-ready-bar sc-refine-bar"') &&
    home.includes("m.id === refineAnchorId && !result") &&
    home.includes("hasApprovalIntent") &&
    home.includes("looksLikeResearchAnswer") &&
    home.includes("focusComposer")
);
check(
  "R8 Home: persistent Next: Refine bar above composer when findings exist",
  home.includes('className="sc-next-bar"') &&
    home.includes("Next: Refine") &&
    home.includes("readyForRefine") &&
    home.indexOf("sc-next-bar") < home.indexOf('placeholder="Add details')
);
check(
  "R9 CTA calls our refine handoff endpoint with chat context and routes to refineUrl",
  home.includes('apiFetch("/api/scout/refine"') &&
    home.includes("messages: thread") &&
    home.includes("sources: m.sources.map") &&
    home.includes("router.push(data.refineUrl)") &&
    endpoint.includes("buildRefineHandoff") &&
    endpoint.includes("mergeRefineHandoff") &&
    endpoint.includes("draftIdeaFromSource") &&
    endpoint.includes("createPrdProject") &&
    endpoint.includes("features: handoff.features") &&
    endpoint.includes("targetAudience: handoff.targetAudience") &&
    endpoint.includes("context: handoff.context") &&
    endpoint.includes("requireUser(req)")
);
check(
  "R10 endpoint lands approved idea with >=4 concrete features (Refine Save brief works)",
  endpoint.includes("mergeRefineHandoff(base, draft)") &&
    merged.features.length >= 4 &&
    projectLib.includes('status: "approved"') &&
    projectLib.includes("features: JSON.stringify(features)") &&
    projectLib.includes("targetAudience:")
);
check(
  "R11 dock shows visible labels for active/done/locked + lock tooltip/aria/data attrs",
  dock.includes("dockStepTitle") &&
    dock.includes("data-step={label}") &&
    dock.includes('data-locked="true"') &&
    dock.includes("data-lock-reason={title}") &&
    dock.includes("aria-label={title}") &&
    dock.includes("title={title}") &&
    dock.includes("overflow-x-auto") &&
    (dock.match(/<span>\{label\}<\/span>/g) || []).length >= 3
);
check(
  "R12 responsive next bar/CTA CSS prevents overflow on mobile",
  css.includes(".sc-next-bar") &&
    css.includes("@media (max-width: 640px)") &&
    css.includes(".sc-next-bar .sc-primary { width: 100%; justify-content: center; }") &&
    css.includes("flex-wrap: wrap")
);

console.log(fails === 0 ? "\nALL PASS" : `\n${fails} FAILED`);
if (fails > 0) process.exit(1);

