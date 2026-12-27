#!/usr/bin/env node
/**
 * FIX 2026-12-26 — Hunter review 502 loop:
 *   AI retry-with-fallback policy, cached review instead of hard 502,
 *   single-flight client state + clean error card, settings password forms.
 * Run: node scripts/review-retry-test.mjs (or npm run test:review)
 */
import { readFileSync } from "node:fs";
import { isRetryableAiError, pickFallbackTarget } from "../src/lib/ai-retry.ts";

const root = new URL("../", import.meta.url);
const read = (p) => readFileSync(new URL(p, root), "utf8");
let fails = 0;
const check = (name, cond) => {
  console.log((cond ? "PASS" : "FAIL") + " " + name);
  if (!cond) fails++;
};

// --- R1: retryable classification -------------------------------------------
const err = (m, name) => Object.assign(new Error(m), name ? { name } : {});
check(
  "R1 timeout is retryable",
  isRetryableAiError(err("The operation was aborted due to timeout")) === true
);
check(
  "R1 empty reply is retryable",
  isRetryableAiError(err("megahai API returned an empty response.")) === true
);
check(
  "R1 429 / 5xx are retryable",
  isRetryableAiError(err("megahai API error 429 (model auto): slow down")) === true &&
    isRetryableAiError(err("megahai API error 502 (model auto): bad gateway")) === true &&
    isRetryableAiError(err("openai API error 503 (model gpt-4o): down")) === true
);
check(
  "R1 rejected key (401) is not retryable",
  isRetryableAiError(err("megahai API error 401 (model auto): unauthorized")) === false
);
check(
  "R1 dead model (404/410) is not retryable",
  isRetryableAiError(err("megahai API error 404 (model 'x'): no such model")) === false &&
    isRetryableAiError(err("megahai API error 410 (model 'x'): retired")) === false
);
check(
  "R1 AIConfigError is never retryable",
  isRetryableAiError(err("Shared AI key is OFF and no personal key is saved.", "AIConfigError")) === false
);
check(
  "R1 missing-config message is not retryable",
  isRetryableAiError(err("MEGAHAI_API_KEY is not set")) === false
);

// --- R2: fallback target selection (auto routing / shared key) ---------------
check(
  "R2 pinned MegahAI model falls back to auto routing",
  JSON.stringify(pickFallbackTarget({ provider: "megahai", model: "auto:code", sharedKeyOn: false, hasSharedKey: false })) ===
    JSON.stringify({ provider: "megahai", model: "auto" })
);
check(
  "R2 MegahAI already on auto has no second model to fall back to",
  pickFallbackTarget({ provider: "megahai", model: "auto", sharedKeyOn: true, hasSharedKey: true }) === null
);
check(
  "R2 OpenAI-compatible endpoint falls back to the shared MegahAI key when shared mode is ON",
  JSON.stringify(pickFallbackTarget({ provider: "openai", model: "gpt-4o-mini", sharedKeyOn: true, hasSharedKey: true })) ===
    JSON.stringify({ provider: "megahai", model: "auto" })
);
check(
  "R2 shared key is never used while Shared AI key is OFF",
  pickFallbackTarget({ provider: "openai", model: "gpt-4o-mini", sharedKeyOn: false, hasSharedKey: true }) === null &&
    pickFallbackTarget({ provider: "openai", model: "gpt-4o-mini", sharedKeyOn: true, hasSharedKey: false }) === null
);

// --- R3: AI layer wiring -----------------------------------------------------
const ai = read("src/lib/ai.ts");
check("R3 chatWithFallback exists and retries once with the fallback target", ai.includes("export async function chatWithFallback") && ai.includes("target: alt, model: alt.model"));
check("R3 chatDetailed honours an explicit target (skips resolveAi)", ai.includes("opts.target ?? (await resolveAi(opts.userId))"));
check("R3 AIConfigError is never retried by chatWithFallback", /if \(err instanceof AIConfigError\) throw err;/.test(ai));
check("R3 aiErrorRetryable re-exports the pure policy", ai.includes("export function aiErrorRetryable") && ai.includes("isRetryableAiError(err)"));

// --- R4: review panel falls back once on retry -------------------------------
const review = read("src/lib/scout/idea-review.ts");
check(
  "R4 specialist retry uses the fallback target",
  review.includes("const alt = await fallbackTarget(ctx.userId)") &&
    review.includes("...(i === 1 && alt ? { target: alt, model: alt.model } : {})")
);
check("R4 lead synthesis retry uses the fallback target", review.includes("raw = await askLead(2600, 48000, alt)"));
check("R4 revise retry uses the fallback target", review.includes("raw = await ask(2200, 48000, alt)"));

