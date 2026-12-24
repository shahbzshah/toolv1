import { writePrd } from "../src/lib/scout/prd.ts";
import { DOC_KINDS } from "../src/lib/constants.ts";

let fails = 0;
const check = (name, cond) => {
  console.log((cond ? "PASS" : "FAIL") + " " + name);
  if (!cond) fails++;
};

// 1. Statement-import template is scoped to explicit statement products only.
const zero = writePrd({
  idea: "zero: offline expense tracker that logs expenses in two taps and builds a monthly report",
  name: "zero",
});
check("1a expense tracker has no Import/Ledger statement template", !/drop a statement|\/api\/import|Statement parser/i.test(zero));
check("1b expense tracker is not the ledger domain", !/\*\*Ledger\*\*|## 5\. Data Model[\s\S]*CREATE TABLE transactions/.test(zero));

const chama = writePrd({
  idea: "Chama Ledger: a savings group book that tracks contributions and payouts for members",
  name: "Chama Ledger",
});
check("1c Chama Ledger does not get the bank-statement importer", !/drop a statement|\/api\/import/i.test(chama));

const statementApp = writePrd({
  idea: "Import your bank statement (PDF/CSV) and auto-categorise transactions",
  name: "BankParser",
});
check("1d explicit statement import still gets the ledger template", /Import/.test(statementApp) && /Ledger/.test(statementApp));

// 2. Non-goals never contradict paid monetization.
const paid = writePrd({
  idea: "Duka Stock Alert: low-stock alerts for small shops",
  name: "Duka Stock Alert",
  monetization: "Freemium with a paid Pro tier at KES 500 per month",
});
check("2a paid monetization removes the 'no paid tiers' non-goal", !/Paid billing \/ wallet \/ subscription tiers in v1/.test(paid));
check("2b paid monetization is stated in the PRD", /Monetization: Freemium with a paid Pro tier/.test(paid));

const free = writePrd({ idea: "A tiny weekend todo list", name: "Todo" });
check("2c free idea keeps the paid-billing non-goal", /Paid billing \/ wallet \/ subscription tiers in v1/.test(free));

// 3. Locked features listed verbatim; mobile platform non-goal.
const features = [
  "Two-tap offline expense logging on local SQLite",
  "Monthly report with category breakdown",
  "Multi-currency totals with KES default",
];
const mobile = writePrd({
  idea: "zero: offline expense tracker",
  name: "zero",
  features,
  targetAudience: "Kenyan students and young professionals",
  monetization: "Free with a KES 300/month Pro subscription",
  platform: "mobile",
});
check("3a every locked feature is listed verbatim", features.every((f) => mobile.includes(f)));
check("3b mobile platform drops the 'native store apps are a non-goal' line", !/Native iOS \/ Android store apps \(PWA first\)/.test(mobile));
check("3c mobile platform states the web-first non-goal", /Web-first product/.test(mobile));

// 4. PRD prompt demands the required sections and the no-contradiction rule.
const prd = DOC_KINDS.find((d) => d.kind === "PRD");
check("4a PRD prompt requires a verbatim Feature Requirements section", /Feature Requirements/i.test(prd?.instructions ?? "") && /VERBATIM/i.test(prd?.instructions ?? ""));
check("4b PRD prompt requires Screens + Monetization sections", /Screens/i.test(prd?.instructions ?? "") && /Monetization/i.test(prd?.instructions ?? ""));
check("4c PRD prompt forbids contradicting monetization in non-goals", /non-goals must NEVER contradict/i.test(prd?.instructions ?? ""));
check("4d PRD prompt forbids the statement-import template", /never fall back to a generic statement-import/i.test(prd?.instructions ?? ""));

console.log(fails === 0 ? "\nALL PASS" : `\n${fails} FAILED`);
if (fails > 0) process.exit(1);
