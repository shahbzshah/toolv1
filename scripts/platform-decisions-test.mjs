import { readFileSync } from "node:fs";
import {
  PLATFORM_STACKS,
  deriveStackLock,
  inferAppPlatform,
  platformFromPrompt,
  repairPlatform,
} from "../src/lib/platforms.ts";
import {
  computeProjectRepair,
  deriveDecisions,
  mergeDecisions,
  parseTechDecisions,
  TECH_DECISION_DEFS,
  techDecisionsBlock,
} from "../src/lib/decisions.ts";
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

// 1. Platform inference from brief text.
check("1a android idea → mobile", inferAppPlatform("zero: offline expense tracker for Android") === "mobile");
check("1b iOS app → mobile", inferAppPlatform("A habit tracker mobile app for iPhone") === "mobile");
check("1c web app idea → web", inferAppPlatform("A SaaS web app dashboard for freelancers") === "web");
check("1d ambiguous text → null (never guesses)", inferAppPlatform("A filing cabinet for receipts") === null);
check("1e empty → null", inferAppPlatform("") === null);

// 2. Prompt platform parsing.
check("2a prompt mobile string → mobile", platformFromPrompt("mobile (Android + iOS native app)") === "mobile");
check("2b prompt web string → web", platformFromPrompt("web application (responsive website for desktop and mobile browsers)") === "web");
check("2c prompt names neither → null", platformFromPrompt("") === null);
check("2d prompt naming both defaults to mobile (native)", platformFromPrompt("mobile app with a web dashboard") === "mobile");

// 3. Stack lock derived from the platform (same source as the Design switch).
check("3a mobile stack lock matches PLATFORM_STACKS", deriveStackLock("mobile") === PLATFORM_STACKS.mobile);
check("3b web stack lock matches PLATFORM_STACKS", deriveStackLock("web") === PLATFORM_STACKS.web);
check("3c mobile stack names React Native + Expo", /React Native \+ Expo/.test(deriveStackLock("mobile")));
check("3d web stack names Next.js", /Next\.js/.test(deriveStackLock("web")));

// 4. Decisions derived from platform + brief.
const mobileOffline = deriveDecisions("mobile", "offline expense tracker for Android");
check("4a mobile frontend is React Native + Expo", mobileOffline.frontend === "React Native + Expo");
check("4b mobile hosting is EAS", mobileOffline.hosting === "EAS");
check("4c one database named (PostgreSQL)", mobileOffline.database === "PostgreSQL");
check("4d offline brief → offline-first sync", /Offline-first/.test(mobileOffline.sync ?? ""));
check("4e no voice in brief → speech locked N/A (Duka 7/7)", mobileOffline.speech === "None — no voice feature");
const mobileVoiceOffline = deriveDecisions("mobile", "offline voice journal with speech recognition");
check("4f voice + offline → on-device speech (no cloud/on-device contradiction)", mobileVoiceOffline.speech === "On-device STT/TTS");
const mobileVoiceOnline = deriveDecisions("mobile", "voice notes app");
check("4g voice only → cloud speech", mobileVoiceOnline.speech === "Cloud STT/TTS (Google Cloud)");
const web = deriveDecisions("web", "dashboard for teams");
check("4h web frontend Next.js + Vercel hosting", web.frontend === "Next.js" && web.hosting === "Vercel");
check("4i no platform → nothing auto-locked", Object.keys(deriveDecisions(null, "offline expense tracker")).length === 0);
check("4j non-voice web app also locks speech N/A", web.speech === "None — no voice feature");
check("4k voice brief still gets the cloud/on-device choice (only voice apps do)", deriveDecisions("mobile", "voice notes app").speech !== "None — no voice feature" && deriveDecisions("mobile", "offline voice journal").speech === "On-device STT/TTS");

// 5. Merge never overwrites a user lock.
const userLock = { database: "SQLite", frontend: "Flutter" };
const derived = deriveDecisions("mobile", "offline expense tracker");
const merged = mergeDecisions(userLock, derived);
check("5a user database kept", merged.database === "SQLite");
check("5b user frontend kept", merged.frontend === "Flutter");
check("5c empty keys filled from derived", merged.backend === "Supabase" && merged.hosting === "EAS");
check("5d email+password auth locked", /Supabase Auth/.test(merged.auth ?? ""));

