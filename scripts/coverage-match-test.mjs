import {
  SCREEN_TEXT_CAP,
  buildScreenEvidence,
  matchFeatureDeterministically,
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

console.log(fails === 0 ? "\nALL PASS" : `\n${fails} FAILED`);
if (fails > 0) process.exit(1);
