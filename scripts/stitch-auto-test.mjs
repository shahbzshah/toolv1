#!/usr/bin/env node
/**
 * Auto-Stitch regression tests: output projection scan, partial resume,
 * dead-project relink, palette memory and single-screen coverage warning.
 * Pure helpers only — no Stitch, no DB.
 * Run: node scripts/stitch-auto-test.mjs
 */

import assert from "node:assert";

const { extractStitchOutputScreens, stitchRawScreenId, describeStitchOutputShape } =
  await import("../src/lib/stitch-output.ts");
const { decideResumeOutcome, decideDeadProjectRelink, decideStitchLinkAction } =
  await import("../src/lib/stitch-link.ts");
const { buildStitchProgress } = await import("../src/lib/stitch-progress.ts");
const { rememberDesignOnRegenerate, designMemoryBlock } =
  await import("../src/lib/design-memory.ts");
const { singleScreenCoverageWarning } = await import("../src/lib/coverage-match.ts");

let passed = 0;
let failed = 0;
function ok(name, cond, detail = "") {
  if (cond) {
    passed++;
    console.log(`PASS ${name}${detail ? " - " + detail : ""}`);
  } else {
    failed++;
    console.log(`FAIL ${name}${detail ? " - " + detail : ""}`);
  }
}
function run(name, fn) {
  try {
    fn();
    ok(name, true);
  } catch (err) {
    ok(name, false, err instanceof Error ? err.message : String(err));
  }
}

// ---- 1. Projection scan: index 0 AND 1 --------------------------------
const home = { id: "s-1", title: "Home", htmlCode: { downloadUrl: "https://x/1" } };
const pos = { id: "s-2", title: "POS", htmlCode: { downloadUrl: "https://x/2" } };
const stock = { id: "s-3", title: "Stock" };

run("scan finds screens at index 0 of TWO separate outputComponents", () => {
  const raw = {
    outputComponents: [
      { design: { screens: [home] } },
      { design: { screens: [pos] } },
    ],
  };
  const found = extractStitchOutputScreens(raw);
  assert.equal(found.length, 2);
  assert.deepEqual(found.map(stitchRawScreenId), ["s-1", "s-2"]);
});

run("scan finds screens at index 0 and 1 of ONE component", () => {
  const raw = { outputComponents: [{ design: { screens: [home, pos, stock] } }] };
  const found = extractStitchOutputScreens(raw);
  assert.equal(found.length, 3);
  assert.deepEqual(found.map((s) => s.title), ["Home", "POS", "Stock"]);
});

run("scan handles JSON string payload + duplicate ids", () => {
  const raw = JSON.stringify({
    outputComponents: [
      { design: { screens: [home, pos] } },
      { design: { screens: [{ ...home, id: "projects/p/screens/s-1" }] } },
    ],
  });
  const found = extractStitchOutputScreens(raw);
  assert.equal(found.length, 2);
});

run("scan keeps screens without ids and reads name refs", () => {
  const raw = {
    outputComponents: [
      { design: { screens: [{ name: "projects/p/screens/s-9", title: "Login" }] } },
      { design: { screens: [{ title: "No id" }] } },
    ],
  };
  const found = extractStitchOutputScreens(raw);
  assert.equal(found.length, 2);
  assert.equal(stitchRawScreenId(found[0]), "s-9");
});

run("scan returns [] and shape detail for an empty response", () => {
  const raw = { outputComponents: [{ text: "done" }] };
  assert.equal(extractStitchOutputScreens(raw).length, 0);
  const shape = describeStitchOutputShape(raw);
  assert.match(shape, /outputComponents=1/);
});

// ---- 2. Partial resume --------------------------------------------------
run("1 of 9 must continue generating, never 'already generated'", () => {
  assert.equal(decideResumeOutcome({ expected: 9, existingInBatch: 1 }), "continue-generation");
  assert.equal(decideResumeOutcome({ expected: 9, existingInBatch: 0 }), "continue-generation");
  assert.equal(decideResumeOutcome({ expected: 9, existingInBatch: 8 }), "continue-generation");
});
run("9 of 9 is complete", () => {
  assert.equal(decideResumeOutcome({ expected: 9, existingInBatch: 9 }), "complete");
  assert.equal(decideResumeOutcome({ expected: 9, existingInBatch: 12 }), "complete");
});
run("progress for 1 of 9 says 1 of 9 and 8 missing, not developing", () => {
  const p = buildStitchProgress({ linked: true, expected: 9, imported: 1, generating: false });
  assert.equal(p.developing, false);
  assert.equal(p.remaining, 8);
  assert.match(p.message, /1 of 9/);
  assert.match(p.message, /8 missing/);
  assert.doesNotMatch(p.message, /All 9/);
});

