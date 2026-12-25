#!/usr/bin/env node
/**
 * Stitch retention + import merge + canvas duplicate regression tests.
 *  - decideScreenMerge: sync/import must never write an older Stitch screen
 *    over an improved local one ("Check if applied" reverting Lint 46 -> 0,
 *    18 floor image-missing-alt).
 *  - planCanvasRetarget / pickCanonicalScreenIds / isCanvasRetargetApplied:
 *    edits must land on the project canvas and duplicate canvas copies must
 *    collapse to one instance per design screen (12 visible instances for 7
 *    distinct titles -> 7), verified on a fresh canvas read.
 * Run: node scripts/stitch-merge-test.mjs (or npm run test:stitch-merge)
 */

process.removeAllListeners("warning");

const {
  chooseNewestDuplicate,
  compareLintRank,
  decideScreenMerge,
  isIncompleteScreenHtml,
  screenRefId,
  screenTitleKey,
} = await import("../src/lib/stitch-merge.ts");
const {
  canvasScreenIds,
  isCanvasRetargetApplied,
  pickCanonicalScreenIds,
  pickNewestScreenIds,
  planCanvasDedupe,
  planCanvasRetarget,
} = await import("../src/lib/stitch-canvas.ts");
const { lintDesignFiles } = await import("../src/lib/design-lint.ts");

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

// --- fixtures ---------------------------------------------------------------
const head = `<!doctype html><html><head>\n<meta name="viewport" content="width=device-width, initial-scale=1">\n<title>Home</title>\n</head><body>\n`;
const tail = `\n</body></html>`;
const rows = "<p>Row of account activity.</p>\n".repeat(40);
// Older Stitch screen: two images without alt, body far below the fold.
const unfixedHtml = `${head}${rows}<img src="chart.png">\n<img src="logo.png">${tail}`;
// Improved screen: same images with alt text.
const fixedHtml = `${head}${rows}<img src="chart.png" alt="Balance chart">\n<img src="logo.png" alt="Logo">${tail}`;
// Legacy 60k-style slices (cut before </body>, no marker).
const legacyFixedSlice = fixedHtml.slice(0, fixedHtml.indexOf("</body>"));
const legacyUnfixedSlice = unfixedHtml.slice(0, unfixedHtml.indexOf("</body>"));

// --- ids ---------------------------------------------------------------------
ok("screenRefId keeps bare ids", screenRefId("abc123") === "abc123");
ok(
  "screenRefId strips projects/<p>/screens/ prefix",
  screenRefId("projects/4115/screens/abc123") === "abc123"
);
ok("screenRefId ignores non-strings", screenRefId(undefined) === "" && screenRefId(42) === "");
ok(
  "screenTitleKey normalises titles",
  screenTitleKey("Home Screen!") === "home screen" && screenTitleKey("home-screen") === "home screen"
);

// --- incomplete detection ----------------------------------------------------
ok("complete document is not incomplete", !isIncompleteScreenHtml(fixedHtml));
ok("empty html is incomplete", isIncompleteScreenHtml(""));
ok("legacy 60k slice (no closing tags) is incomplete", isIncompleteScreenHtml(legacyFixedSlice));
ok(
  "trimmed row marker is incomplete",
  isIncompleteScreenHtml(`${fixedHtml}<!--truncated-->`)
);
ok(
  "inline font blob row is incomplete",
  isIncompleteScreenHtml(`${head}<style>@font-face{src:url(data:font/woff2;base64,AAA)}</style>${tail}`)
);

// --- decideScreenMerge -------------------------------------------------------
ok(
  "identical content -> same (no write)",
  decideScreenMerge({ filename: "home.html", existingContent: fixedHtml, incomingContent: fixedHtml }).choice === "same"
);
ok(
  "no local copy -> update",
  decideScreenMerge({ filename: "home.html", existingContent: "", incomingContent: unfixedHtml }).choice === "update"
);
ok(
  "empty incoming -> keep",
  decideScreenMerge({ filename: "home.html", existingContent: fixedHtml, incomingContent: "   " }).choice === "keep"
);

