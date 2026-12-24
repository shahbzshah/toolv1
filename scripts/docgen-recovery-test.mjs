import {
  MIN_DOC_WORDS,
  acceptReasoningAsDoc,
  attemptPlan,
  isStubDoc,
  sentenceSafeCut,
  splitInstruction,
  splitPartsFor,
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
check("3f split instructions exist for all long kinds", ["DATABASE_SCHEMA", "API_SPEC", "TASKS", "SYNC_SPEC"].every((k) => {
  const parts = splitPartsFor(k);
  return Array.isArray(parts) && parts.length === 2 && splitInstruction(k, 0).includes("PART 1 of 2") && splitInstruction(k, 1).includes("PART 2 of 2");
}));
check("3g non-split kind has no split parts", splitPartsFor("PRD") === null);

// 4. Sentence-safe cut — never ends mid-sentence / mid-word.
const pitch = "Zero is an offline-first expense tracker for Android. It logs expenses in two taps and builds a monthly report. No account is required.";
const cut = sentenceSafeCut(pitch, 80);
check("4a cut ends on a sentence boundary", cut.endsWith(".") && cut.startsWith("Zero is an offline-first"));
check("4b short text is unchanged", sentenceSafeCut(pitch, 400) === pitch);
const noDot = "this text keeps going without any terminator until the end of the line somewhere";
const wordCut = sentenceSafeCut(noDot + " " + noDot, 40);
check("4c word-boundary fallback keeps whole words", !wordCut.endsWith("  ") && wordCut.endsWith("…") && /\w/.test(wordCut[wordCut.length - 2]));

// 5. Word count sanity.
check("5a wordCount counts words", wordCount("one two three") === 3 && wordCount("  ") === 0);
check("5b MIN_DOC_WORDS is 100", MIN_DOC_WORDS === 100);

console.log(fails === 0 ? "\nALL PASS" : `\n${fails} FAILED`);
process.exit(fails === 0 ? 0 : 1);
