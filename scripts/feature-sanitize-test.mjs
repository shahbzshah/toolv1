import {
  cleanFeatureList,
  isSourceLabel,
  isTagLikeFeature,
  parseDraftReply,
} from "../src/lib/scout/review-brief.ts";

let fails = 0;
const check = (name, cond) => {
  console.log((cond ? "PASS" : "FAIL") + " " + name);
  if (cond) return;
  fails++;
};

// 1. Source labels never become features.
check("1a isSourceLabel('hackernews')", isSourceLabel("hackernews"));
check("1b isSourceLabel('Hacker News')", isSourceLabel("Hacker News"));
check("1c isSourceLabel('github')", isSourceLabel("github"));
check("1d isSourceLabel('concrete feature') is false", !isSourceLabel("Offline expense logging with local SQLite"));
check("1e isTagLikeFeature('hackernews')", isTagLikeFeature("hackernews"));
check("1f isTagLikeFeature('hacker_news')", isTagLikeFeature("hacker_news"));
check("1g isTagLikeFeature('show hn')", isTagLikeFeature("show hn"));
check("1h isTagLikeFeature('generic template text')", isTagLikeFeature("generic template text"));
check("1i real feature passes", !isTagLikeFeature("Two-tap offline expense logging on local SQLite"));

// 2. Dardo scenario: wedge + "hackernews" + "show hn" must not survive as features.
const dardo = cleanFeatureList([
  "hackernews",
  "show hn",
  "A generic tracker for things",
  "Offline expense logging with local SQLite",
]);
check("2a source labels dropped", !dardo.includes("hackernews") && !dardo.includes("show hn"));
check("2b only the real feature survives", dardo.length === 1 && dardo[0].startsWith("Offline expense logging"));
const junkOnly = cleanFeatureList(["hackernews", "show hn", "generic template text", "github trending"]);
check("2c junk-only list cleans to empty (triggers draft, never stored)", junkOnly.length === 0);

// 3. Draft replies are sanitized; source labels never survive parsing.
const fenced = "```update\n" + JSON.stringify({
  features: [
    "hackernews",
    "ai app",
    "Offline expense tracking with local SQLite",
    "Monthly category report with one-tap export",
    "Multi-currency totals with KES default",
    "Receipt photo attachment stored on-device",
    "Budget alerts when a category nears its limit",
  ],
  pitch: "Dardo turns your Hacker News reading list into a triage queue. It keeps everything locally and syncs when online.",
  targetAudience: "Developers who read Hacker News daily",
  monetization: "Freemium with a paid Pro tier at $4 per month",
}) + "\n```";
const parsed = parseDraftReply(fenced);
check("3a fenced draft parses", !!parsed);
check("3b source labels removed from drafted features", parsed && !parsed.features.some((f) => /^(hackernews|ai app)$/i.test(f)));
check("3c concrete features kept (5)", parsed && parsed.features.length === 5);
check("3d audience + monetization derived", parsed?.targetAudience === "Developers who read Hacker News daily" && /Freemium/.test(parsed?.monetization ?? ""));
check("3e pitch kept as complete prose", /^Dardo turns/.test(parsed?.pitch ?? "") && parsed?.pitch?.endsWith("online."));

const bare = 'Here is the draft: {"features":["Offline sync queue with retry","Local SQLite cache"],"pitch":"A queue.","targetAudience":"Teams","monetization":"Paid"} done';
const bareParsed = parseDraftReply(bare);
check("3f bare JSON inside prose parses", bareParsed?.features.length === 2);

check("3g unparsable reply → null", parseDraftReply("not json at all") === null);
check("3h reply with only labels → null", parseDraftReply('{"features":["hackernews","show hn","ai app"]}') === null);

console.log(fails === 0 ? "\nALL PASS" : `\n${fails} FAILED`);
if (fails > 0) process.exit(1);
