import {
  PLATFORM_STACKS,
  deriveStackLock,
  inferAppPlatform,
  platformFromPrompt,
} from "../src/lib/platforms.ts";
import {
  deriveDecisions,
  mergeDecisions,
  techDecisionsBlock,
} from "../src/lib/decisions.ts";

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
check("4e no voice in brief → no speech decision forced", mobileOffline.speech === undefined);
const mobileVoiceOffline = deriveDecisions("mobile", "offline voice journal with speech recognition");
check("4f voice + offline → on-device speech (no cloud/on-device contradiction)", mobileVoiceOffline.speech === "On-device STT/TTS");
const mobileVoiceOnline = deriveDecisions("mobile", "voice notes app");
check("4g voice only → cloud speech", mobileVoiceOnline.speech === "Cloud STT/TTS (Google Cloud)");
const web = deriveDecisions("web", "dashboard for teams");
check("4h web frontend Next.js + Vercel hosting", web.frontend === "Next.js" && web.hosting === "Vercel");
check("4i no platform → nothing auto-locked", Object.keys(deriveDecisions(null, "offline expense tracker")).length === 0);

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

console.log(fails === 0 ? "\nALL PASS" : `\n${fails} FAILED`);
if (fails > 0) process.exit(1);
