import {
  buildStitchProgress,
  deadGenerationMissing,
  isGenerationFresh,
  parseExpectedScreens,
} from "../src/lib/stitch-progress.ts";

let fails = 0;
const check = (name, cond) => {
  console.log((cond ? "PASS" : "FAIL") + " " + name);
  if (cond) return;
  fails++;
};

// 1. Prompted screens come from the StitchPrompt.screens JSON array.
check("1a parses a screens array", parseExpectedScreens('["Home","Reports","Settings"]') === 3);
check("1b missing/invalid → 0", parseExpectedScreens(null) === 0 && parseExpectedScreens("oops") === 0);

// 2. Freshness window.
const now = Date.now();
check("2a recent claim is fresh", isGenerationFresh(new Date(now - 60_000), now));
check("2b old claim is stale", !isGenerationFresh(new Date(now - 30 * 60_000), now));
check("2c null claim is not fresh", !isGenerationFresh(null, now));

// 3. Developing state: partial import while Stitch is still generating.
const partial = buildStitchProgress({ linked: true, expected: 8, imported: 1, generating: true });
check("3a 1 of 8 while generating → developing", partial.developing);
check("3b message says developing with X of Y", partial.message === "Stitch is developing screens… 1 of 8 imported");
check("3c remaining count", partial.remaining === 7);

// 4. Complete import.
const complete = buildStitchProgress({ linked: true, expected: 8, imported: 8, generating: true });
check("4a complete → not developing", !complete.developing);
check("4b complete message", complete.message === "All 8 screens imported.");

// 5. "has no screens yet" while generating → still developing, never "no screens listed".
const zero = buildStitchProgress({ linked: true, expected: 7, imported: 0, generating: true });
check("5a 0 of 7 while generating → developing", zero.developing);
check("5b message never says 'No screens listed'", !/no screens listed/i.test(zero.message));
check("5c message is the developing wording", zero.message === "Stitch is developing screens… 0 of 7 imported");

// 6. Linked project, no generation running, partial screens arrived long ago:
//    the message must be an honest missing-count error with the reason.
const stuck = buildStitchProgress({ linked: true, expected: 7, imported: 3, generating: false });
check("6a not developing when no claim is in flight", !stuck.developing);
check("6b message states how many arrived", /3 of 7 screens/.test(stuck.message));
check("6c message names the missing count + no generation running", /4 missing and no generation is running/.test(stuck.message));
check("6d dead generation detector reports 4 missing", deadGenerationMissing({ linked: true, expected: 7, imported: 3, generating: false }) === 4);
check("6e live generation is not dead", deadGenerationMissing({ linked: true, expected: 7, imported: 3, generating: true }) === 0);
const zeroStuck = buildStitchProgress({ linked: true, expected: 7, imported: 0, generating: false });
check("6f 0 of 7 with no generation says 0 of 7 + no generation (never 'No screens listed')", /0 of 7 screens/.test(zeroStuck.message) && /no generation is running/.test(zeroStuck.message) && !/no screens listed/i.test(zeroStuck.message));

// 7. No linked project.
const unlinked = buildStitchProgress({ linked: false, expected: 0, imported: 0, generating: false });
check("7a unlinked → not developing", !unlinked.developing);
check("7b unlinked message", /No Stitch project is linked/i.test(unlinked.message));

// 8. Unknown expected count while generating.
const unknown = buildStitchProgress({ linked: true, expected: 0, imported: 0, generating: true });
check("8a generating with unknown expected → developing", unknown.developing);

console.log(fails === 0 ? "\nALL PASS" : `\n${fails} FAILED`);
if (fails > 0) process.exit(1);