// THE bug: local improved screen (alt added), Stitch still returns the old one.
const downgrade = decideScreenMerge({
  filename: "home.html",
  existingContent: fixedHtml,
  incomingContent: unfixedHtml,
});
ok("improved local screen is NOT overwritten by the older Stitch screen", downgrade.choice === "keep", downgrade.reason);

// Stitch actually applied the fixes: incoming is better -> update.
const upgrade = decideScreenMerge({
  filename: "home.html",
  existingContent: unfixedHtml,
  incomingContent: fixedHtml,
});
ok("incoming screen with the fixes replaces the local one", upgrade.choice === "update", upgrade.reason);

// Same lint quality, different bytes (worker inlined assets): update still lands.
const equalRank = decideScreenMerge({
  filename: "home.html",
  existingContent: `${fixedHtml}\n<!--local-->`,
  incomingContent: fixedHtml,
});
ok("equal lint quality -> update (refreshes still land)", equalRank.choice === "update", equalRank.reason);

// Incoming partial document must never replace a full local document.
const incomingPartial = decideScreenMerge({
  filename: "home.html",
  existingContent: fixedHtml,
  incomingContent: unfixedHtml.slice(0, 120),
});
ok("incomplete incoming never replaces a full local screen", incomingPartial.choice === "keep", incomingPartial.reason);

// Legacy local 60k slice of the FIXED screen vs the full OLD Stitch screen:
// the slice carries the fixes, so it is kept (prefix comparison).
const legacyKeep = decideScreenMerge({
  filename: "home.html",
  existingContent: legacyFixedSlice,
  incomingContent: unfixedHtml,
});
ok("legacy slice with the fixes is kept over the old full screen", legacyKeep.choice === "keep", legacyKeep.reason);

// Legacy local 60k slice of the OLD screen vs the full FIXED Stitch screen:
// incoming wins and heals the truncation.
const legacyHeal = decideScreenMerge({
  filename: "home.html",
  existingContent: legacyUnfixedSlice,
  incomingContent: fixedHtml,
});
ok("legacy sliced row is healed by the fixed incoming screen", legacyHeal.choice === "update", legacyHeal.reason);

// Rank sanity: fewer floor findings beats a higher weighted score.
const fixedReport = lintDesignFiles([{ filename: "home.html", content: fixedHtml }]);
const unfixedReport = lintDesignFiles([{ filename: "home.html", content: unfixedHtml }]);
ok(
  "fixtures lint as expected",
  fixedReport.counts.floor === 0 && unfixedReport.counts.floor === 2 && fixedReport.score > unfixedReport.score,
  `fixed=${fixedReport.score} unfixed=${unfixedReport.score}`
);
ok("compareLintRank ranks fixed above unfixed", compareLintRank(fixedReport, unfixedReport) > 0);
ok("compareLintRank is symmetric", compareLintRank(unfixedReport, fixedReport) < 0);

