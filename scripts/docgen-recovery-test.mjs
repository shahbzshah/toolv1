import { readFileSync } from "node:fs";
import {
  LARGE_DOC_WORDS,
  LONG_SPLIT_KINDS,
  MAX_REPLY_TOKENS,
  MIN_DOC_WORDS,
  MIN_PART_WORDS,
  REPAIR_DEADLINE_MS,
  SHORTER_RETRY_NUDGE,
  acceptReasoningAsDoc,
  analyzeReasoning,
  attemptPlan,
  attemptSummary,
  isMaxTokensRejection,
  isStubDoc,
  isUnfinishedStub,
  ladderCallTimeout,
  planStrategy,
  runRecoveryLadder,
  salvageTruncatedDocument,
  sentenceSafeCut,
  splitInstruction,
  splitPartsFor,
  stitchMarkdown,
  wordCount,
} from "../src/lib/doc-health.ts";

let fails = 0;
const check = (name, cond) => {
  console.log((cond ? "PASS" : "FAIL") + " " + name);
  if (!cond) fails++;
};

const realDoc = (words = 140) =>
  "# Technical Specification\n\n" +
  Array.from({ length: words }, (_, i) => `word${i}`).join(" ") +
  ".";

// 1. Stub detection — the 22-word truncated spec must never count as ready.
const chamaStub = "# Technical Spec\n\nThis app is built with React Native and Expo for the mobile client, using Supabase for auth, database and storage, with offline-first" ;
check("1a 22-word truncated spec is a stub", isStubDoc(chamaStub));
check("1b empty content is a stub", isStubDoc(""));
check("1c short 99-word doc is a stub", isStubDoc(realDoc(95)));
check("1d 140-word markdown doc is real", !isStubDoc(realDoc(140)));
check("1e cut code fence is a stub", isStubDoc(realDoc(140) + "\n```ts\nconst x = 1;"));
check("1f long line without terminator is a stub", isStubDoc(realDoc(140) + "\n" + "cut mid word ".repeat(30)));

// 2. Reasoning acceptance — only a real markdown document, never thinking text.
const planner =
  "Okay, let me think about this. We need to write the PRD for the expense tracker. " +
  "The user wants offline-first logging and a monthly report. I will start with goals, then features. ".repeat(6);
check("2a planning text is rejected", acceptReasoningAsDoc(planner) === null);
check("2b reasoning with a real markdown doc after the plan is accepted", (() => {
  const r = acceptReasoningAsDoc(planner + "\n\n" + realDoc(130));
  return typeof r === "string" && r.startsWith("# Technical Specification");
})());
check("2c heading with too few words is rejected", acceptReasoningAsDoc("# PRD\n\nToo short to be a document.") === null);
check("2d null/empty reasoning rejected", acceptReasoningAsDoc(null) === null && acceptReasoningAsDoc("") === null);