// ---- 3. Dead project relink (once, no loop) -----------------------------
run("dead project with its recorded batch relinks once", () => {
  assert.equal(
    decideDeadProjectRelink({
      linkedProjectId: "old-project",
      generatedBatchId: "stitch-old-project",
      localUploadsForLinkedBatch: 1,
    }),
    true
  );
  assert.equal(
    decideDeadProjectRelink({
      linkedProjectId: "old-project",
      generatedBatchId: null,
      localUploadsForLinkedBatch: 1,
    }),
    true
  );
});
run("fresh empty project after relink never relinks again", () => {
  assert.equal(
    decideDeadProjectRelink({
      linkedProjectId: "fresh-project",
      generatedBatchId: "stitch-old-project",
      localUploadsForLinkedBatch: 0,
    }),
    false
  );
  assert.equal(
    decideDeadProjectRelink({ linkedProjectId: null, generatedBatchId: "stitch-x", localUploadsForLinkedBatch: 3 }),
    false
  );
});
run("link action: base run relinks, fix send asks for link", () => {
  assert.equal(decideStitchLinkAction({ revision: false, linkUnavailable: true }), "relink");
  assert.equal(decideStitchLinkAction({ revision: true, linkUnavailable: true }), "needs-link");
  assert.equal(decideStitchLinkAction({ revision: false, linkUnavailable: false }), "resume");
});

// ---- 4. Palette / design memory ----------------------------------------
const existing = {
  colorScheme: "Remembered design (dark) — background #0B0F14, surface #121821, primary #FF6A00",
  style: "dark industrial POS",
  components: '["sidebar nav","order ticket"]',
};
run("palette memory survives a plain regenerate", () => {
  const kept = rememberDesignOnRegenerate(existing, {});
  assert.strictEqual(kept, existing);
  const block = designMemoryBlock(kept);
  assert.match(block, /DESIGN MEMORY/);
  assert.match(block, /#0B0F14/);
  assert.match(block, /#FF6A00/);
  assert.match(block, /dark industrial POS/);
});
run("palette memory resets only on shuffle or user pick", () => {
  assert.strictEqual(rememberDesignOnRegenerate(existing, { shuffleTheme: true }), null);
  assert.strictEqual(rememberDesignOnRegenerate(existing, { manualThemeId: "cobalt-lime" }), null);
  assert.strictEqual(rememberDesignOnRegenerate(existing, { manualPrimary: "#00aa88" }), null);
  assert.strictEqual(rememberDesignOnRegenerate(existing, { customPalette: { primary: "#111111" } }), null);
  assert.strictEqual(designMemoryBlock(null), "");
  assert.strictEqual(rememberDesignOnRegenerate(null, {}), null);
});

// ---- 5. Single-screen coverage warning ----------------------------------
const six = [
  "Barcode scanning",
  "Stock alerts",
  "Offline sales",
  "Expiry tracking",
  "Multi-currency",
  "Receipt printing",
];
run("6 features mapped to 1 screen gives a warning", () => {
  const warning = singleScreenCoverageWarning({
    results: six.map((f) => ({ covered: true, matchedFile: "pos.html" })),
    screenCount: 5,
  });
  assert.ok(warning, "expected a warning");
  assert.match(warning, /All 6 covered features/);
  assert.match(warning, /pos\.html/);
  assert.match(warning, /4 screens/);
});
run("features mapped to distinct screens have no warning", () => {
  const warning = singleScreenCoverageWarning({
    results: six.map((f, i) => ({ covered: true, matchedFile: i < 3 ? "pos.html" : "stock.html" })),
    screenCount: 2,
  });
  assert.strictEqual(warning, null);
});
run("covered features with no cited screen warn too", () => {
  const warning = singleScreenCoverageWarning({
    results: six.slice(0, 3).map(() => ({ covered: true, matchedFile: null })),
    screenCount: 2,
  });
  assert.ok(warning);
});
run("fewer than two covered features never warn", () => {
  assert.strictEqual(
    singleScreenCoverageWarning({ results: [{ covered: true, matchedFile: "home.html" }], screenCount: 1 }),
    null
  );
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
console.log("ALL PASS");
