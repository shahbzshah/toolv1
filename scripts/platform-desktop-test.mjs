import assert from "node:assert";
import fs from "node:fs";
const p = fs.readFileSync("src/lib/platforms.ts", "utf8");
assert.match(p, /"desktop"/);
assert.match(p, /PC Desktop/);
const prompt = fs.readFileSync("src/app/api/stitch-prompt/route.ts", "utf8");
assert.match(prompt, /PC desktop application/);
assert.match(prompt, /no bottom nav, no FAB/);
console.log("platform desktop ok");