// 3. Recovery ladder — at least 3 attempts, split for long kinds, fallback last.
const normal = attemptPlan("PRD", { hasFallbackModel: false });
const withFallback = attemptPlan("PRD", { hasFallbackModel: true });
const splitPlan = attemptPlan("DATABASE_SCHEMA", { hasFallbackModel: false });
check("3a no fallback → 3 attempts", normal.length === 3);
check("3b attempt 2 doubles budget to 8192 + nudge", normal[1].maxTokens === 8192 && normal[1].nudge);
check("3c attempt 3 is compact", normal[2].compact);
check("3d fallback model adds attempt 4 last", withFallback.length === 4 && withFallback[3].useFallbackModel);
check("3e long kind splits on attempt 3", splitPlan[2].split && !normal[2].split);
check("3f split instructions exist for 3-section long kinds", ["DATABASE_SCHEMA", "API_SPEC", "TASKS"].every((k) => {
  const parts = splitPartsFor(k);
  return Array.isArray(parts) && parts.length === 3 && splitInstruction(k, 0).includes("PART 1 of 3") && splitInstruction(k, 1).includes("PART 2 of 3") && splitInstruction(k, 2).includes("PART 3 of 3");
}));
check("3g non-split kind has no split parts", splitPartsFor("PRD") === null);
// Long kinds escalate harder: compact prompt on attempt 2 (not last), a much
// larger ceiling, and 3-section split on attempt 3 — the API_SPEC failure.
const apiPlan = attemptPlan("API_SPEC", { hasFallbackModel: false });
check("3h long kind attempt 2 is compact with the big ceiling", apiPlan[1].compact && apiPlan[1].maxTokens === MAX_REPLY_TOKENS && MAX_REPLY_TOKENS >= 16384);
check("3i long kind attempt 1 already gets 8192 (not 3500)", apiPlan[0].maxTokens === 8192 && apiPlan[0].timeoutMs <= 60_000);
check("3j long kind attempt 3 splits into 3 sections", apiPlan[2].split && apiPlan[2].compact && apiPlan[2].maxTokens >= 8192);
check("3k long kind fallback model also splits", (() => {
  const withFb = attemptPlan("API_SPEC", { hasFallbackModel: true });
  return withFb.length === 4 && withFb[3].useFallbackModel && withFb[3].split;
})());
check("3l minIndex drops the small plan when resuming a length-capped doc", (() => {
  const resumed = attemptPlan("API_SPEC", { hasFallbackModel: false, minIndex: 1 });
  return resumed.length === 2 && resumed[0].index === 2 && resumed[0].compact;
})());
// SYNC_SPEC (R3-T1): 2 halves from the FIRST plan, compact summary + nudge,
// every plan split so a reasoning model never gets a whole-doc request.
const syncPlan = attemptPlan("SYNC_SPEC", { hasFallbackModel: false });
const syncParts = splitPartsFor("SYNC_SPEC");
check("3n SYNC_SPEC splits into 2 halves by default", syncParts.length === 2 && splitInstruction("SYNC_SPEC", 0).includes("PART 1 of 2") && splitInstruction("SYNC_SPEC", 1).includes("PART 2 of 2"));
check("3o SYNC_SPEC attempt 1 is compact + split + nudge", syncPlan[0].compact && syncPlan[0].split && syncPlan[0].nudge);
check("3p every SYNC_SPEC plan splits (no whole-doc request)", syncPlan.every((p) => p.split && p.compact) && attemptPlan("SYNC_SPEC", { hasFallbackModel: true })[3].split);
check("3q SYNC_SPEC instructions cap the requested sections", (() => {
  const src = readFileSync(new URL("../src/lib/constants.ts", import.meta.url), "utf8");
  const at = src.indexOf('kind: "SYNC_SPEC"');
  const block = src.slice(at, src.indexOf("MASTER_PROMPT", at));
  return /context summary/i.test(block) && /exactly these sections/i.test(block) && /No preamble/i.test(block);
})());
check("3m max_tokens rejection is detected so the call can clamp to 8192", isMaxTokensRejection("megahai API error 400 (model x): max_tokens is too large") && !isMaxTokensRejection("Rate limit 429"));