// 6. The decisions block reaches prompts with every locked value.
const block = techDecisionsBlock(merged);
check("6a block lists every locked value", Object.values(merged).every((v) => block.includes(String(v))));
check("6b block is mandatory-worded", /LOCKED TECHNICAL DECISIONS \(MANDATORY\)/.test(block));
check("6c empty decisions → empty block", techDecisionsBlock({}) === "");

// 7. EXISTING projects: platform repair (Duka / zero / Chama / Dardo).
check("7a Mac app brief is native (Dardo)", inferAppPlatform("Dardo — a Mac menu bar app that watches Hacker News") === "mobile");
check("7b macOS prompt platform is native", platformFromPrompt("desktop app (macOS menu bar)") === "mobile");
check("7c a web project stays web", platformFromPrompt("web application (responsive website for desktop and mobile browsers)") === "web" && inferAppPlatform("A SaaS web dashboard for teams") === "web");
check("7d null platform + mobile design prompt → mobile", (() => {
  const r = repairPlatform({ current: null, promptPlatform: "mobile (Android + iOS native app)" });
  return r.platform === "mobile" && r.changed;
})());
check("7e Docs says web but the design prompt is native → repaired to mobile (Duka)", (() => {
  const r = repairPlatform({ current: "web", promptPlatform: "mobile (Android + iOS native app)" });
  return r.platform === "mobile" && r.changed && r.source === "repaired";
})());
check("7f Docs says web, prompt silent, brief is a Mac app → repaired to mobile (Dardo)", (() => {
  const r = repairPlatform({ current: "web", promptPlatform: null, briefText: "Dardo is a Mac app for Hacker News" });
  return r.platform === "mobile" && r.changed;
})());
check("7g web platform with a Next.js lock is kept (real web switch stays web)", (() => {
  const r = repairPlatform({
    current: "web",
    promptPlatform: "mobile (Android + iOS native app)",
    stackLock: PLATFORM_STACKS.web,
    frontend: "Next.js",
  });
  return r.platform === "web" && !r.changed;
})());
check("7h mobile platform is never flipped to web", (() => {
  const r = repairPlatform({ current: "mobile", promptPlatform: "web application", briefText: "web app" });
  return r.platform === "mobile" && !r.changed;
})());
check("7i ambiguous everything → platform stays null", repairPlatform({ current: null, briefText: "A filing cabinet for receipts" }).platform === null);

