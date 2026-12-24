import { readFileSync } from "node:fs";
import {
  filterResearchHits,
  isEconomyStatTitle,
  isOffTopicSource,
} from "../src/lib/scout/source-filter.ts";
import { sanitizeRefineLinks } from "../src/lib/scout/links.ts";

let fails = 0;
const check = (name, cond) => {
  console.log((cond ? "PASS" : "FAIL") + " " + name);
  if (cond) return;
  fails++;
};

// 1. Source filter: marketplace / country-economy / encyclopedia noise.
check("1a kilimall listing is off-topic", isOffTopicSource("https://www.kilimall.co.ke/product/123"));
check("1b jumia listing is off-topic", isOffTopicSource("https://www.jumia.co.ke/catalog/?q=stock"));
check("1c amazon is off-topic", isOffTopicSource("https://www.amazon.com/dp/B000"));
check("1d wikipedia dropped for competitor research", isOffTopicSource("https://en.wikipedia.org/wiki/Inventory"));
check("1e wikipedia allowed when the facet asks for background", !isOffTopicSource("https://en.wikipedia.org/wiki/Inventory", { allowEncyclopedia: true }));
check("1f a real product site is kept", !isOffTopicSource("https://www.sortly.com/features"));
check("1g economy stat title detected", isEconomyStatTitle("Economy of Somalia - GDP") && isEconomyStatTitle("Somalia Economy, Politics and GDP Growth Summary"));
check("1h normal product title passes", !isEconomyStatTitle("Sortly — Inventory Management App"));

const hits = [
  { title: "Economy of Somalia", url: "https://countryeconomy.com/somalia", snippet: "inventory" },
  { title: "Kilimall: stock alert apps", url: "https://www.kilimall.co.ke/x", snippet: "stock alert" },
  { title: "Stock alert app for small shops", url: "https://example.com/a", snippet: "low stock alerts" },
  { title: "Duka stock alert guide", url: "https://example.com/b", snippet: "stock alert duka" },
  { title: "Unrelated cooking blog", url: "https://example.com/c", snippet: "recipes" },
];
const filtered = filterResearchHits(hits, "duka stock alert", {});
check("2a off-topic + no-overlap hits dropped", filtered.length === 2 && filtered.every((h) => /example\.com\/[ab]/.test(h.url)));
check("2b best topic match ranks first", filtered[0].url === "https://example.com/b");

// 3. Chat links: invented /refine ids are replaced with the real URL or stripped.
const invented = "Open your project: /refine/fake123/idea999 (or continue below).";
check("3a invented refine link replaced with the real URL", sanitizeRefineLinks(invented, "/refine/realP/realI") === "Open your project: /refine/realP/realI (or continue below).");
check("3b absolute invented link replaced too", sanitizeRefineLinks("see https://thetool.megahent.cv/refine/x/y", "/refine/p/i") === "see /refine/p/i");
check("3c no real URL → invented link stripped", !/\/refine\//.test(sanitizeRefineLinks(invented, null)));
check("3d text without links unchanged", sanitizeRefineLinks("hello world", "/refine/p/i") === "hello world");

// 4. Source-level checks on the minor list fixes.
const home = readFileSync(new URL("../src/app/page.tsx", import.meta.url), "utf8");
check("4a home page no longer leaks dev shell text", !home.includes("run node src") && !home.includes("no digest on disk yet"));
check("4b home page sanitizes refine links in chat", home.includes("sanitizeRefineLinks(m.text, result?.refineUrl)"));
const sourcesPanel = readFileSync(new URL("../src/components/scout/SourcesPanel.tsx", import.meta.url), "utf8");
check("4c sources panel has no 'on this PC' dev copy", !sourcesPanel.includes("on this PC"));
const ideas = readFileSync(new URL("../src/app/ideas/page.tsx", import.meta.url), "utf8");
check("4d scan hint suppressed after a completed scan", ideas.includes("scanDoneForQ") && ideas.includes("!scanDoneForQ"));
const css = readFileSync(new URL("../src/app/globals.css", import.meta.url), "utf8");
check("4e why text no longer line-clamped", !/sc-icard-why[^}]*line-clamp/.test(css));
const hunter = readFileSync(new URL("../src/app/hunter/opportunities/[id]/page.tsx", import.meta.url), "utf8");
check("4f opportunity vs wedge labels are explicit", hunter.includes("Opportunity score") && hunter.includes("Wedge score (keyword)"));
const stitchPrompt = readFileSync(new URL("../src/app/api/stitch-prompt/route.ts", import.meta.url), "utf8");
check("4g stitch-prompt exposes promptPlatform + persisted review", stitchPrompt.includes("promptPlatform") && stitchPrompt.includes("designReviewAi"));
const coverage = readFileSync(new URL("../src/app/api/design/analyze-coverage/route.ts", import.meta.url), "utf8");
check("4h coverage picks the approved (locked) idea first", coverage.includes('i.status === "approved"'));
const stitchPage = readFileSync(new URL("../src/app/stitch/[projectId]/[ideaId]/page.tsx", import.meta.url), "utf8");
check("4i design selector falls back to the prompt platform", stitchPage.includes("platformFromPrompt(data.promptPlatform"));
check("4j synthesis scorecard loads the persisted review", stitchPage.includes("reviewByVersion[versionKey]?.review"));
const generate = readFileSync(new URL("../src/app/api/stitch/generate/route.ts", import.meta.url), "utf8");
check("4k generated projects record which Stitch key created them", generate.includes("keySource"));
const research = readFileSync(new URL("../src/lib/scout/research-agents.ts", import.meta.url), "utf8");
check("4l research web hits go through the source filter", research.includes("isOffTopicSource(r.url"));

console.log(fails === 0 ? "\nALL PASS" : `\n${fails} FAILED`);
if (fails > 0) process.exit(1);
