#!/usr/bin/env node
/**
 * Backfill PRD.md for ideas that have no PRD document yet.
 *
 * The pipeline rule: the PRD lives ONLY as the PRD.md document inside Docs.
 * Every idea that enters the pipeline (Home composer, Ideas → Make PRD,
 * rooms, engine items, Play Store opportunities, imported packs) gets a
 * Project + approved Idea + PRD document at creation time. Ideas created
 * before that rule (old Hunter "Send to Builder" / engine "Make PRD" runs)
 * were left without the document — this script writes the deterministic
 * PRD (same writer the Scout funnel uses) for each of them.
 *
 * Idempotent: ideas that already have a PRD document are never touched.
 *
 * Usage (from The-Tool):  node scripts/backfill-prd-docs.mjs
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP_ROOT = path.resolve(HERE, "..");

function loadEnv(file) {
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t.startsWith("#")) continue;
    const eq = t.indexOf("=");
    if (eq < 1) continue;
    const key = t.slice(0, eq).trim();
    let val = t.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (process.env[key] === undefined) process.env[key] = val;
  }
}
loadEnv(path.join(APP_ROOT, ".env"));

const require = createRequire(import.meta.url);
const ts = require("typescript");
const { PrismaClient } = require("@prisma/client");

// prd.ts is standalone (no imports) — transpile it in memory and import it.
const prdSrc = fs.readFileSync(path.join(APP_ROOT, "src", "lib", "scout", "prd.ts"), "utf8");
const prdJs = ts.transpileModule(prdSrc, {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
}).outputText;
const { writePrd } = await import(`data:text/javascript;base64,${Buffer.from(prdJs).toString("base64")}`);

const prisma = new PrismaClient();

const ideas = await prisma.idea.findMany({
  select: {
    id: true,
    title: true,
    pitch: true,
    project: {
      select: {
        id: true,
        name: true,
        preferences: true,
        user: { select: { name: true } },
      },
    },
    documents: { select: { kind: true } },
  },
});

let created = 0;
let skipped = 0;
for (const idea of ideas) {
  if (idea.documents.some((d) => d.kind === "PRD")) {
    skipped += 1;
    continue;
  }
  const content = writePrd({
    idea: `${idea.title}\n\n${idea.pitch || ""}`.trim(),
    name: idea.project.name || idea.title,
    context: idea.project.preferences || undefined,
    owner: idea.project.user?.name?.trim() || "Megah",
  });
  await prisma.document.create({ data: { ideaId: idea.id, kind: "PRD", content } });
  created += 1;
  console.log(`+ PRD.md → ${idea.project.name} (idea ${idea.id})`);
}

console.log(`Done. ${created} PRD document(s) written, ${skipped} idea(s) already had one (${ideas.length} total).`);
await prisma.$disconnect();
