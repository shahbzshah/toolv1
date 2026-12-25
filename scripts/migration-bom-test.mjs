#!/usr/bin/env node
/** Regression test for the BOM migration / Prisma P3009 deploy fix. */
import { readFileSync, readdirSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  SAFE_RECOVERABLE_MIGRATIONS,
  assertNoBomMigrations,
  hasUtf8Bom,
  isSafeAdditiveMigration,
} from "./deploy-migrate.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
let fails = 0;
const check = (name, cond) => {
  console.log((cond ? "PASS" : "FAIL") + " " + name);
  if (!cond) fails++;
};

const migDir = path.join(root, "prisma", "migrations");
const migrations = readdirSync(migDir, { withFileTypes: true })
  .filter((d) => d.isDirectory())
  .map((d) => d.name)
  .filter((name) => existsSync(path.join(migDir, name, "migration.sql")));

const withBom = migrations.filter((name) =>
  hasUtf8Bom(readFileSync(path.join(migDir, name, "migration.sql")))
);
check("M1 no migration.sql starts with UTF-8 BOM", withBom.length === 0);
check("M2 assertNoBomMigrations passes on repo", (() => {
  try {
    assertNoBomMigrations();
    return true;
  } catch {
    return false;
  }
})());
check(
  "M3 BOM detector detects EF BB BF and not plain SQL",
  hasUtf8Bom(Buffer.from([0xef, 0xbb, 0xbf, 0x2d, 0x2d])) &&
    !hasUtf8Bom(Buffer.from("-- plain")) &&
    !hasUtf8Bom(Buffer.from([0xef, 0xbb]))
);

const loginSql = readFileSync(
  path.join(migDir, "20261225160000_github_login", "migration.sql"),
  "utf8"
);
const repoSql = readFileSync(
  path.join(migDir, "20261225170000_project_repo", "migration.sql"),
  "utf8"
);
check(
  "M4 fixed login migration starts with comment and keeps additive idempotent SQL",
  loginSql.startsWith("-- GitHub-only login") &&
    loginSql.includes("ADD COLUMN IF NOT EXISTS \"githubId\" TEXT") &&
    loginSql.includes("CREATE UNIQUE INDEX IF NOT EXISTS \"User_githubId_key\"")
);
check(
  "M5 fixed repo migration is additive and BOM-free",
  repoSql.startsWith("-- Remember the GitHub repo") &&
    repoSql.includes("ADD COLUMN IF NOT EXISTS \"repoFullName\" TEXT")
);
check(
  "M6 additive validator accepts both fixed migrations",
  isSafeAdditiveMigration(loginSql) && isSafeAdditiveMigration(repoSql)
);
check(
  "M7 additive validator rejects destructive/non-idempotent SQL",
  !isSafeAdditiveMigration("DROP TABLE \"User\";") &&
    !isSafeAdditiveMigration("DELETE FROM \"User\";") &&
    !isSafeAdditiveMigration("ALTER TABLE \"User\" DROP COLUMN \"email\";") &&
    !isSafeAdditiveMigration("UPDATE \"User\" SET name = 'x';") &&
    !isSafeAdditiveMigration("ALTER TABLE \"User\" ADD COLUMN githubId TEXT;") &&
    !isSafeAdditiveMigration("")
);

const script = readFileSync(path.join(root, "scripts", "deploy-migrate.mjs"), "utf8");
const pkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
check(
  "M8 deploy script resolves only known safe failed migration, then deploys; no data deletion",
  SAFE_RECOVERABLE_MIGRATIONS.includes("20261225160000_github_login") &&
    SAFE_RECOVERABLE_MIGRATIONS.includes("20261225170000_project_repo") &&
    script.includes("_prisma_migrations") &&
    script.includes("migrate\", \"resolve\", \"--rolled-back\"") &&
    script.includes("migrate\", \"deploy\"") &&
    script.includes("isSafeAdditiveMigration") &&
    !/deleteMany|DROP TABLE/i.test(script)
);
check(
  "M9 build + db:migrate run the safe deploy migrator",
  pkg.scripts.build.includes("node scripts/deploy-migrate.mjs") &&
    pkg.scripts["db:migrate"].includes("node scripts/deploy-migrate.mjs") &&
    !pkg.scripts.build.includes("prisma migrate deploy")
);

console.log(fails === 0 ? "\nALL PASS" : `\n${fails} FAILED`);
if (fails > 0) process.exit(1);
