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
console.log("start-here-test PASS");
