#!/usr/bin/env node
/**
 * Design pilot regression tests (pure theme selection + deterministic lint).
 * Run: node scripts/design-pilot-test.mjs (or npm run test:design)
 */

process.removeAllListeners("warning");

const {
  PILOT_THEMES,
  dealThemeCandidates,
  describeDesignTheme,
  getDesignTheme,
  parseDesignThemeSnapshot,
  pickValidThemeCandidate,
  themeMemoryWeight,
  themePromptBlock,
  themeCandidatesList,
} = await import("../src/lib/design-themes.ts");
const { lintDesignFiles, parseCssColor, contrastRatio } = await import(
  "../src/lib/design-lint.ts"
);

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

ok("five sample-derived themes exist", PILOT_THEMES.length === 5);
ok("theme ids are unique", new Set(PILOT_THEMES.map((t) => t.id)).size === PILOT_THEMES.length);
ok(
  "themes have no default marker",
  PILOT_THEMES.every((t) => !("isDefault" in t) && !("default" in t))
);

const requiredTokens = [
  "bg", "surface", "raised", "border", "ink", "inkMuted", "inkSubtle",
  "primary", "onPrimary", "secondary", "onSecondary", "accent",
  "success", "warning", "danger", "focusRing",
];
ok(
  "every theme has all 16 color tokens",
  PILOT_THEMES.every((t) => requiredTokens.every((k) => /^#[0-9a-f]{6}$/i.test(t.tokens[k] || "")))
);

const contrastFailures = [];
for (const t of PILOT_THEMES) {
  const pairs = [
    ["ink/bg", t.tokens.ink, t.tokens.bg, 4.5],
    ["ink/surface", t.tokens.ink, t.tokens.surface, 4.5],
    ["muted/surface", t.tokens.inkMuted, t.tokens.surface, 3],
    ["onPrimary/primary", t.tokens.onPrimary, t.tokens.primary, 4.5],
  ];
  for (const [label, fg, bg, min] of pairs) {
    const ratio = contrastRatio(parseCssColor(fg), parseCssColor(bg));
    if (ratio < min) contrastFailures.push(`${t.id} ${label} ${ratio.toFixed(2)}<${min}`);
  }
}
ok("core text/action contrast pairs meet targets", contrastFailures.length === 0, contrastFailures.join("; "));

const themeIds = new Set(PILOT_THEMES.map((t) => t.id));
const dealA = dealThemeCandidates({ count: 3, rng: () => 0.01 });
const dealB = dealThemeCandidates({ count: 3, rng: () => 0.99 });
ok("random deal returns 3 unique candidates", dealA.length === 3 && new Set(dealA.map((t) => t.id)).size === 3);
ok("random deal is not fixed/default", dealA.map((t) => t.id).join() !== dealB.map((t) => t.id).join());
ok("deal only returns catalog themes", [...dealA, ...dealB].every((t) => themeIds.has(t.id)));

const recentDeal = dealThemeCandidates({
  memory: { recentThemeIds: ["oscillate-lime", "obsidian-coral"], likedThemeIds: [], dislikedThemeIds: [] },
  count: 3,
  rng: () => 0.4,
});
ok(
  "recent themes are skipped when enough others exist",
  recentDeal.every((t) => !["oscillate-lime", "obsidian-coral"].includes(t.id))
);

const mem = { recentThemeIds: [], likedThemeIds: ["cobalt-lime"], dislikedThemeIds: ["cool-mist-light"] };
ok(
  "memory weights likes above neutral above dislikes",
  themeMemoryWeight("cobalt-lime", mem) > 1 &&
    themeMemoryWeight("aubergine-amber", mem) === 1 &&
    themeMemoryWeight("cool-mist-light", mem) < 1
);

ok("valid AI pick accepted", pickValidThemeCandidate(PILOT_THEMES, "cobalt-lime")?.id === "cobalt-lime");
ok("invalid AI pick rejected (falls back randomly)", pickValidThemeCandidate(PILOT_THEMES, "made-up-theme") === null);

const sampleTheme = getDesignTheme("oscillate-lime");
const desc = describeDesignTheme(sampleTheme);
ok("theme description includes exact tokens", desc.includes(sampleTheme.tokens.bg) && desc.includes(sampleTheme.tokens.primary));
const block = themePromptBlock(sampleTheme);
ok(
  "prompt block carries theme + floor guardrails",
  block.includes("Oscillate Lime") && block.includes("QUALITY FLOOR") && block.includes("reduced motion") && block.includes(sampleTheme.tokens.primary)
);
const snapshot = parseDesignThemeSnapshot(
  JSON.stringify({ theme: sampleTheme, candidates: themeCandidatesList(PILOT_THEMES.slice(0, 3)) })
);
ok("theme snapshot round-trips", snapshot?.theme.id === "oscillate-lime" && snapshot.candidates.length === 3);

// --- Design Lint fixtures --------------------------------------------------
const cleanHtml = `<!doctype html><html><head>
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Home</title>
<style>
.card { color: #111111; background: #ffffff; font-size: 16px; }
.card:focus-visible { outline: 2px solid #111111; }
@media (prefers-reduced-motion: reduce) { *, *::before, *::after { transition-duration: 0.01ms !important; animation-duration: 0.01ms !important; } }
</style></head><body>
<label for="email">Email</label><input id="email" type="email">
<button>Send</button>
<button class="theme-toggle" aria-label="Switch theme">Theme</button>
<img src="chart.png" alt="Balance chart">
<div class="card" style="transition: opacity 0.2s">Balance</div>
</body></html>`;
const cleanReport = lintDesignFiles([{ filename: "home.html", content: cleanHtml }]);
ok("clean fixture has no lint findings", cleanReport.findings.length === 0 && cleanReport.score === 100, JSON.stringify(cleanReport.findings));

const badHtml = `<!doctype html><html><head><style>
.muted { color: #999999; background: #ffffff; font-size: 16px; }
button:focus { outline: none; }
.card { transition: all 0.2s; }
</style></head><body>
<img src="x.png">
<input type="email" placeholder="Email">
<button><svg></svg></button>
<span class="uppercase tracking-widest">Overview</span>
<span class="uppercase tracking-widest">Wallet</span>
<span class="uppercase tracking-widest">History</span>
<span class="uppercase tracking-widest">Settings</span>
<h1 class="text-transparent bg-clip-text">Welcome</h1>
<p class="muted">Low contrast copy</p>
</body></html>`;
const badReport = lintDesignFiles([{ filename: "bad.html", content: badHtml }]);
const rules = new Set(badReport.findings.map((f) => f.ruleId));
for (const rule of [
  "missing-viewport",
  "image-missing-alt",
  "form-control-without-label",
  "button-without-name",
  "focus-outline-removed",
  "motion-without-reduced-motion",
  "contrast",
  "repeated-tracked-caps",
  "gradient-headline",
]) {
  ok(`lint detects ${rule}`, rules.has(rule));
}
ok("bad fixture score drops", badReport.score < 100 && badReport.counts.floor > 0 && !badReport.ok);

// --- Engine taste rules ---------------------------------------------------
const tasteHtml = `<!doctype html><html><head>
<meta name="viewport" content="width=device-width, initial-scale=1"><title>Taste</title>
<style>
.hero { background: linear-gradient(90deg, #7c3aed, #a855f7); }
.glass { backdrop-filter: blur(12px); background: rgba(255,255,255,0.1); }
.soft { box-shadow: inset 2px 2px 6px rgba(255,255,255,.4), inset -2px -2px 6px rgba(0,0,0,.2); }
.p1 { background: #ffe4ec; color: #222222; }
.p2 { background: #e0f2ff; color: #222222; }
.dark { background: #0b0b0d; }
.dark .row { border-bottom: 1px solid rgba(255, 255, 255, 0.06); }
</style></head><body>
<div class="dark"><p class="row">--</p></div>
<p>🚀 Launch</p>
</body></html>`;
const tasteReport = lintDesignFiles([{ filename: "taste.html", content: tasteHtml }]);
const tasteRules = new Set(tasteReport.findings.map((f) => f.ruleId));
for (const rule of [
  "gradient",
  "glass-blur",
  "neumorphism",
  "emoji-icon",
  "ai-purple",
  "pastel-softness",
  "faint-hairline",
  "placeholder-copy",
  "missing-theme-toggle",
]) {
  ok(`lint detects ${rule}`, tasteRules.has(rule));
}
const cleanTasteReport = lintDesignFiles([{ filename: "taste.html", content: cleanHtml }]);
ok(
  "clean fixture passes the engine taste rules",
  !cleanTasteReport.findings.some((f) =>
    ["gradient", "glass-blur", "neumorphism", "emoji-icon", "ai-purple", "pastel-softness", "faint-hairline", "placeholder-copy", "missing-theme-toggle"].includes(f.ruleId)
  ),
  cleanTasteReport.findings.map((f) => f.ruleId).join(", ")
);

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
console.log("ALL PASS");
