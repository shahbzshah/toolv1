import { checkConsistency } from "../src/lib/consistency.ts";
import {
  detectLockViolations,
  parseTechDecisions,
} from "../src/lib/decisions.ts";
import {
  checkRepairCandidate,
  describeRepairRejection,
  repairForbiddenChoices,
} from "../src/lib/repair-guard.ts";
import { forbiddenChoicesForKind } from "../src/lib/audit-fix.ts";

let fails = 0;
const check = (name, cond) => {
  console.log((cond ? "PASS" : "FAIL") + " " + name);
  if (!cond) fails++;
};

const LOCKED = {
  database: "PostgreSQL",
  frontend: "React Native + Expo",
  backend: "Supabase",
  auth: "Supabase Auth (email + password)",
  speech: "None — no voice feature",
  sync: "Online-only, no offline queue",
  hosting: "EAS",
};
const RAW = JSON.stringify(LOCKED);
const idea = {
  title: "Duka Stock Alert",
  pitch: "Low stock alerts for small shops",
  features: ["Low stock alerts", "Sales tracking"],
  category: "from-play-store-scan",
};

const cleanFolder =
  "# Folder Structure\n\n- app/(tabs)/inventory.tsx\n- app/(tabs)/sales.tsx\n- Supabase client + React Native + Expo, hosting on EAS.\n";
const dirtyFolder =
  "# Folder Structure\n\n- Hosting: Render (web dashboard)\n- Speech: On-device STT/TTS for voice capture\n- Frontend: React Native + Expo\n- Database: PostgreSQL via Supabase\n";

// 1. Consistency audit emits structured violations for the lock issues.
const find = (kind, content, docs = [{ kind, content }]) =>
  checkConsistency({ docs, idea, techDecisionsRaw: RAW });
const dirtyFolderIssues = find("FOLDER_STRUCTURE", dirtyFolder).issues;
check("1a dirty FOLDER_STRUCTURE flags Render vs EAS", dirtyFolderIssues.some((i) => i.type === "lock" && i.violation?.key === "hosting" && i.violation.values.includes("Render") && i.violation.locked === "EAS"));
check("1b dirty FOLDER_STRUCTURE flags On-device STT vs speech None", dirtyFolderIssues.some((i) => i.type === "lock" && i.violation?.key === "speech" && i.violation.values.includes("On-device STT/TTS") && i.violation.locked === "None — no voice feature"));
check("1c clean FOLDER_STRUCTURE has no lock issues", !find("FOLDER_STRUCTURE", cleanFolder).issues.some((i) => i.type === "lock"));

// 2. Forbidden-as-choice list derived from the audit issues for this doc.
const forbidden = forbiddenChoicesForKind(dirtyFolderIssues, "FOLDER_STRUCTURE");
check("2a forbidden list includes Render + On-device STT/TTS", forbidden.some((f) => f.value === "Render" && f.key === "hosting") && forbidden.some((f) => f.value === "On-device STT/TTS" && f.key === "speech"));
check("2b forbidden list ignores other docs / non-blocking issues", forbiddenChoicesForKind([...dirtyFolderIssues, { severity: "gap", docs: ["FOLDER_STRUCTURE"], violation: { key: "hosting", locked: "EAS", values: ["Railway"] } }], "ARCHITECTURE").length === 0);
check("2c repairForbiddenChoices also picks up the current doc's own violations", (() => {
  const list = repairForbiddenChoices({ issues: [], kind: "FOLDER_STRUCTURE", locked: parseTechDecisions(RAW), currentContent: "We deploy on Render and use On-device STT." });
  return list.some((f) => f.value === "Render") && list.some((f) => f.value === "On-device STT/TTS");
})());

// 3. Candidate guard: lock violations reject; clean candidate passes.
const dirtyCheck = checkRepairCandidate({
  kind: "FOLDER_STRUCTURE",
  content: dirtyFolder,
  locked: LOCKED,
  docs: [{ kind: "FOLDER_STRUCTURE", content: dirtyFolder }],
  idea,
  techDecisionsRaw: RAW,
});
check("3a dirty candidate rejected with both violations", !dirtyCheck.ok && dirtyCheck.violations.some((v) => v.value === "Render") && dirtyCheck.violations.some((v) => v.value === "On-device STT/TTS"));
const cleanCheck = checkRepairCandidate({
  kind: "FOLDER_STRUCTURE",
  content: cleanFolder,
  locked: LOCKED,
  docs: [{ kind: "FOLDER_STRUCTURE", content: dirtyFolder }],
  idea,
  techDecisionsRaw: RAW,
});
check("3b clean candidate passes and shrinks the audit", cleanCheck.ok && cleanCheck.violations.length === 0 && cleanCheck.newAuditErrors.length === 0);
check("3c rejection text names the value + locked decision", describeRepairRejection(dirtyCheck.violations, []).includes("Render (locked Hosting / deploy: EAS)") && describeRepairRejection([], ["new error"]).includes("new audit errors: new error"));