// --- R5 + R6: routes return a cached review + retryable flag ----------------
for (const [label, path] of [
  ["hunter", "src/app/api/hunter/opportunities/[id]/review/route.ts"],
  ["engine", "src/app/api/engine/items/[id]/review/route.ts"],
]) {
  const src = read(path);
  check(`R5 ${label} route imports aiErrorRetryable`, src.includes("aiErrorRetryable"));
  check(
    `R5 ${label} revise failure returns the cached review instead of a hard 502`,
    /review: prev,\s*cached: true,\s*revised: false,\s*error: reason,\s*retryable,/.test(src)
  );
  check(
    `R5 ${label} only one 502 path left (no cached review to return)`,
    (src.match(/status: 502/g) || []).length === 1
  );
  check(
    `R5 ${label} error payload carries the human reason + retryable flag`,
    src.includes("error: reason, retryable") && src.includes("aiErrorRetryable(err)")
  );
  check(
    `R6 ${label} SSE error event carries retryable`,
    src.includes("send({ error: msg, retryable: allMissed ? true : aiErrorRetryable(err) })")
  );
}

// --- R7: client single-flight + no auto retry loop --------------------------
const hook = read("src/components/review/useIdeaReview.ts");
check("R7 single-flight lock exists (inFlight ref)", hook.includes("const inFlight = useRef(false)"));
check(
  "R7 run, answer and retry all bail while a request is in flight",
  (hook.match(/inFlight\.current\) return;/g) || []).length >= 3
);
check(
  "R7 exactly three endpoint requests (cached GET, panel POST, answers POST) — no retry loop",
  (hook.match(/apiFetch\(endpoint/g) || []).length === 3
);
check("R7 no timers that could re-fire a request", !/setTimeout|setInterval/.test(hook));
check(
  "R7 cached review is kept on soft-fail (review set before judging error)",
  hook.includes("if (j?.review) setReview(j.review);") && hook.includes("j.revised === false || j.error")
);
check("R7 errorRetryable + retry are exposed", hook.includes("errorRetryable,") && hook.includes("retry,"));

// --- R8: inline error card with manual Retry --------------------------------
const panel = read("src/components/review/TeamReviewPanel.tsx");
check("R8 error card rendered with test id + alert role", panel.includes('data-testid="review-error-card"') && panel.includes('role="alert"'));
check("R8 manual Retry button calls onRetry and is disabled while busy", panel.includes("onClick={onRetry}") && panel.includes("disabled={busy}") && panel.includes("Retry review"));
check("R8 retryable=false explains that Settings must be fixed", panel.includes("Pressing Retry won't help until that is fixed in Settings"));
check(
  "R8 both review pages pass errorRetryable + onRetry",
  read("src/app/hunter/opportunities/[id]/page.tsx").includes("onRetry={() => retryReview()}") &&
    read("src/app/hunter/opportunities/[id]/page.tsx").includes("errorRetryable={reviewErrorRetryable}") &&
    read("src/app/engine/[id]/page.tsx").includes("onRetry={() => retry()}") &&
    read("src/app/engine/[id]/page.tsx").includes("errorRetryable={errorRetryable}")
);

// --- R9: every password input lives inside a <form> --------------------------
function passwordInputsOutsideForm(src) {
  // Literal type="password" plus dynamic type={cond ? "password" : "text"}.
  const re = /<form\b|<\/form>|type="password"|type=\{[^}]*"password"/g;
  let depth = 0;
  let outside = 0;
  let m;
  while ((m = re.exec(src))) {
    if (m[0] === "<form") depth++;
    else if (m[0] === "</form>") depth = Math.max(0, depth - 1);
    else if (depth === 0) outside++;
  }
  return outside;
}
for (const path of [
  "src/components/settings/AdminSettings.tsx",
  "src/components/settings/PersonalSettings.tsx",
  "src/components/ChangePasswordCard.tsx",
  "src/app/stitch/[projectId]/[ideaId]/page.tsx",
]) {
  const src = read(path);
  const total = (src.match(/type="password"|type=\{[^}]*"password"/g) || []).length;
  const outside = passwordInputsOutsideForm(src);
  check(`R9 ${path.split("/").pop()} password inputs all inside a form (${total} inputs, ${outside} outside)`, total > 0 && outside === 0);
}
check(
  "R9 admin reset password input carries name + new-password autocomplete",
  read("src/components/settings/AdminSettings.tsx").includes('name="new-password"') &&
    read("src/components/settings/AdminSettings.tsx").includes('autoComplete="new-password"')
);

console.log(fails === 0 ? "\nALL PASS" : `\n${fails} FAILED`);
process.exit(fails === 0 ? 0 : 1);