// R4-T1/R5-T1: the audit Fix path uses the same ladder from its strongest
// rungs — compact prompt from attempt 1, 16,384 ceiling, split long kinds —
// with timeouts that fit the 285s repair budget inside the 300s route cap.
const repairLong = attemptPlan("DATABASE_SCHEMA", { hasFallbackModel: false, repair: true });
check("3r repair ladder: long kind splits at 16k from attempt 1", repairLong[0].compact && repairLong[0].split && repairLong[0].maxTokens === MAX_REPLY_TOKENS && repairLong[0].nudge);
check("3s repair ladder: long kind plans fit the repair budget", repairLong.every((p) => p.maxTokens === MAX_REPLY_TOKENS) && repairLong.reduce((sum, p) => sum + p.timeoutMs, 0) <= REPAIR_DEADLINE_MS);
const repairSync = attemptPlan("SYNC_SPEC", { hasFallbackModel: false, repair: true });
check("3t repair ladder: SYNC_SPEC splits at 16k from attempt 1", repairSync[0].split && repairSync[0].compact && repairSync[0].maxTokens === MAX_REPLY_TOKENS);
const repairNormal = attemptPlan("ARCHITECTURE", { hasFallbackModel: false, repair: true });
check("3u repair ladder: normal kind is compact + 16k from attempt 1 (180s, then 105s)", repairNormal[0].compact && repairNormal[0].maxTokens === MAX_REPLY_TOKENS && repairNormal[0].timeoutMs === 180_000 && repairNormal[1].timeoutMs === 105_000);
check("3v repair ladder: normal plan timeouts fit the repair budget", repairNormal.reduce((sum, p) => sum + p.timeoutMs, 0) <= REPAIR_DEADLINE_MS);
const repairFb = attemptPlan("DATABASE_SCHEMA", { hasFallbackModel: true, repair: true });
check("3w repair ladder: fallback model splits at 16k", repairFb.length === 3 && repairFb[2].useFallbackModel && repairFb[2].split && repairFb[2].maxTokens === MAX_REPLY_TOKENS);
const repairResumed = attemptPlan("DATABASE_SCHEMA", { hasFallbackModel: false, repair: true, minIndex: 1 });
check("3y repair ladder: escalation still skips to the next plan", repairResumed[0].index === 2 && repairResumed[0].split);
check("3z repair budget fits the 300s route maxDuration", REPAIR_DEADLINE_MS <= 285_000 && REPAIR_DEADLINE_MS >= 270_000);
check("3z2 split parts share the remaining budget (early part cannot starve later parts)", (() => {
  const now = 1_000_000;
  return (
    ladderCallTimeout({ planTimeoutMs: 200_000, deadlineAt: now + 180_000, now, part: 0, totalParts: 3 }) === 60_000 &&
    ladderCallTimeout({ planTimeoutMs: 200_000, deadlineAt: now + 180_000, now, part: 1, totalParts: 3 }) === 90_000 &&
    ladderCallTimeout({ planTimeoutMs: 200_000, deadlineAt: now + 180_000, now, part: null, totalParts: 1 }) === 180_000 &&
    ladderCallTimeout({ planTimeoutMs: 90_000, deadlineAt: now + 285_000, now, part: 0, totalParts: 3 }) === 90_000
  );
})());
const repairPart = (n) =>
  `## Part ${n}\n\n` +
  Array.from({ length: 60 }, (_, i) => `detail${n}_${i}`).join(" ") +
  ".";
const repairCalls = [];
const repairLadder = await runRecoveryLadder(
  "DATABASE_SCHEMA",
  attemptPlan("DATABASE_SCHEMA", { hasFallbackModel: false, repair: true }),
  async (req) => {
    repairCalls.push(`${req.plan.index}:${req.part ?? "whole"}`);
    if (req.plan.index > 1 && req.part != null) {
      return { content: repairPart(req.part + 1), reasoning: null, finishReason: "stop", model: "m" };
    }
    return { content: "", reasoning: null, finishReason: "length", model: "m" };
  },
  { title: "Database Schema" }
);
check("3x repair ladder: failed split rung escalates to the next rung and stitches", repairLadder.content !== null && repairCalls.join(",") === "1:0,2:0,2:1,2:2");

