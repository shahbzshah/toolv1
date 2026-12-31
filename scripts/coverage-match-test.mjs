import { readFileSync } from "node:fs";
import {
  SCREEN_TEXT_CAP,
  buildScreenEvidence,
  coverageSignature,
  matchFeatureDeterministically,
  selectCoverageScreens,
} from "../src/lib/coverage-match.ts";
import { lintDesignFiles, sectionAt } from "../src/lib/design-lint.ts";

let fails = 0;
const check = (name, cond) => {
  console.log((cond ? "PASS" : "FAIL") + " " + name);
  if (cond) return;
  fails++;
};

// Screens shaped like real Stitch exports.
const stockScreen = buildScreenEvidence(
  "stock-alerts.html",
  `<html><head><title>Duka Stock Alert</title></head><body>
   <h1>Stock alerts</h1>
   <p>Set a low-stock threshold. Expiry watch: items past their best before date are flagged.</p>
   <button aria-label="Add product">+</button>
   <h2>Currency</h2><p>Auto-converts to KES and USD.</p>
   </body></html>`
);
const settingsScreen = buildScreenEvidence(
  "settings.html",
  `<html><head><title>Settings</title></head><body>
   <h1>Settings</h1>
   <label>Security</label>
   <input placeholder="Enter your 4-digit PIN" />
   <p>Enable fingerprint unlock (biometric)</p>
   <h2>Voice input</h2>
   <button aria-label="Start dictation">mic</button>
   <p>Runs on-device with Whisper — no cloud.</p>
   <h2>Storage</h2>
   <p>Works offline. Data is kept in the local SQLite database.</p>
   </body></html>`
);
const screens = [stockScreen, settingsScreen];

// 1. Evidence index captures everything the old text slice missed.
check("1a headings captured", stockScreen.headings.includes("Stock alerts"));
check("1b aria-labels captured", stockScreen.labels.some((l) => /Add product/.test(l)));
check("1c title captured", settingsScreen.title === "Settings");
check("1d text cap raised to 12000", SCREEN_TEXT_CAP === 12000);
const deep = buildScreenEvidence("long.html", `<html><body><p>${"filler ".repeat(1500)}deep setting at offset 12000</p></body></html>`);
check("1e evidence keeps text well past the old 900/4000 cut", deep.haystack.length > 4000);

// 2. Synonym matching — the exact misses from the pack.
const expiry = matchFeatureDeterministically("Expiry and perishable stock tracking", screens);
check("2a expiry/perishable hits the stock screen", expiry.covered && expiry.matchedFile === "stock-alerts.html");
check("2b expiry match carries matched terms", expiry.matchedTerms.some((t) => /expiry|best before|perishable/.test(t)));

const localSpeech = matchFeatureDeterministically("Local speech recognition", screens);
check("2c local speech → on-device/Whisper/dictation hits settings", localSpeech.covered && localSpeech.matchedFile === "settings.html");
check("2d matched terms include the synonym actually on screen", localSpeech.matchedTerms.some((t) => /whisper|on device|dictation|voice/.test(t)));

const offline = matchFeatureDeterministically("Offline local database", screens);
check("2e offline/local DB → SQLite hit", offline.covered && offline.matchedFile === "settings.html");

const currency = matchFeatureDeterministically("Multi-currency totals", screens);
check("2f multi-currency → KES/USD hit", currency.covered);

const pin = matchFeatureDeterministically("PIN / biometric unlock", screens);
check("2g PIN/biometric → settings", pin.covered && pin.matchedFile === "settings.html");

// 3. Misses carry evidence (the terms that were searched).
const miss = matchFeatureDeterministically("Automated supplier purchase orders", screens);
check("3a unrelated feature is not covered", !miss.covered);
check("3b miss lists the searched terms", Array.isArray(miss.searched) && miss.searched.length > 0);
check("3c searched includes feature tokens", miss.searched.includes("supplier") && miss.searched.includes("purchase"));

// 4. No false positive on substrings ("pin" vs "shipping").
const shippingOnly = [buildScreenEvidence("shipping.html", "<html><body><p>Shipping labels and courier pickup</p></body></html>")];
const pinMiss = matchFeatureDeterministically("PIN unlock", shippingOnly);
check("4a 'pin' does not match inside 'shipping'", !pinMiss.covered);

// 5. Lint: unnamed buttons named by screen + section, aria-label required.
const badHtml = `<html><body>
  <h2>Recent activity</h2>
  <button><svg><path d="M0 0"/></svg></button>
  <button><span class="icon"></span></button>
</body></html>`;
const report = lintDesignFiles([{ filename: "activity.html", content: badHtml }]);
const buttons = report.findings.filter((f) => f.ruleId === "button-without-name");
check("5a both unnamed buttons found", buttons.length === 2);
check("5b message names the section", /Recent activity/.test(buttons[0]?.message ?? ""));
check("5c suggestion requires aria-label", /REQUIRED: add aria-label=/.test(buttons[0]?.suggestion ?? ""));
check("5d finding carries the button snippet", /<button/.test(buttons[0]?.snippet ?? ""));
check("5e sectionAt returns nearest heading", sectionAt(badHtml, badHtml.indexOf("<button")) === "Recent activity");

