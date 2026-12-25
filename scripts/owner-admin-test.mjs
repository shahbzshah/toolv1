#!/usr/bin/env node
/** Owner admin promotion + GitHub-login admin guard tests. */
import { readFileSync } from "node:fs";
import {
  DEFAULT_OWNER_EMAILS,
  DEFAULT_OWNER_GITHUB_LOGINS,
  getOwnerEmails,
  getOwnerGitHubLogins,
  isOwnerEmail,
  isOwnerGitHubLogin,
  isOwnerIdentity,
} from "../src/lib/owner-identity.ts";
import { chooseOwnerTargets } from "./ensure-owner-admin.mjs";

const root = new URL("../", import.meta.url);
const read = (p) => readFileSync(new URL(p, root), "utf8");
let fails = 0;
const check = (name, cond) => {
  console.log((cond ? "PASS" : "FAIL") + " " + name);
  if (!cond) fails++;
};

check(
  "O1 owner hints include legacy email + GitHub noreply + repo owner login",
  DEFAULT_OWNER_EMAILS.includes("megahent8@gmail.com") &&
    DEFAULT_OWNER_EMAILS.includes("shahbzshah@users.noreply.github.com") &&
    DEFAULT_OWNER_GITHUB_LOGINS.includes("shahbzshah")
);
check(
  "O2 owner hints merge env case-insensitively",
  getOwnerEmails({ OWNER_EMAILS: "Megah@Example.com, megahent8@gmail.com" }).includes(
    "megah@example.com"
  ) &&
    getOwnerGitHubLogins({ OWNER_GITHUB_LOGINS: "OtherOwner" }).includes("otherowner") &&
    isOwnerEmail("MEGAHENT8@GMAIL.COM") &&
    isOwnerGitHubLogin("ShahbzShah") &&
    isOwnerIdentity({ email: "x@y.com", githubLogin: "shahbzshah" }) &&
    isOwnerIdentity({ email: "shahbzshah@users.noreply.github.com", githubLogin: null }) &&
    !isOwnerIdentity({ email: "random@customer.com", githubLogin: "random" })
);

const uOld = {
  id: "cuid-old-owner",
  email: "megahent8@gmail.com",
  name: "Megah",
  githubLogin: null,
  isAdmin: false,
  createdAt: "2026-10-01T00:00:00Z",
  _count: { projects: 3 },
};
const uGithub = {
  id: "cuid-gh-owner",
  email: "shahbzshah@users.noreply.github.com",
  name: "shahbzshah",
  githubLogin: "shahbzshah",
  isAdmin: false,
  createdAt: "2026-12-25T12:00:00Z",
  _count: { projects: 0 },
};
const uOther = {
  id: "cuid-other-user",
  email: "random@customer.com",
  name: "Other",
  githubLogin: "othercustomer",
  isAdmin: false,
  createdAt: "2026-11-01T00:00:00Z",
  _count: { projects: 9 },
};

const sel = chooseOwnerTargets([uOld, uGithub, uOther], {});
check(
  "O3 owner email + GitHub login accounts selected; unrelated power user NOT promoted",
  sel.targets.length === 2 &&
    sel.targets.some((t) => t.user.id === uOld.id && t.matchedBy.includes("owner_email")) &&
    sel.targets.some(
      (t) => t.user.id === uGithub.id && t.matchedBy.includes("owner_github_login")
    ) &&
    !sel.targets.some((t) => t.user.id === uOther.id)
);

const noHints = chooseOwnerTargets(
  [
    { ...uOther, id: "a", _count: { projects: 9 } },
    { ...uOld, id: "b", email: "new@x.com", githubLogin: null, _count: { projects: 2 } },
  ],
  {}
);
check(
  "O4 no owner hints → picks existing data owner (most projects)",
  noHints.targets.length === 1 &&
    noHints.targets[0].user.id === "a" &&
    noHints.targets[0].matchedBy === "most_projects"
);