// R6-T1: BUILD_GUIDE is a long kind — split in repair + word-capped prompt;
// R6-T2: second attempt changes strategy (shorter retry), no identical repeat.
check("3y2 BUILD_GUIDE is a long split kind", LONG_SPLIT_KINDS.has("BUILD_GUIDE"));
const bgParts = splitPartsFor("BUILD_GUIDE");
check("3y3 BUILD_GUIDE has 3 split parts covering the whole guide", Array.isArray(bgParts) && bgParts.length === 3 && splitInstruction("BUILD_GUIDE", 0).includes("PART 1 of 3") && splitInstruction("BUILD_GUIDE", 2).includes("PART 3 of 3"));
const bgRepair = attemptPlan("BUILD_GUIDE", { hasFallbackModel: false, repair: true });
check("3y4 BUILD_GUIDE repair splits every plan at 16k (no 7k-word whole-doc request)", bgRepair.every((p) => p.split && p.compact && p.maxTokens === MAX_REPLY_TOKENS));
check("3y5 BUILD_GUIDE repair 3-part plan fits the 285s budget", bgRepair[0].timeoutMs * 3 <= REPAIR_DEADLINE_MS);
check("3y6 every consecutive repair plan changes strategy (no identical repeat)", (() => {
  return ["BUILD_GUIDE", "DATABASE_SCHEMA", "SYNC_SPEC", "ARCHITECTURE", "PRD"].every((k) => {
    const plans = attemptPlan(k, { hasFallbackModel: true, repair: true });
    return plans.every((p, i) => i === 0 || planStrategy(p) !== planStrategy(plans[i - 1]));
  });
})());
check("3y7 second repair plan is the shorter retry", bgRepair[1].shorten === true && attemptPlan("ARCHITECTURE", { hasFallbackModel: false, repair: true })[1].shorten === true && SHORTER_RETRY_NUDGE.includes("SHORTEST complete version"));

// R6-T2: huge near-complete docs are salvaged, not discarded as stubs.
const bigSection = (n) =>
  `## Section ${n}\n\n` +
  Array.from({ length: 500 }, (_, i) => `word${n}_${i}`).join(" ") +
  ".\n\n";
const cutTail =
  "## Section 5\n\n" +
  "the guide keeps writing this section and then the model stops mid-sentence without finishing ".repeat(12);
const bigCut = "# Build Guide\n\n" + bigSection(1) + bigSection(2) + bigSection(3) + bigSection(4) + cutTail;
check("4d huge cut doc is over LARGE_DOC_WORDS and flagged by the strict stub check", wordCount(bigCut) >= LARGE_DOC_WORDS && isStubDoc(bigCut));
const salvaged = salvageTruncatedDocument(bigCut);
check("4e salvage keeps the huge doc instead of discarding it", !!salvaged.content && wordCount(salvaged.content) >= LARGE_DOC_WORDS && !isStubDoc(salvaged.content));
check("4f salvage trims to the last complete section and adds the truncation note", salvaged.content.includes("Section 4") && !salvaged.content.includes("Section 5") && salvaged.content.includes("reached its output limit"));
check("4g a small cut stub is never salvaged", salvageTruncatedDocument("# T\n\nshort cut text").content === null);
const salvageCalls = [];
const salvageLadder = await runRecoveryLadder(
  "BUILD_GUIDE",
  [{ index: 1, maxTokens: MAX_REPLY_TOKENS, timeoutMs: 90_000, compact: true, split: false, nudge: true, useFallbackModel: false }],
  async (req) => {
    salvageCalls.push(req.plan.index);
    return { content: bigCut, reasoning: null, finishReason: "length", model: "m" };
  }
);
check("4h finish=length huge doc is accepted on attempt 1 with a salvage note (no blind retry)", salvageLadder.content !== null && salvageCalls.join(",") === "1" && salvageLadder.attempts.some((a) => a.outcome === "accepted" && (a.note ?? "").includes("salvaged truncated doc")));
check("4i attempt telemetry shows the strategy change between attempts", (() => {
  const s = attemptSummary([
    { plan: 1, strategy: "compact-split", model: "m", maxTokens: 16384, finishReason: "length", contentLen: 46052, reasoningLen: 16119, outcome: "stub", note: "6940 words" },
    { plan: 2, strategy: "compact-split-short", model: "m", maxTokens: 16384, finishReason: "stop", contentLen: 9000, reasoningLen: 0, outcome: "accepted" },
  ]);
  return s.includes("compact-split stub") && s.includes("compact-split-short accepted");
})());