// --- planCanvasRetarget ------------------------------------------------------
const ref = (id) => `projects/4115/screens/${id}`;
const inst = (id, source, label, x) => ({ id, sourceScreen: ref(source), label, x, y: 0 });
const instances = [
  inst("i-home", "s-home", "Home", 0),
  inst("i-wallet", "s-wallet", "Wallet", 1),
  { id: "i-ds", sourceAsset: "projects/4115/designSystems/ds1", x: 2, y: 0 },
];
const titles = new Map([
  ["s-home", "Home"],
  ["s-wallet", "Wallet"],
]);
const revisions = [
  { id: "r-wallet", title: "Wallet" },
  { id: "r-home", title: "Home" },
];
const plan = planCanvasRetarget({
  projectId: "4115",
  instances,
  selectedIds: ["s-home", "s-wallet"],
  titlesById: titles,
  revisions,
});
ok("title match retargets every edited instance", plan.retargeted === 2, `retargeted=${plan.retargeted}`);
const byId = new Map(plan.instances.map((i) => [i.id, i]));
ok("Home instance points at its revision", byId.get("i-home")?.sourceScreen === ref("r-home"));
ok("Wallet instance points at its revision", byId.get("i-wallet")?.sourceScreen === ref("r-wallet"));
ok("positions/labels preserved", byId.get("i-home")?.x === 0 && byId.get("i-wallet")?.label === "Wallet");
ok(
  "non-screen canvas entries untouched",
  plan.instances.length === 3 && byId.get("i-ds")?.sourceAsset === "projects/4115/designSystems/ds1"
);
ok(
  "revisionIds returned for verification",
  plan.revisionIds.length === 2 && plan.revisionIds.includes("r-home") && plan.revisionIds.includes("r-wallet")
);

// Titles missing on the pre-edit list: match on the instance label instead.
const labelPlan = planCanvasRetarget({
  projectId: "4115",
  instances,
  selectedIds: [ref("s-home"), ref("s-wallet")],
  titlesById: new Map(),
  revisions,
});
ok("label match works when titles are missing", labelPlan.retargeted === 2);

// Renamed screens: titles AND labels don't match, counts line up -> canvas order.
const renamedPlan = planCanvasRetarget({
  projectId: "4115",
  instances: [inst("i-a", "s-a", "Alpha", 0), inst("i-b", "s-b", "Beta", 1)],
  selectedIds: ["s-a", "s-b"],
  titlesById: new Map([
    ["s-a", "Alpha"],
    ["s-b", "Beta"],
  ]),
  revisions: [
    { id: "r-1", title: "Refined thing one" },
    { id: "r-2", title: "Refined thing two" },
  ],
});
const renamed = new Map(renamedPlan.instances.map((i) => [i.id, i]));
ok(
  "order fallback maps revisions when counts line up",
  renamedPlan.retargeted === 2 && renamed.get("i-a")?.sourceScreen === ref("r-1") && renamed.get("i-b")?.sourceScreen === ref("r-2")
);

// Counts do not line up and nothing matches by title -> no guess, no retarget.
const mismatchPlan = planCanvasRetarget({
  projectId: "4115",
  instances: [inst("i-a", "s-a", "Alpha", 0), inst("i-b", "s-b", "Beta", 1)],
  selectedIds: ["s-a", "s-b"],
  titlesById: new Map(),
  revisions: [{ id: "r-1", title: "Refined thing one" }],
});
ok("no guess when counts mismatch", mismatchPlan.retargeted === 0 && mismatchPlan.instances.length === 2);

// Full "projects/<p>/screens/<id>" ids in revisions (and duplicates) still work.
const fullRefPlan = planCanvasRetarget({
  projectId: "4115",
  instances: [
    inst("i-home", "s-home", "Home", 0),
    inst("i-home-dup", "s-home", "Home", 5),
  ],
  selectedIds: ["s-home"],
  titlesById: new Map([["s-home", "Home"]]),
  revisions: [{ id: ref("r-home"), title: "Home" }],
});
ok(
  "full-ref revision ids retarget and duplicate canvas entries collapse",
  fullRefPlan.retargeted === 1 &&
    fullRefPlan.collapsed === 1 &&
    fullRefPlan.instances.length === 1 &&
    fullRefPlan.instances[0].sourceScreen === ref("r-home") &&
    fullRefPlan.revisionIds[0] === "r-home"
);