const noProjects = chooseOwnerTargets(
  [
    { ...uOld, id: "newer", email: "n@x.com", githubLogin: null, createdAt: "2026-12-01T00:00:00Z", _count: { projects: 0 } },
    { ...uOld, id: "older", email: "o@x.com", githubLogin: null, createdAt: "2026-01-01T00:00:00Z", _count: { projects: 0 } },
  ],
  {}
);
check(
  "O5 no hints + no projects → oldest account (existing), keeps data",
  noProjects.targets.length === 1 &&
    noProjects.targets[0].user.id === "older" &&
    noProjects.targets[0].matchedBy === "oldest_user"
);
const single = chooseOwnerTargets(
  [{ ...uOld, id: "only", email: "x@y.com", githubLogin: null, _count: { projects: 0 } }],
  { OWNER_EMAILS: "someone@else.com" }
);
check(
  "O6 single user fallback selects that account",
  single.targets.length === 1 && single.targets[0].matchedBy === "single_user"
);
check(
  "O6b prod logged-in account id prefix cmxnuqw7 selected by owner_user_id",
  chooseOwnerTargets(
    [
      {
        id: "cmxnuqw7abc",
        email: "me***@gmail.com",
        githubLogin: null,
        isAdmin: false,
        createdAt: "2026-12-14T22:36:32.531Z",
        _count: { projects: 1 },
      },
    ],
    {}
  ).targets.some((t) => t.matchedBy.includes("owner_user_id"))
);

const script = read("scripts/ensure-owner-admin.mjs");
const pkg = JSON.parse(read("package.json"));
check(
  "O7 deploy build promotes BEFORE next build, updates ONLY isAdmin:true, verifies + proofs",
  pkg.scripts.build.indexOf("scripts/ensure-owner-admin.mjs") >
    pkg.scripts.build.indexOf("scripts/deploy-migrate.mjs") &&
    pkg.scripts.build.indexOf("scripts/ensure-owner-admin.mjs") <
      pkg.scripts.build.indexOf("next build") &&
    script.includes("data: { isAdmin: true }") &&
    !script.includes("isAdmin: false") &&
    !/project\.(update|delete|updateMany|deleteMany)/.test(script) &&
    script.includes("projectsPreserved") &&
    script.includes("allTargetsAdmin") &&
    script.includes("owner-admin-proof.json")
);
check(
  "O8 existing data preserved: no destructive Prisma operations in owner script",
  !/\.(delete|deleteMany|updateMany)\s*\(/.test(script) &&
    !script.includes("DELETE FROM") &&
    !script.includes("TRUNCATE TABLE")
);

const ghLogin = read("src/lib/github-login.ts");
const callback = read("src/app/api/github/callback/route.ts");
check(
  "O9 GitHub login preserves admin and promotes owner identity (email or GitHub login)",
  ghLogin.includes("isOwnerIdentity") &&
    ghLogin.includes("byGithub.isAdmin ||") &&
    ghLogin.includes("byEmail.isAdmin ||") &&
    ghLogin.includes("user.isAdmin || isOwnerIdentity") &&
    ghLogin.includes("isAdmin: isOwnerIdentity({ email: finalEmail, githubLogin })") &&
    !ghLogin.includes("isAdmin: false") &&
    callback.includes("sessionMaxAgeSeconds(account.user.isAdmin)")
);
check(
  "O10 auth isOwnerEmail uses shared owner hints; admin check still uses DB flag",
  read("src/lib/auth.ts").includes("isOwnerEmailHint(email)") &&
    read("src/lib/auth.ts").includes("return !!admin?.isAdmin")
);
check(
  "O11 Settings: profile returns isAdmin, admin tabs/system vault hold GitHub OAuth keys",
  read("src/app/api/me/profile/route.ts").includes("isAdmin: await isAdminUser(user.id, user.email)") &&
    read("src/app/settings/page.tsx").includes("isAdmin &&") &&
    read("src/app/settings/page.tsx").includes("ADMIN_TABS.map") &&
    read("src/components/settings/AdminSettings.tsx").includes("GITHUB_OAUTH_CLIENT_ID") &&
    read("src/components/settings/AdminSettings.tsx").includes("GITHUB_OAUTH_SECRET") &&
    read("src/lib/admin-guard.ts").includes("isAdminUser(auth.user.id, auth.user.email)")
);

console.log(fails === 0 ? "\nALL PASS" : `\n${fails} FAILED`);
if (fails > 0) process.exit(1);