// 4. Sentence-safe cut — never ends mid-sentence / mid-word.
const pitch = "Zero is an offline-first expense tracker for Android. It logs expenses in two taps and builds a monthly report. No account is required.";
const cut = sentenceSafeCut(pitch, 80);
check("4a cut ends on a sentence boundary", cut.endsWith(".") && cut.startsWith("Zero is an offline-first"));
check("4b short text is unchanged", sentenceSafeCut(pitch, 400) === pitch);
const noDot = "this text keeps going without any terminator until the end of the line somewhere";
const wordCut = sentenceSafeCut(noDot + " " + noDot, 40);
check("4c word-boundary fallback keeps whole words", !wordCut.endsWith("  ") && wordCut.endsWith("…") && /\w/.test(wordCut[wordCut.length - 2]));

// 5. Word count sanity + ready-doc rule (the FOLDER_STRUCTURE timeout).
check("5a wordCount counts words", wordCount("one two three") === 3 && wordCount("  ") === 0);
check("5b MIN_DOC_WORDS is 100", MIN_DOC_WORDS === 100);
const folderDoc =
  "# Project Folder Structure\n\n" +
  Array.from({ length: 120 }, (_, i) => `folder${i}`).join(" ") +
  "\n\n```\nsrc/\n├── app/\n│   └── docs/[ideaId]/page.tsx\n└── lib/doc-pack.ts\n```";
check("5c a ready FOLDER_STRUCTURE tree doc is not a stub", !isStubDoc(folderDoc));
check("5d a ready doc of 100+ words is never 'unfinished'", !isUnfinishedStub(folderDoc) && isUnfinishedStub(chamaStub));
check("5e tree tail without code fence is a complete ending", !isStubDoc("# Tree\n\n" + "word ".repeat(120) + "\n└── src/app/api/docs/pack/route.ts"));

// 6. Reasoning acceptance — prove the API_SPEC case and log WHY when rejected.
const apiSpecBody = Array.from({ length: 130 }, (_, i) => `endpoint${i}`).join(" ") + ".";
const apiSpecDoc = `# API Specification — Duka Stock Alert\n\n## Overview\n${apiSpecBody}\n\n## Endpoints\n| Method | Path | Purpose |\n| --- | --- | --- |\n| GET | /api/items | list |`;
const apiReasoning = "The user wants a full API spec. Let me plan the sections first.\n\n" + apiSpecDoc;
const apiAnalysis = analyzeReasoning(apiReasoning);
check("6a API_SPEC document inside reasoning_content is accepted", apiAnalysis.doc !== null && apiAnalysis.doc.startsWith("# API Specification"));
check("6b accepted reason says so", apiAnalysis.reason.startsWith("accepted"));
const cutReasoning = apiSpecDoc + "\n" + "the endpoint returns the row with id, sku, quantity, expiry and the client then updates the local cache with the response from the server so the screen stays fresh and shows the new quantity and the reorder flag until the next sync runs and";
const cutAnalysis = analyzeReasoning(cutReasoning);
check("6c a cut-off reasoning document is trimmed, not thrown away", cutAnalysis.doc !== null && cutAnalysis.reason.includes("trimmed"));
check("6d rejected planning text reports the exact reason (no heading)", analyzeReasoning("Okay let me think about the endpoints. ".repeat(20)).reason === "no-markdown-heading");
check("6e a planning heading is rejected with its reason", (() => {
  const a = analyzeReasoning("## Let me think about the API\n\n" + "endpoint words ".repeat(80));
  return a.doc === null && a.reason.startsWith("planning-heading");
})());
check("6f too-few-words is reported with the count", (() => {
  const a = analyzeReasoning("# API Spec\n\nToo short to be a real document.");
  return a.doc === null && /too-few-words|too-short/.test(a.reason);
})());
check("6g empty reasoning says empty", analyzeReasoning("").reason === "empty");
check("6h MIN_PART_WORDS is a lower bar than a full doc", MIN_PART_WORDS < MIN_DOC_WORDS);

// 7. Ladder orchestration — a reasoning model capped at every whole-doc
//    attempt must reach the 3-section split plan and stitch a complete doc.
const section = (n) =>
  `## Section ${n}\n\n` + Array.from({ length: 60 }, (_, i) => `detail${n}_${i}`).join(" ") + ".";
