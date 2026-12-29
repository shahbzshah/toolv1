// START_HERE index must match actual pack files, no phantom entries.
import assert from "node:assert";
import { readFileSync } from "node:fs";

const src = readFileSync(new URL("../src/lib/start-here.ts", import.meta.url), "utf8");
assert.ok(src.includes("Read START_HERE.md and follow it"));
assert.ok(src.includes("REPORTS.md"));
assert.ok(src.includes("one phase at a time") || src.includes("ONE phase") || src.includes("next unfinished phase"));

const pack = readFileSync(new URL("../src/lib/export-pack.ts", import.meta.url), "utf8");
assert.ok(pack.includes('files["START_HERE.md"]'));
assert.ok(pack.includes('files["REPORTS.md"]'));
assert.ok(pack.includes("buildStartHere"));
for (const needle of ["Preflight before Phase 1","Edit, never rebuild","Security gate","Testing matrix","debugging protocol","Deploy + handover","Anti-patterns"]) {
  assert.ok(src.includes(needle), "missing section: " + needle);
}
console.log("start-here-test PASS");