// --- Stitch duplicates (bug report: 12 visible screens, 7 distinct titles) ---
const dupSpec = [
  ["Export & ZIP", 3],
  ["Resize & Upscale", 3],
  ["Batch Workspace", 2],
  ["Compare", 1],
  ["Presets", 1],
  ["Pro", 1],
  ["Settings", 1],
];
const dupInstances = [];
const dupScreens = [];
const dupTitlesById = new Map();
let seq = 0;
for (const [title, copies] of dupSpec) {
  for (let c = 0; c < copies; c += 1) {
    seq += 1;
    const sid = `s-${seq}`;
    dupInstances.push(inst(`i-${seq}`, sid, title, seq));
    dupScreens.push({ id: sid, title });
    dupTitlesById.set(sid, title);
  }
}
const distinctTitles = [...new Set(dupSpec.map(([title]) => title))];
const canonicalIds = [];
{
  const seen = new Set();
  for (const s of dupScreens) {
    if (seen.has(s.title)) continue;
    seen.add(s.title);
    canonicalIds.push(s.id);
  }
}
ok(
  "fixture has 12 canvas instances and 7 distinct titles",
  dupInstances.length === 12 && distinctTitles.length === 7 && canonicalIds.length === 7
);
const dupRevisions = distinctTitles.map((title, i) => ({ id: `r-${i + 1}`, title }));

// Canonical selection: one screen per distinct title, canvas order.
const picked = pickCanonicalScreenIds({ instances: dupInstances, screens: dupScreens });
ok(
  "pickCanonicalScreenIds selects one screen per distinct title in canvas order",
  picked.selectedIds.join(",") === "s-1,s-4,s-7,s-9,s-10,s-11,s-12",
  picked.selectedIds.join(",")
);
ok(
  "pickCanonicalScreenIds keeps titles for every known id (duplicates too)",
  picked.titlesById.size === 12 && picked.titlesById.get("s-3") === "Export & ZIP"
);
const labelOnly = pickCanonicalScreenIds({ instances: dupInstances, screens: [] });
ok(
  "pickCanonicalScreenIds falls back to instance labels",
  labelOnly.selectedIds.length === 7 && labelOnly.titlesById.get("s-2") === "Export & ZIP"
);
const noCanvas = pickCanonicalScreenIds({ instances: [], screens: dupScreens });
ok(
  "pickCanonicalScreenIds falls back to listed screens without a canvas",
  noCanvas.selectedIds.join(",") === "s-1,s-4,s-7,s-9,s-10,s-11,s-12"
);

// The reported bug: 12 instances + 7 revisions (one per canonical screen) ->
// retarget the 7 surviving instances and collapse the 5 duplicate copies.
const dupPlan = planCanvasRetarget({
  projectId: "4115",
  instances: dupInstances,
  selectedIds: canonicalIds,
  titlesById: dupTitlesById,
  revisions: dupRevisions,
});
ok(
  "12 canvas instances with 7 distinct titles collapse to 7",
  dupPlan.retargeted === 7 && dupPlan.collapsed === 5 && dupPlan.instances.length === 7,
  `retargeted=${dupPlan.retargeted} collapsed=${dupPlan.collapsed} left=${dupPlan.instances.length}`
);
ok(
  "the first canvas copy of each title survives",
  dupPlan.instances.map((i2) => i2.id).join(",") === "i-1,i-4,i-7,i-9,i-10,i-11,i-12",
  dupPlan.instances.map((i2) => i2.id).join(",")
);
ok(
  "each surviving screen points at its own revision",
  dupPlan.instances.every((i2, k) => i2.sourceScreen === ref(`r-${k + 1}`))
);
ok(
  "verification ids are the 7 distinct revisions",
  dupPlan.revisionIds.length === 7 && new Set(dupPlan.revisionIds).size === 7
);

