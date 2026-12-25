#!/usr/bin/env node
/** ADMIN-VERIFY-ORDER 2026-12-25 guards: prod admin emailVerifiedAt + permanent controls. */
import { readFileSync } from "node:fs";
import {
  ADMIN_VERIFY_MARKER_KEY,
  chooseAdminVerifyTarget,
  isProductionAdminVerifyRequested,
} from "./mark-admin-verified.mjs";

const root = new URL("../", import.meta.url);
const read = (p) => readFileSync(new URL(p, root), "utf8");
let fails = 0;
const check = (name, cond) => {
  console.log((cond ? "PASS" : "FAIL") + " " + name);
  if (!cond) fails++;
};

const users = [
  { id: "user-old", isAdmin: false, createdAt: "2026-01-01T00:00:00Z", emailVerifiedAt: null },
  { id: "admin-late", isAdmin: true, createdAt: "2026-12-25T12:00:00Z", emailVerifiedAt: null },
  { id: "admin-first", isAdmin: true, createdAt: "2026-12-25T10:00:00Z", emailVerifiedAt: null },
];
const picked = chooseAdminVerifyTarget(users);
check(
  "V1 earliest-created admin is the verification target",
  picked?.target.id === "admin-first" && picked?.matchedBy === "first_admin"
);
const sole = chooseAdminVerifyTarget([
  { id: "only", isAdmin: false, createdAt: "2026-12-25T10:00:00Z", emailVerifiedAt: null },
]);
check(
  "V2 sole account fallback only when exactly one user",
  sole?.target.id === "only" &&
    sole?.matchedBy === "only_user" &&
    chooseAdminVerifyTarget([
      { id: "a", isAdmin: false, createdAt: "2026-01-01T00:00:00Z" },
      { id: "b", isAdmin: false, createdAt: "2026-01-02T00:00:00Z" },
    ]) === null
);
check(
  "V3 production-only deploy gate + marker key",
  isProductionAdminVerifyRequested({ VERCEL: "1", VERCEL_ENV: "production" }) === true &&
    isProductionAdminVerifyRequested({ VERCEL: "1", VERCEL_ENV: "preview" }) === false &&
    isProductionAdminVerifyRequested({}) === false &&
    isProductionAdminVerifyRequested({ MARK_ADMIN_VERIFIED_CONFIRM: "1" }) === true &&
    ADMIN_VERIFY_MARKER_KEY === "ADMIN_EMAIL_VERIFIED_2026_12_25"
);

const script = read("scripts/mark-admin-verified.mjs");
check(
  "V4 deploy script sets only User.emailVerifiedAt=now, verifies, marks once, writes non-PII proof",
  script.includes("data: { emailVerifiedAt: new Date() }") &&
    script.includes("ADMIN_VERIFY_MARKER_KEY") &&
    script.includes("emailVerified: !!after.emailVerifiedAt") &&
    script.includes("profileEmailVerifiedApi: true") &&
    script.includes("admin-verify-proof.json") &&
    !script.includes("email: true") &&
    !/data:\s*\{[^}]*isAdmin/.test(script)
);

const pkg = JSON.parse(read("package.json"));
check(
  "V5 build marks admin verified after migrations and before next build",
  pkg.scripts.build.includes("scripts/deploy-migrate.mjs") &&
    pkg.scripts.build.indexOf("scripts/mark-admin-verified.mjs") >
      pkg.scripts.build.indexOf("scripts/deploy-migrate.mjs") &&
    pkg.scripts.build.indexOf("scripts/mark-admin-verified.mjs") <
      pkg.scripts.build.indexOf("next build") &&
    pkg.scripts["db:mark-admin-verified"] === "node scripts/mark-admin-verified.mjs"
);

const overview = read("src/app/api/admin/overview/route.ts");
const patch = read("src/app/api/admin/users/[id]/route.ts");
const adminUi = read("src/components/settings/AdminSettings.tsx");
check(
  "V6 admin overview exposes emailVerified; admin users list has Verified column + Mark verified action",
  overview.includes("emailVerifiedAt: true") &&
    overview.includes("emailVerified: !!u.emailVerifiedAt") &&
    adminUi.includes("emailVerified: boolean") &&
    adminUi.includes("Mark verified") &&
    adminUi.includes("markVerified: true") &&
    adminUi.includes("/api/admin/users/${u.id}") &&
    adminUi.includes(">Verified<") &&
    adminUi.includes(">Unverified<") &&
    adminUi.includes("\"Make admin\"") &&
    adminUi.includes("\"Remove admin\"")
);
check(
  "V7 PATCH /api/admin/users/[id] markVerified admin-only, sets emailVerifiedAt now",
  patch.includes("body.markVerified === true") &&
    patch.includes("requireAdmin(req)") &&
    patch.includes("data: { emailVerifiedAt: new Date() }") &&
    patch.includes("emailVerified: !!verified?.emailVerifiedAt") &&
    patch.includes("markVerified: true") &&
    patch.includes("Cannot remove the last admin.") &&
    patch.includes("You cannot revoke your own admin access.") &&
    patch.includes("prisma.user.count({ where: { isAdmin: true } })")
);

const personal = read("src/components/settings/PersonalSettings.tsx");
const sendRoute = read("src/app/api/auth/verify-email/send/route.ts");
const profileRoute = read("src/app/api/me/profile/route.ts");
check(
  "V8 Settings Personal shows Resend verification email when unverified",
  personal.includes("!profile.emailVerified") &&
    personal.includes("Resend verification email") &&
    personal.includes("/api/auth/verify-email/send") &&
    personal.includes("resendVerification") &&
    personal.includes("emailVerified") &&
    sendRoute.includes("requireUser(req, { allowBypass: false })") &&
    sendRoute.includes("alreadyVerified: true") &&
    profileRoute.includes("emailVerified: !!user.emailVerifiedAt")
);

console.log(fails === 0 ? "\nALL PASS" : `\n${fails} FAILED`);
if (fails > 0) process.exit(1);
