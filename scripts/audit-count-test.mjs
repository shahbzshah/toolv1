import { readFileSync } from "node:fs";
import {
  DOC_KINDS,
  applicableKinds,
  toIdeaLike,
} from "../src/lib/constants.ts";

let fails = 0;
const check = (name, cond) => {
  console.log((cond ? "PASS" : "FAIL") + " " + name);
  if (cond) return;
  fails++;
};

// 1. Doc kinds: 19 defined, two conditional (voice / offline sync).
check("1a DOC_KINDS has 19 kinds", DOC_KINDS.length === 19);
const conditional = DOC_KINDS.filter((d) => d.conditional).map((d) => d.kind).sort();
check("1b conditional kinds are VOICE_SPEC + SYNC_SPEC", conditional.join(",") === "SYNC_SPEC,VOICE_SPEC");

// 2. One denominator rule: applicableKinds(toIdeaLike(...)) is the same whether
// features arrive as a JSON string (DB) or an array (already parsed).
const ideaA = {
  title: "Dardo",
  pitch: "Voice-first journal for developers. Works offline.",
  features: JSON.stringify(["Local speech recognition", "Offline journal with SQLite sync"]),
  project: { category: "from-engine" },
};
const ideaB = { ...ideaA, features: ["Local speech recognition", "Offline journal with SQLite sync"] };
const kindsA = applicableKinds(toIdeaLike(ideaA, ideaA.project)).map((d) => d.kind);
const kindsB = applicableKinds(toIdeaLike(ideaB, ideaB.project)).map((d) => d.kind);
check("2a string vs array features give the same applicable kinds", kindsA.join(",") === kindsB.join(","));
check("2b voice + offline idea includes both conditional kinds (19)", kindsA.length === 19 && kindsA.includes("VOICE_SPEC") && kindsA.includes("SYNC_SPEC"));

const webOnly = {
  title: "Clinic Queue",
  pitch: "Web app for outpatient queues",
  features: "[\"Queue list\"]",
  project: { category: "from-idea-chat" },
};
const webKinds = applicableKinds(toIdeaLike(webOnly, webOnly.project)).map((d) => d.kind);
check("2c no conditional signal → 17 applicable (19 − 2)", webKinds.length === 17);

const voiceOnly = {
  title: "Voice Notes",
  pitch: "Quick voice memos in the browser",
  features: "[]",
  project: { category: "from-idea-chat" },
};
const voiceKinds = applicableKinds(toIdeaLike(voiceOnly, voiceOnly.project)).map((d) => d.kind);
check("2d voice only → 18 applicable", voiceKinds.length === 18 && voiceKinds.includes("VOICE_SPEC") && !voiceKinds.includes("SYNC_SPEC"));

// 3. Export README is honest: exact contradiction count + missing docs list.
const pack = readFileSync(new URL("../src/lib/export-pack.ts", import.meta.url), "utf8");
check("3a README states the contradiction count", pack.includes("Contradictions found: ${blockingIssues.length}"));
check("3b README lists missing required documents", pack.includes("Missing required documents: ${missingDocs.length}"));
check("3c README marks missing docs as NOT in this pack", pack.includes("(NOT in this pack)"));
check("3d README no longer prints a bare 0-contradiction sentence", !pack.includes("No contradictions detected across documents and locked decisions."));

// 4. Export preview returns explicit missing/counts (source-level contract).
const preview = readFileSync(new URL("../src/app/api/export/preview/route.ts", import.meta.url), "utf8");
check("4a preview uses the shared toIdeaLike", preview.includes("toIdeaLike(idea, idea.project)"));
check("4b preview returns counts + missing labels", preview.includes("counts: {") && preview.includes("missing,"));
check("4c preview docs are limited to applicable kinds", preview.includes("DOC_KINDS.filter((d) => applicableSet.has(d.kind))"));

// 5. Export page wording is honest (no "gaps are informational").
const exportPage = readFileSync(new URL("../src/app/export/[ideaId]/page.tsx", import.meta.url), "utf8");
check("5a export page no longer says gaps are informational", !exportPage.includes("Gaps are informational"));
check("5b export page reports gaps alongside contradictions", exportPage.includes("other audit issue(s)"));

// 6. Docs index counts applicable kinds only (no DOC_KINDS.length denominator).
const docsPage = readFileSync(new URL("../src/app/docs/[ideaId]/page.tsx", import.meta.url), "utf8");
check("6a docs index no longer uses DOC_KINDS.length as denominator", !docsPage.includes("DOC_KINDS.length} visible"));
check("6b docs index filters from applicableDefs", docsPage.includes("applicableDefs.filter((d) =>"));
check("6c consistency re-runs after regenerate + retry", (docsPage.match(/void loadConsistency\(\);/g) ?? []).length >= 4);

// 7. Audit and export share the same consistency rule + detector dismissal.
const consistencySrc = readFileSync(new URL("../src/lib/consistency.ts", import.meta.url), "utf8");
check("7a consistency engine check uses the detector's dismissal rule", consistencySrc.includes("techMentionsIn(content, ENGINE_TO_CANONICAL)"));
check("7b audit endpoint, export preview and zip README all call checkConsistency", ["../src/app/api/docs/consistency/route.ts", "../src/app/api/export/preview/route.ts", "../src/lib/export-pack.ts"].every((p) => readFileSync(new URL(p, import.meta.url), "utf8").includes("checkConsistency(")));

console.log(fails === 0 ? "\nALL PASS" : `\n${fails} FAILED`);
if (fails > 0) process.exit(1);