// Stale selection (all 12 screens sent -> 12 duplicate-title revisions): the
// first revision per title still wins and the canvas collapses to 7.
const allSids = dupInstances.map((i2) => screenRefId(i2.sourceScreen));
const staleRevs = [
  ...dupRevisions,
  ...dupRevisions.map((r2, k) => ({ id: `r-extra-${k + 1}`, title: r2.title })),
];
const stalePlan = planCanvasRetarget({
  projectId: "4115",
  instances: dupInstances,
  selectedIds: allSids,
  titlesById: dupTitlesById,
  revisions: staleRevs,
});
ok(
  "duplicate-title revisions still collapse the canvas to 7",
  stalePlan.retargeted === 7 &&
    stalePlan.collapsed === 5 &&
    stalePlan.instances.length === 7 &&
    stalePlan.revisionIds.join(",") === "r-1,r-2,r-3,r-4,r-5,r-6,r-7",
  `retargeted=${stalePlan.retargeted} collapsed=${stalePlan.collapsed} revs=${stalePlan.revisionIds.join(",")}`
);

// Editing one screen must not touch other groups' duplicates.
const subsetPlan = planCanvasRetarget({
  projectId: "4115",
  instances: [
    inst("i-e1", "s-e1", "Export & ZIP", 0),
    inst("i-e2", "s-e2", "Export & ZIP", 1),
    inst("i-set", "s-set", "Settings", 2),
  ],
  selectedIds: ["s-set"],
  titlesById: new Map([
    ["s-e1", "Export & ZIP"],
    ["s-e2", "Export & ZIP"],
    ["s-set", "Settings"],
  ]),
  revisions: [{ id: "r-set", title: "Settings" }],
});
ok(
  "non-edited duplicate group stays untouched",
  subsetPlan.retargeted === 1 && subsetPlan.collapsed === 0 && subsetPlan.instances.length === 3
);

// Post-PATCH verification on a fresh canvas read.
ok(
  "verification passes on a re-read equal to the plan",
  isCanvasRetargetApplied({
    projectId: "4115",
    after: dupPlan.instances,
    expectedInstances: 7,
    targetRevisionIds: dupPlan.revisionIds,
    retargeted: dupPlan.retargeted,
  })
);
ok(
  "verification fails when duplicates remained on the canvas (12 instances)",
  !isCanvasRetargetApplied({
    projectId: "4115",
    after: dupInstances,
    expectedInstances: 7,
    targetRevisionIds: dupPlan.revisionIds,
    retargeted: dupPlan.retargeted,
  })
);
ok(
  "verification fails when one screen still points at an old screen",
  !isCanvasRetargetApplied({
    projectId: "4115",
    after: dupPlan.instances.map((x, k) =>
      k === 0 ? { ...x, sourceScreen: "projects/4115/screens/s-1" } : x
    ),
    expectedInstances: 7,
    targetRevisionIds: dupPlan.revisionIds,
    retargeted: dupPlan.retargeted,
  })
);

// No revisions -> nothing to do.
ok(
  "no revisions -> no retarget",
  planCanvasRetarget({
    projectId: "4115",
    instances,
    selectedIds: ["s-home"],
    titlesById: titles,
    revisions: [],
  }).retargeted === 0
);

// --- Fix Pack 7 Task 5: duplicate revisions, canvas collapse verification ---

// canvasScreenIds: canvas order, only /screens/ refs, ignores design-system.
const mixedInstances = [
  { id: "i1", sourceScreen: "projects/4115/screens/s-1", label: "Home", x: 0, y: 0 },
  { id: "i-ds", sourceScreen: "projects/4115/designSystems/ds-1", label: "DS", x: 1, y: 0 },
  { id: "i2", sourceScreen: "projects/4115/screens/s-1", label: "Home copy", x: 2, y: 0 },
  { id: "i3", sourceScreen: "projects/4115/screens/s-2", label: "Paywall", x: 3, y: 0 },
  { id: "i4", sourceScreen: "projects/4115/screens/s-3", label: "Paywall", x: 4, y: 0 },
];
ok(
  "canvasScreenIds keeps distinct /screens/ ids in canvas order (ignores design system + duplicate)",
  canvasScreenIds(mixedInstances).join(",") === "s-1,s-2,s-3",
  canvasScreenIds(mixedInstances).join(",")
);