const sections = [section(1), section(2), section(3)];
const calls = [];
const ladder = await runRecoveryLadder(
  "API_SPEC",
  attemptPlan("API_SPEC", { hasFallbackModel: false }),
  async (req) => {
    calls.push(`${req.plan.index}:${req.part ?? "whole"}`);
    if (req.part != null) {
      return { content: sections[req.part], reasoning: null, finishReason: "stop", model: "test-model" };
    }
    return {
      content: "",
      reasoning: "Let me think about the endpoints first. ".repeat(20),
      finishReason: "length",
      model: "test-model",
    };
  },
  { title: "API Specification — Duka Stock Alert" }
);
check("7a ladder escalated 1 → 2 → 3 split and returned a stitched document", ladder.content !== null && ladder.content.startsWith("# API Specification — Duka Stock Alert"));
check("7b every section is present in the stitched doc", sections.every((s) => ladder.content.includes(s.split("\n")[0])));
check("7c the model calls prove the escalation order", calls.join(",") === "1:whole,2:whole,3:0,3:1,3:2");
check("7d every rejected reasoning attempt carries a log reason", ladder.attempts.filter((a) => a.outcome === "empty").every((a) => (a.note ?? "").includes("reasoning rejected:")));
// A model that answers once given the big ceiling (attempt 2, compact) stops there.
const bigCalls = [];
const bigLadder = await runRecoveryLadder(
  "API_SPEC",
  attemptPlan("API_SPEC", { hasFallbackModel: false }),
  async (req) => {
    bigCalls.push(req.plan.index);
    if (req.plan.compact && req.maxTokens >= MAX_REPLY_TOKENS) {
      return { content: "# API Specification\n\n" + apiSpecBody, reasoning: null, finishReason: "stop", model: "m" };
    }
    return { content: "", reasoning: null, finishReason: "length", model: "m" };
  }
);
check("7e compact + 16k ceiling at attempt 2 succeeds without splitting", bigLadder.content !== null && bigCalls.join(",") === "1,2");
// A reasoning model that puts the whole doc in reasoning_content (empty content) is accepted.
const reasonLadder = await runRecoveryLadder(
  "API_SPEC",
  attemptPlan("API_SPEC", { hasFallbackModel: false }),
  async () => ({ content: "", reasoning: apiReasoning, finishReason: "length", model: "m" })
);
check("7f empty content + real doc in reasoning is accepted on attempt 1", reasonLadder.content === apiSpecDoc && reasonLadder.attempts.some((a) => a.outcome === "reasoning"));
// Stub content is rejected and never returned.
const stubLadder = await runRecoveryLadder(
  "PRD",
  attemptPlan("PRD", { hasFallbackModel: false }),
  async () => ({ content: "# PRD\n\nThis app is built with React Native and", reasoning: null, finishReason: "length", model: "m" })
);
check("7g a stub is recorded as stub and never returned", stubLadder.content === null && stubLadder.attempts.some((a) => a.outcome === "stub"));
const stitched = stitchMarkdown(["# API Spec\n\n## Auth\nA.", "## Items\nB.", "# API Spec\n\n## Errors\nC."], "API Spec");
check("7h stitch keeps one H1 and drops the repeated title in later parts", (stitched.match(/^# API Spec$/gm) ?? []).length === 1 && stitched.includes("## Auth") && stitched.includes("## Items") && stitched.includes("## Errors"));
check("7i stitch adds the title when no section has an H1", stitchMarkdown(["## Auth\nA.", "## Items\nB."], "API Spec").startsWith("# API Spec\n\n## Auth"));

// Per-attempt usage tokens are carried on the ladder attempt records (R3-T1).
const usageLadder = await runRecoveryLadder(
  "PRD",
  attemptPlan("PRD", { hasFallbackModel: false }),
  async () => ({
    content: "# PRD\n\n" + "requirement ".repeat(120) + ".",
    reasoning: null,
    finishReason: "stop",
    model: "m",
    promptTokens: 320,
    completionTokens: 640,
  })
);
const usageAttempt = usageLadder.attempts.find((a) => a.outcome === "accepted");
check("7j ladder attempt records usage tokens + finish reason", usageAttempt?.promptTokens === 320 && usageAttempt?.completionTokens === 640 && usageAttempt?.finishReason === "stop");

// 8. Source guards for the T1 fix.
const docgenSrc = readFileSync(new URL("../src/lib/docgen.ts", import.meta.url), "utf8");
check("8a docgen logs why reasoning was rejected", docgenSrc.includes("[docgen] reasoning rejected kind="));
check("8b docgen resumes the ladder higher after a length-capped failure", docgenSrc.includes("finish_reason=length") && docgenSrc.includes("escalate"));
check("8c docgen clamps a rejected max_tokens and retries at 8192", docgenSrc.includes("isMaxTokensRejection") && docgenSrc.includes("retrying at 8192"));
check("8f SYNC_SPEC uses a context summary (no design context / Refined Brief)", docgenSrc.includes('const syncSpec = kind === "SYNC_SPEC"') && docgenSrc.includes("docKind.skipDesignContext || syncSpec") && docgenSrc.includes("!syncSpec"));
check("8g SYNC_SPEC runs at a lower temperature", docgenSrc.includes('temperature: kind === "SYNC_SPEC" ? 0.3 : 0.7'));
const healthSrc = readFileSync(new URL("../src/lib/doc-health.ts", import.meta.url), "utf8");
check("8h per-attempt log carries finish_reason + usage + reasoning length", healthSrc.includes("export function attemptSummary") && healthSrc.includes("a.finishReason") && healthSrc.includes("usage=") && healthSrc.includes("reasoning=") && docgenSrc.includes("console.info(`[docgen] attempts kind=${kind} ${summary}`)"));
const generateRouteSrc = readFileSync(new URL("../src/app/api/docs/generate/route.ts", import.meta.url), "utf8");
check("8i stream path also lowers SYNC_SPEC temperature", generateRouteSrc.includes('temperature: kind === "SYNC_SPEC" ? 0.3 : 0.7'));
// R3-T3: stack discipline in every doc prompt + API_SPEC auth header / RLS rules.
check("8j docgen prompt forbids non-locked stack except in a Rejected alternatives section", docgenSrc.includes("STACK DISCIPLINE") && docgenSrc.includes('section titled "Rejected alternatives"') && docgenSrc.includes("Never propose, recommend, or compare a non-locked technology"));
check("8k API_SPEC prompt requires the auth header and an RLS section when the backend is Supabase", (() => {
  const src = readFileSync(new URL("../src/lib/constants.ts", import.meta.url), "utf8");
  const at = src.indexOf('kind: "API_SPEC"');
  const block = src.slice(at, src.indexOf('kind: "DESIGN_SYSTEM"', at));
  return block.includes("Authorization: Bearer <access_token>") && block.includes("Row-Level Security (RLS)") && block.includes("backend is Supabase");
})());
check("8l API_SPEC is stack-sensitive so Fix / Align regenerates it", (() => {
  const at = docgenSrc.indexOf("STACK_SENSITIVE_KINDS");
  const block = docgenSrc.slice(at, docgenSrc.indexOf("as const", at));
  return block.includes('"API_SPEC"');
})());
// R5-T1/T2/T3: repair timeout fits the ladder; repair prompt hard-enforces the
// lock; candidate is validated before saving; repeated failures carry telemetry.
check("8m repair deadline fits the 300s route and call timeout shares parts", docgenSrc.includes("startedAt + (opts.repair ? REPAIR_DEADLINE_MS : 240_000)") && docgenSrc.includes("ladderCallTimeout({") && REPAIR_DEADLINE_MS === 285_000);
check("8n repair prompt has the hard lock block + forbidden-as-choice list", docgenSrc.includes("HARD LOCK ENFORCEMENT — AUDIT REPAIR") && docgenSrc.includes("FORBIDDEN AS A CHOICE") && docgenSrc.includes("PREVIOUS ATTEMPT REJECTED") && docgenSrc.includes("SQLite may ONLY be described as the local/on-device cache"));
// (the saved variable is `finalContent` since repo-import T4 appends the
// reverse-engineered marker to imported-repo docs — still validated first)
check("8o repair candidate is validated before saving and retried once with feedback", docgenSrc.includes("checkRepairCandidate({") && docgenSrc.includes("repairFeedback: why") && docgenSrc.includes("Repair rejected for ${kind} (not saved — previous version kept)") && docgenSrc.indexOf("checkRepairCandidate({") < docgenSrc.indexOf("saveDocWithSnapshot(ideaId, kind, finalContent)"));
check("8p repair loads forbidden choices from the audit issues", docgenSrc.includes("loadRepairContext") && docgenSrc.includes("repairForbiddenChoices({") && docgenSrc.includes("forbidden: repairCtx?.forbidden"));
check("8q failure telemetry is appended to errors + repeated failures marked", docgenSrc.includes("const telemetry = ` [attempts: ${summary}]`") && docgenSrc.includes("Repeated failure across Fix runs"));
check("8r attemptSummary keeps the per-attempt telemetry fields", attemptSummary([{ plan: 1, strategy: "compact-whole", model: "m", maxTokens: 16384, finishReason: "length", promptTokens: 100, completionTokens: 200, contentLen: 0, reasoningLen: 512, outcome: "empty" }]).includes("finish=length usage=100/200 content=0 reasoning=512"));
// R6-T1/T2: BUILD_GUIDE word cap in the repair prompt, shorten nudge wired,
// and huge finish=length docs salvaged in the ladder.
check("8s BUILD_GUIDE repair prompt caps the length + the shorter retry nudge is wired", docgenSrc.includes("2,500–3,500 words total") && docgenSrc.includes("SHORTER_RETRY_NUDGE") && docgenSrc.includes("plan.shorten"));
check("8t huge finish=length docs are salvaged by the ladder", healthSrc.includes("salvageTruncatedDocument(content)") && healthSrc.includes("salvaged truncated doc") && healthSrc.includes("LARGE_DOC_WORDS"));
const packSrc = readFileSync(new URL("../src/lib/doc-pack.ts", import.meta.url), "utf8");
check("8d finish pack never re-runs a saved 100+ word doc", packSrc.includes("docIsReady") && packSrc.includes("isUnfinishedStub") && !packSrc.includes("isStubDoc(content)"));
check("8e finish pack readiness ignores stale failure rows when content exists", packSrc.includes("return !docIsReady(content") && !packSrc.includes('gen?.status === "failed";'));
// R7-T4: one Finish click attempts every missing doc; failures never starve the rest.
check("8u finish pack runs each doc through the repair/split ladder", packSrc.includes("repair: true") && packSrc.includes("generateDocForIdea(ideaId, d.kind"));
check("8v finish pack skips this click's already-failed kinds and prioritises unattempted docs", packSrc.includes("skipFailedKinds") && packSrc.includes("skipFailed.has(d.kind)") && packSrc.includes("genByKind.get(a.kind)?.status === \"failed\"") && packSrc.includes("workPending"));
const packRouteSrc = readFileSync(new URL("../src/app/api/docs/pack/route.ts", import.meta.url), "utf8");
check("8w pack route forwards skipFailedKinds", packRouteSrc.includes("skipFailedKinds") && packRouteSrc.includes("skipFailedKinds,"));
const docsPageSrc = readFileSync(new URL("../src/app/docs/[ideaId]/page.tsx", import.meta.url), "utf8");
check("8x docs page keeps looping through failures and names every missing doc", docsPageSrc.includes("skipFailedKinds: [...skippedFailed]") && docsPageSrc.includes("pendingDocsFromPackStatus") && docsPageSrc.includes("remaining") && !docsPageSrc.includes("!data.progressed && gen.length === 0"));
check("8y docs page banner counts all non-ready docs, not just this slice's failures", docsPageSrc.includes("missing or not generated") && docsPageSrc.includes("failedDocs.length === 1"));

console.log(fails === 0 ? "\nALL PASS" : `\n${fails} FAILED`);
if (fails > 0) process.exit(1);
