#!/usr/bin/env node
/**
 * Stitch link decisions regression tests (dead-link classification, relink vs
 * needs-link, user-facing guidance).
 * Run: node scripts/stitch-link-test.mjs (or npm run test:stitch)
 */

process.removeAllListeners("warning");

const {
  STITCH_LINK_RESET,
  StitchLinkUnavailableError,
  decideStitchLinkAction,
  isStitchLinkUnavailable,
  stitchErrorCode,
  stitchImportLinkUnavailableMessage,
  stitchKeySourceLabel,
  stitchLinkUnavailableMessage,
  stitchErrorMessage,
} = await import("../src/lib/stitch-link.ts");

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

const errWith = (code, message) => Object.assign(new Error(message), { code });

// --- isStitchLinkUnavailable: true cases ----------------------------------
ok(
  "code NOT_FOUND -> unavailable",
  isStitchLinkUnavailable(errWith("NOT_FOUND", "Tool Call Failed [list_screens]")),
);
ok(
  "code PERMISSION_DENIED -> unavailable",
  isStitchLinkUnavailable(errWith("PERMISSION_DENIED", "Tool Call Failed [generate_screen_from_text]")),
);
ok(
  "message-only project not found -> unavailable",
  isStitchLinkUnavailable(new Error("Stitch project not found with this key")),
);
ok(
  "message-only permission denied -> unavailable",
  isStitchLinkUnavailable(new Error("PERMISSION_DENIED: caller does not have permission")),
);
ok(
  "message-only project does not exist -> unavailable",
  isStitchLinkUnavailable(new Error("The project does not exist or was deleted.")),
);
ok(
  "typed StitchLinkUnavailableError -> unavailable",
  isStitchLinkUnavailable(new StitchLinkUnavailableError("anything", "NOT_FOUND")),
);
ok(
  "linkUnavailable marker object -> unavailable",
  isStitchLinkUnavailable({ linkUnavailable: true }),
);

// --- isStitchLinkUnavailable: false cases ---------------------------------
ok(
  "timeout with UNKNOWN_ERROR -> not link gone",
  !isStitchLinkUnavailable(errWith("UNKNOWN_ERROR", "MCP error -32001: Request timed out")),
);
ok(
  "timeout message alone -> not link gone",
  !isStitchLinkUnavailable(new Error("Request timed out after 285000ms")),
);
ok(
  "rate limit -> not link gone",
  !isStitchLinkUnavailable(errWith("RATE_LIMITED", "rate limit exceeded, retry later")),
);
ok(
  "auth failed -> not link gone",
  !isStitchLinkUnavailable(errWith("AUTH_FAILED", "Stitch rejected the API key.")),
);
ok(
  "has no screens yet -> not link gone",
  !isStitchLinkUnavailable(new Error("That Stitch project has no screens yet — generate the design there first, then import.")),
);
ok(
  "screen html download failure with HTTP 404 detail -> not link gone",
  !isStitchLinkUnavailable(
    new Error(
      "STITCH_HTML_UNAVAILABLE: 1 screen file(s) could not be downloaded from Stitch. sell-cart.html: Tool Call Failed [get_screen]: Request contains an invalid argument. (REST screen HTML fallback failed (file=projects/1/files/node_2; media HTTP 404; file HTTP 404))",
    ),
  ),
);
ok(
  "download blocked -> not link gone",
  !isStitchLinkUnavailable(new Error("STITCH_DOWNLOAD_BLOCKED: sign-in redirect")),
);
ok(
  "api keys not supported -> not link gone",
  !isStitchLinkUnavailable(new Error("API keys are not supported by this API.")),
);
ok("empty error -> not link gone", !isStitchLinkUnavailable(new Error("")));
ok("null -> not link gone", !isStitchLinkUnavailable(null));

// --- decideStitchLinkAction ------------------------------------------------
ok(
  "base run on dead link -> relink",
  decideStitchLinkAction({ revision: false, linkUnavailable: true }) === "relink",
);
ok(
  "revision on dead link -> needs-link",
  decideStitchLinkAction({ revision: true, linkUnavailable: true }) === "needs-link",
);
ok(
  "base run on healthy link -> resume",
  decideStitchLinkAction({ revision: false, linkUnavailable: false }) === "resume",
);
ok(
  "revision on healthy link -> resume",
  decideStitchLinkAction({ revision: true, linkUnavailable: false }) === "resume",
);

// --- messages / helpers -----------------------------------------------------
ok("key source label yours", stitchKeySourceLabel("yours") === "your Stitch key");
ok("key source label shared", stitchKeySourceLabel("shared") === "the shared app Stitch key");
ok("key source label env", stitchKeySourceLabel("env") === "the STITCH_API_KEY env key");
ok("key source label null fallback", stitchKeySourceLabel(null) === "the connected Stitch key");

const yoursMsg = stitchLinkUnavailableMessage("yours");
ok(
  "link message names key source + actions",
  yoursMsg.includes("your Stitch key") &&
    yoursMsg.includes("Unlink") &&
    yoursMsg.includes("Send to Stitch (auto)") &&
    yoursMsg.includes("Settings"),
);
ok(
  "link message for shared key",
  stitchLinkUnavailableMessage("shared").includes("the shared app Stitch key"),
);
const importMsg = stitchImportLinkUnavailableMessage("env");
ok(
  "import message names key source + settings",
  importMsg.includes("the STITCH_API_KEY env key") && importMsg.includes("Settings"),
);

ok("STITCH_LINK_RESET clears all five link fields", (() => {
  const keys = Object.keys(STITCH_LINK_RESET).sort().join(",");
  return (
    keys === "generatedAt,generatedBatchId,generatingAt,generationKey,stitchProjectId" &&
    Object.values(STITCH_LINK_RESET).every((v) => v === null)
  );
})());

ok(
  "StitchLinkUnavailableError.from preserves code",
  StitchLinkUnavailableError.from(errWith("PERMISSION_DENIED", "denied")).code === "PERMISSION_DENIED",
);
ok(
  "StitchLinkUnavailableError.from defaults NOT_FOUND",
  StitchLinkUnavailableError.from(new Error("project not found")).code === "NOT_FOUND",
);
ok("stitchErrorCode reads string code", stitchErrorCode({ code: "NOT_FOUND" }) === "NOT_FOUND");
ok("stitchErrorMessage reads message", stitchErrorMessage({ message: "boom" }) === "boom");

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
console.log("ALL PASS");