// 6. A named button is not flagged.
const goodHtml = `<html><body><h2>Recent activity</h2><button aria-label="Open filters"><svg></svg></button></body></html>`;
const good = lintDesignFiles([{ filename: "activity.html", content: goodHtml }]);
check("6a aria-labelled icon button passes", good.findings.filter((f) => f.ruleId === "button-without-name").length === 0);

// 7. Coverage freshness signature — detects changed screens/features.
const feats = ["Expiry and perishable stock tracking", "Local speech recognition"];
const baseScreens = [
  { filename: "stock-alerts.html", createdAt: "2026-12-24T10:00:00.000Z", content: "<html>stock</html>" },
  { filename: "settings.html", createdAt: "2026-12-24T10:00:00.000Z", content: "<html>settings</html>" },
];
const sigA = coverageSignature(feats, baseScreens);
check("7a same screens + features → same signature", sigA === coverageSignature([...feats], [...baseScreens].reverse()));
check("7b a re-imported screen (new timestamp) → new signature", sigA !== coverageSignature(feats, [{ ...baseScreens[0], createdAt: "2026-12-24T11:00:00.000Z" }, baseScreens[1]]));
check("7c an edited screen (same name/time, new content) → new signature", sigA !== coverageSignature(feats, [{ ...baseScreens[0], content: "<html>stock v2</html>" }, baseScreens[1]]));
check("7d a changed feature list → new signature", sigA !== coverageSignature([...feats, "Barcode scanning"], baseScreens));
check("7e an added screen → new signature", sigA !== coverageSignature(feats, [...baseScreens, { filename: "reports.html", createdAt: "2026-12-24T10:00:00.000Z", content: "x" }]));

// 8. Version selection shared by analyze-coverage and coverage-status.
const batches = [
  { batchId: "b2", filename: "a.html" },
  { batchId: "b2", filename: "b.html" },
  { batchId: "b1", filename: "old.html" },
];
check("8a requested version is judged", (() => {
  const p = selectCoverageScreens(batches, "b1");
  return p.versionKey === "b1" && p.screens.length === 1 && p.screens[0].filename === "old.html";
})());
check("8b no versionKey → newest batch", (() => {
  const p = selectCoverageScreens(batches, null);
  return p.versionKey === "b2" && p.screens.length === 2;
})());
check("8c unknown version falls back to the newest batch", (() => {
  const p = selectCoverageScreens(batches, "gone");
  return p.versionKey === "b2" && p.screens.length === 2;
})());
check("8d legacy screens without batchId group under 'legacy'", (() => {
  const p = selectCoverageScreens([{ batchId: null, filename: "x.html" }], null);
  return p.versionKey === "legacy" && p.screens.length === 1;
})());

// 9. Source guards: auto refresh wiring (T3).
const analyzeRoute = readFileSync(new URL("../src/app/api/design/analyze-coverage/route.ts", import.meta.url), "utf8");
check("9a analyze-coverage persists verdicts with their signature", analyzeRoute.includes("coverageSignature(") && analyzeRoute.includes("all[storedVersionKey] = {") && analyzeRoute.includes("results: buildByIndex(cap)") && analyzeRoute.includes("return NextResponse.json({ results, sig, versionKey: storedVersionKey, warning })") && analyzeRoute.includes("singleScreenCoverageWarning("));
const statusRoute = readFileSync(new URL("../src/app/api/design/coverage-status/route.ts", import.meta.url), "utf8");
check("9b coverage-status compares the stored signature with the live screens", statusRoute.includes("stored.sig === sig") && statusRoute.includes("selectCoverageScreens("));
const stitchPage = readFileSync(new URL("../src/app/stitch/[projectId]/[ideaId]/page.tsx", import.meta.url), "utf8");
check("9c design page checks coverage-status on load and auto-runs the analysis", stitchPage.includes("/api/design/coverage-status?projectId=") && stitchPage.includes("await analyzeWithAi({ silent: true })"));
check("9d uploads refresh (import/sync/lint-fix) re-triggers the freshness check", stitchPage.includes("setCoverageTick((n) => n + 1)"));
check("9e page reads the persisted {results} shape", stitchPage.includes("wrapped.results"));

console.log(fails === 0 ? "\nALL PASS" : `\n${fails} FAILED`);
if (fails > 0) process.exit(1);