// 4. Never save a doc that introduces a NEW audit error vs before.
const apiSpec = "# API\n\nGET /shops lists shops.\n";
const masterBefore = "# Master\n\nApp overview and stack: React Native + Expo, Supabase.\n";
const masterNewError = "# Master\n\nApp overview and stack: React Native + Expo, Supabase.\n\nGET /reports lists reports.\n";
const baseDocs = [
  { kind: "API_SPEC", content: apiSpec },
  { kind: "MASTER_PROMPT", content: masterBefore },
];
const newErrCheck = checkRepairCandidate({
  kind: "MASTER_PROMPT",
  content: masterNewError,
  locked: LOCKED,
  docs: baseDocs,
  idea,
  techDecisionsRaw: RAW,
});
check("4a candidate introducing an unknown endpoint is rejected as a new audit error", !newErrCheck.ok && newErrCheck.newAuditErrors.some((m) => m.includes("/reports") && m.includes("no definition in API_SPEC")));
const freeMaster = "# Master\n\nApp overview and stack: React Native + Expo, Supabase.\n";
check("4b candidate keeping the audit the same passes", checkRepairCandidate({ kind: "MASTER_PROMPT", content: freeMaster, locked: LOCKED, docs: baseDocs, idea, techDecisionsRaw: RAW }).ok);

// 5. SQLite local cache allowed; SQLite as primary/cloud is a violation.
const sqliteLocal = checkRepairCandidate({ kind: "ARCHITECTURE", content: "PostgreSQL via Supabase in the cloud with SQLite as the on-device local cache.", locked: LOCKED, docs: [{ kind: "ARCHITECTURE", content: "" }], idea, techDecisionsRaw: RAW });
check("5a SQLite as local cache is not a violation", sqliteLocal.ok && sqliteLocal.violations.length === 0);
const sqlitePrimary = detectLockViolations("SQLite is the primary database.", LOCKED);
check("5b SQLite as primary database is a violation", sqlitePrimary.some((v) => v.key === "database" && v.value === "SQLite"));

// 6. Endpoint info is at most ONE grouped info note (never blocking).
const endpointDocs = [
  { kind: "API_SPEC", content: "GET /auth/login\nPOST /rest/v1/shops\nGET /functions/sync\nGET /shops\nGET /products\nGET /stock_movements\nPOST /sync\n" },
  { kind: "MASTER_PROMPT", content: "# Master\n\nReact Native + Expo, Supabase (PostgreSQL), EAS." },
];
const epReport = checkConsistency({ docs: endpointDocs, idea, techDecisionsRaw: RAW });
const epIssues = epReport.issues.filter((i) => i.type === "endpoints");
check("6a exactly one grouped endpoint info issue", epIssues.length === 1 && epIssues[0].severity === "gap");
check("6b grouped note lists all API_SPEC-only endpoints", ["/auth", "/rest", "/functions", "/shops", "/products", "/stock_movements", "/sync"].every((p) => epIssues[0].message.includes(p)));
check("6c endpoint info never blocks", !epReport.issues.some((i) => i.type === "endpoints" && i.severity === "blocking"));

// 7. Duka audit shape: no SQLite-database false error; genuine lock errors named.
const dukaDocs = [
  { kind: "TECHNICAL_SPEC", content: "PostgreSQL via Supabase in the cloud; SQLite on-device local cache for offline reads." },
  { kind: "BRD", content: "PostgreSQL via Supabase." },
  { kind: "MASTER_PROMPT", content: "React Native + Expo, Supabase (PostgreSQL), EAS." },
  { kind: "DATABASE_SCHEMA", content: "PostgreSQL via Supabase (SQLite local cache on device)." },
  { kind: "FOLDER_STRUCTURE", content: dirtyFolder },
];
const dukaReport = checkConsistency({ docs: dukaDocs, idea, techDecisionsRaw: RAW });
check("7a SQLite local cache does not cause a database-differs error", !dukaReport.issues.some((i) => i.type === "database"));
check("7b dirty FOLDER_STRUCTURE errors carry host + speech violations", dukaReport.issues.filter((i) => i.type === "lock" && i.docs.includes("FOLDER_STRUCTURE")).length === 2);
const cleanDuka = checkRepairCandidate({ kind: "FOLDER_STRUCTURE", content: cleanFolder, locked: LOCKED, docs: dukaDocs, idea, techDecisionsRaw: RAW });
check("7c clean replacement shrinks errors and is accepted", cleanDuka.ok && dukaReport.issues.filter((i) => i.severity === "blocking").length > 0);
// Convergence: after the dirty FOLDER_STRUCTURE is replaced, the audit has 0 errors.
const afterFixDocs = dukaDocs.map((d) => (d.kind === "FOLDER_STRUCTURE" ? { ...d, content: cleanFolder } : d));
const afterFixReport = checkConsistency({ docs: afterFixDocs, idea, techDecisionsRaw: RAW });
check("7d after clean FOLDER_STRUCTURE repair the audit has 0 blocking errors", afterFixReport.issues.filter((i) => i.severity === "blocking").length === 0);
// Convergence: a candidate that fixes one value but adds another is rejected (audit only shrinks).
const partialFolder = "# Folder Structure\n\nHosting: EAS. Frontend: React Native + Expo. Database: PostgreSQL via Supabase. Speech: Cloud STT/TTS (Google Cloud).\n";
const partialCheck = checkRepairCandidate({ kind: "FOLDER_STRUCTURE", content: partialFolder, locked: LOCKED, docs: dukaDocs, idea, techDecisionsRaw: RAW });
check("7e partial fix that swaps On-device STT for cloud STT is rejected against speech None", !partialCheck.ok && partialCheck.violations.some((v) => v.key === "speech"));

console.log(fails === 0 ? "\nALL PASS" : `\n${fails} FAILED`);
if (fails > 0) process.exit(1);