// 8. computeProjectRepair: 0/7 decisions get locked, user locks never overwritten.
const dukaRepair = computeProjectRepair({
  platform: null,
  promptPlatform: "mobile (Android + iOS native app)",
  promptText: "A stock alert mobile app for duka owners, React Native, offline friendly",
  briefText: "Duka Stock Alert — low stock alerts for small shops, Android app",
  stackLock: null,
  techDecisions: "{}",
});
check("8a Duka platform repaired to mobile", dukaRepair.platform === "mobile" && dukaRepair.changed.platform);
check("8b Duka decisions locked 7/7 (speech = None — no voice feature)", Object.keys(dukaRepair.decisions).length === 7 && dukaRepair.decisions.speech === "None — no voice feature" && dukaRepair.changed.decisions);
check("8c derived decisions are the same path as brief save", (() => {
  const sorted = (o) => JSON.stringify(Object.keys(o).sort().map((k) => [k, o[k]]));
  return sorted(dukaRepair.decisions) === sorted(deriveDecisions("mobile", "Duka Stock Alert — low stock alerts for small shops, Android app"));
})());
check("8d stack lock filled from the platform when empty", dukaRepair.changed.stackLock && dukaRepair.stackLock === deriveStackLock("mobile"));
check("8e one canonical database across the locked decisions", /PostgreSQL/.test(dukaRepair.decisions.database ?? ""));
check("8f prompt/decisions give docgen the same database + frontend", /React Native/.test(dukaRepair.decisions.frontend ?? "") && /Supabase/.test(dukaRepair.decisions.backend ?? ""));
const userLocked = computeProjectRepair({
  platform: "mobile",
  briefText: "offline expense tracker for Android",
  stackLock: "My custom stack",
  techDecisions: JSON.stringify({ database: "SQLite", frontend: "Flutter" }),
});
check("8g user-locked decisions are never overwritten; missing keys filled (was 6/7)", userLocked.decisions.database === "SQLite" && userLocked.decisions.frontend === "Flutter" && userLocked.decisions.speech === "None — no voice feature" && userLocked.changed.decisions);
check("8h user stack lock is never overwritten", userLocked.stackLock === "My custom stack" && !userLocked.changed.stackLock);
// A project auto-locked 6/7 (Duka after round 2) gets the missing speech key
// and keeps every existing lock verbatim.
const sixOfSeven = computeProjectRepair({
  platform: "mobile",
  promptPlatform: "mobile (Android + iOS native app)",
  briefText: "Duka Stock Alert — low stock alerts for small shops, Android app",
  stackLock: deriveStackLock("mobile"),
  techDecisions: JSON.stringify({
    database: "PostgreSQL",
    frontend: "React Native + Expo",
    backend: "Supabase",
    auth: "Supabase Auth (email + password)",
    hosting: "EAS",
    sync: "Online-only, no offline queue",
  }),
});
check("8h2 6/7 project gains speech N/A → 7/7, existing locks kept", Object.keys(sixOfSeven.decisions).length === 7 && sixOfSeven.decisions.speech === "None — no voice feature" && sixOfSeven.decisions.database === "PostgreSQL" && sixOfSeven.changed.decisions && !sixOfSeven.changed.platform && !sixOfSeven.changed.stackLock);
const dardoRepair = computeProjectRepair({
  platform: "web",
  promptPlatform: null,
  briefText: "Dardo — a Mac menu bar app that watches Hacker News for launches",
  stackLock: null,
  techDecisions: null,
});
check("8i Dardo repaired to mobile + decisions locked from the brief", dardoRepair.platform === "mobile" && Object.keys(dardoRepair.decisions).length >= 5);
check("8j already-correct project is a no-op", (() => {
  const again = computeProjectRepair({
    platform: "mobile",
    promptPlatform: "mobile (Android + iOS native app)",
    briefText: "Duka Stock Alert — low stock alerts for small shops, Android app",
    stackLock: deriveStackLock("mobile"),
    techDecisions: JSON.stringify(deriveDecisions("mobile", "Duka Stock Alert — low stock alerts for small shops, Android app")),
  });
  return !again.changed.platform && !again.changed.decisions && !again.changed.stackLock;
})());

// 9. Source guards: repair runs on Docs load and at Finish pack start.
const docsRoute = readFileSync(new URL("../src/app/api/docs/route.ts", import.meta.url), "utf8");
check("9a GET /api/docs repairs the project on Docs load", docsRoute.includes("repairProjectDefaults(ideaId)"));
const docPack = readFileSync(new URL("../src/lib/doc-pack.ts", import.meta.url), "utf8");
check("9b Finish pack repairs before status and before generating", (docPack.match(/repairProjectDefaults\(ideaId\)/g) ?? []).length >= 2);
check("9c repair writes only platform/stackLock/techDecisions", (() => {
  const repair = readFileSync(new URL("../src/lib/project-repair.ts", import.meta.url), "utf8");
  return repair.includes("prisma.project.update") && repair.includes("patch.platform") && repair.includes("patch.stackLock") && repair.includes("patch.techDecisions");
})());