// Duplicate collapse keeps the edited revision when known, reports the title.
const paywallTitles = new Map([
  ["s-2", "Subscription Paywall"],
  ["s-3", "Subscription Paywall"],
  ["s-1", "Home"],
]);
const paywallInstances = [
  { id: "i1", sourceScreen: "projects/4115/screens/s-1", label: "Home", x: 0, y: 0 },
  { id: "i-ds", sourceScreen: "projects/4115/designSystems/ds-1", label: "DS", x: 1, y: 0 },
  { id: "i3", sourceScreen: "projects/4115/screens/s-2", label: "Paywall", x: 3, y: 0 },
  { id: "i4", sourceScreen: "projects/4115/screens/s-3", label: "Paywall", x: 4, y: 0 },
];
const paywallPlan = planCanvasDedupe({
  instances: paywallInstances,
  titlesById: paywallTitles,
  preferIds: ["s-3"],
});
ok(
  "planCanvasDedupe collapses 2 Paywall cards to 1 and reports the duplicate title",
  paywallPlan.collapsed === 1 &&
    paywallPlan.instances.length === 3 &&
    paywallPlan.duplicates.length === 1 &&
    planCanvasDedupe({ instances: paywallPlan.instances, titlesById: paywallTitles, preferIds: ["s-3"] }).collapsed === 0,
  `collapsed=${paywallPlan.collapsed} left=${paywallPlan.instances.length}`
);
ok(
  "duplicate collapse keeps the preferred edited revision card (not the original)",
  paywallPlan.instances.some((i2) => screenRefId(i2.sourceScreen) === "s-3") &&
    !paywallPlan.instances.some((i2) => screenRefId(i2.sourceScreen) === "s-2") &&
    paywallPlan.duplicates[0].keptId === "s-3" &&
    paywallPlan.duplicates[0].title === "Subscription Paywall"
);

// Import duplicate candidates: edited Paywall adds $6.99 line -> wins over original.
const paywallOriginal = fixedHtml.replace("</body>", "<p>Monthly plan</p></body>");
const paywallUpdated = fixedHtml.replace("</body>", "<p>Monthly plan — $6.99/month</p></body>");
ok(
  "chooseNewestDuplicate picks the edited revision with the added plan line",
  chooseNewestDuplicate(
    [
      { id: "orig", content: paywallOriginal },
      { id: "rev", content: paywallUpdated },
    ],
    paywallOriginal
  ) === 1
);
const tieA = fixedHtml.replace("</body>", "<p>Plan Alpha</p></body>");
const tieB = fixedHtml.replace("</body>", "<p>Plan Bravo</p></body>");
ok(
  "chooseNewestDuplicate prefers the locally matching revision on an exact tie",
  chooseNewestDuplicate(
    [
      { id: "orig", content: tieA },
      { id: "rev", content: tieB },
    ],
    tieA
  ) === 0
);

// pagedNewestScreenIds picks one id per title, preferring the minted revision.
const listedWithDupes = [
  { id: "s-paywall-old", title: "Subscription Paywall" },
  { id: "s-home", title: "Home" },
  { id: "s-paywall-new", title: "Subscription Paywall" },
];
const newestIds = pickNewestScreenIds({
  screens: listedWithDupes,
  preferIds: ["s-paywall-new"],
});
ok(
  "pickNewestScreenIds returns one screen per title (preferred revision wins)",
  newestIds.length === 2 &&
    newestIds.includes("s-paywall-new") &&
    !newestIds.includes("s-paywall-old") &&
    newestIds.includes("s-home"),
  newestIds.join(",")
);
const newestIdsNoPref = pickNewestScreenIds({ screens: listedWithDupes });
ok(
  "pickNewestScreenIds without a preference keeps the LAST revision per title",
  newestIdsNoPref.length === 2 && newestIdsNoPref.includes("s-paywall-new")
);

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
console.log("ALL PASS");