// 10. Fix Pack 7 Task 3: canonical decision keys + one applicable-kinds set.
const canonicalKeys = TECH_DECISION_DEFS.map((d) => d.key).sort();
check(
  "10a canonical decision keys are exactly database/frontend/backend/auth/speech/sync/hosting",
  canonicalKeys.join(",") === "auth,backend,database,frontend,hosting,speech,sync"
);
const wrongSet = JSON.stringify({
  database: "PostgreSQL",
  frontend: "React Native + Expo",
  backend: "Supabase",
  auth: "Supabase Auth (email + password)",
  payments: "M-Pesa",
  email: "Resend",
  hosting: "EAS",
});
const parsedWrong = parseTechDecisions(wrongSet);
check(
  "10b parseTechDecisions drops payments/email extras and keeps the canonical 5",
  Object.keys(parsedWrong).sort().join(",") === "auth,backend,database,frontend,hosting" &&
    !("payments" in parsedWrong) &&
    !("email" in parsedWrong)
);
const repairedWrong = computeProjectRepair({
  platform: "mobile",
  briefText: "A language teaching Android app",
  stackLock: deriveStackLock("mobile"),
  techDecisions: wrongSet,
});
check(
  "10c repair rewrites a wrong 7-key set to the canonical 7 (speech/sync filled, payments/email gone)",
  Object.keys(repairedWrong.decisions).sort().join(",") ===
    "auth,backend,database,frontend,hosting,speech,sync" &&
    repairedWrong.changed.decisions &&
    !/"payments"\s*:|"email"\s*:/i.test(repairedWrong.decisionsJson ?? ""),
  repairedWrong.decisionsJson ?? "null"
);
const canonicalPlusExtra = JSON.stringify({
  ...deriveDecisions("mobile", "A language teaching Android app"),
  payments: "M-Pesa",
});
const repairedExtra = computeProjectRepair({
  platform: "mobile",
  briefText: "A language teaching Android app",
  stackLock: deriveStackLock("mobile"),
  techDecisions: canonicalPlusExtra,
});
check(
  "10d extra payments/email keys are cleaned even when the canonical 7 are present",
  repairedExtra.changed.decisions &&
    Object.keys(repairedExtra.decisions).length === 7 &&
    !/"payments"\s*:|"email"\s*:/i.test(repairedExtra.decisionsJson ?? "")
);

const baseIdea = {
  title: "LinguaTeach",
  pitch: "Language practice app for adult learners",
  features: JSON.stringify(["Lesson plans", "Flashcards", "Progress tracking", "Quizzes"]),
  category: "from-play-store-scan",
};
const parsedIdea = { ...baseIdea, features: JSON.parse(baseIdea.features) };
check(
  "10e applicableKinds identical for JSON-string vs array features (17 core)",
  applicableKinds(toIdeaLike(baseIdea, { category: baseIdea.category })).length ===
    applicableKinds(toIdeaLike(parsedIdea, { category: baseIdea.category })).length &&
    applicableKinds(toIdeaLike(baseIdea, { category: baseIdea.category })).length ===
      DOC_KINDS.length - 2
);
const voiced = {
  ...baseIdea,
  features: JSON.stringify(["Pronunciation feedback by voice", "Lesson plans", "Flashcards", "Quizzes"]),
};
check(
  "10f a voice feature makes VOICE_SPEC applicable (18) identically from string/array",
  applicableKinds(toIdeaLike(voiced, { category: voiced.category })).some((d) => d.kind === "VOICE_SPEC") &&
    applicableKinds(toIdeaLike(voiced, { category: voiced.category })).length === 18 &&
    applicableKinds(toIdeaLike({ ...voiced, features: JSON.parse(voiced.features) }, { category: voiced.category })).length === 18
);

// 11. Imported existing app: repair never fills new-app defaults.
const importedRepair = computeProjectRepair({
  platform: "web", briefText: "School management system",
  stackLock: "PHP · Blade · HTML · Laravel",
  techDecisions: JSON.stringify({ backend: "Laravel (PHP)" }),
  imported: true,
});
check("11a imported repair keeps only repo-derived decisions",
  importedRepair.decisions.backend === "Laravel (PHP)" &&
  !importedRepair.decisions.database && !importedRepair.decisions.frontend &&
  !importedRepair.decisions.hosting);
check("11b technology options cover Laravel/MySQL/Blade/VPS",
  TECH_DECISION_DEFS.find(d=>d.key==="backend").suggestions.includes("Laravel (PHP)") &&
  TECH_DECISION_DEFS.find(d=>d.key==="database").suggestions.includes("MySQL / MariaDB") &&
  TECH_DECISION_DEFS.find(d=>d.key==="frontend").suggestions.some(v=>/Blade/.test(v)) &&
  TECH_DECISION_DEFS.find(d=>d.key==="hosting").suggestions.some(v=>/VPS/.test(v)));

console.log(fails === 0 ? "\nALL PASS" : `\n${fails} FAILED`);
if (fails > 0) process.exit(1);
