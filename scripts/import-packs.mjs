#!/usr/bin/env node
/**
 * Import the four idea packs (Pesa Ledger, MOQ Pack, WhatsApp Desk, CargoQuote KE)
 * as Projects in The-Tool: one approved Idea each, with the pack's own
 * PRODUCT-PLAN.md saved as its PRD document (not a machine-written PRD), so
 * Refine → Design → Docs → Export all work on it and it shows on Dashboard/History.
 *
 * Idempotent: a pack whose folder is already imported is skipped, so running
 * again never duplicates. The pack folders on disk are left untouched.
 *
 * Usage (from The-Tool):  node scripts/import-packs.mjs [--email you@example.com]
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP_ROOT = path.resolve(HERE, "..");
const CRAWLER_ROOT = process.env.CRAWLER_DIR || path.resolve(APP_ROOT, "..");
const PACKS_ROOT = path.dirname(CRAWLER_ROOT);

const PACK_FOLDERS = ["mpesa-ledger", "moq-pack", "whatsapp-desk", "cargo-quote-ke"];
const CATEGORY = "from-idea-pack";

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

function argValue(flag) {
  const i = process.argv.indexOf(flag);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : "";
}

const clean = (s) => String(s || "").replace(/\*\*|`/g, "").replace(/\s+/g, " ").trim();

/** Rows of the IDEAS.md ideas library table, keyed by pack folder name. */
function parseIdeasRows() {
  const file = path.join(CRAWLER_ROOT, "IDEAS.md");
  const map = new Map();
  if (!fs.existsSync(file)) return map;
  for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    if (!line.trim().startsWith("|")) continue;
    const cells = line.split("|").slice(1, -1).map((c) => c.trim());
    if (cells.length < 5) continue;
    if (/^-+$/.test(cells[0].replace(/[:\s]/g, "-"))) continue;
    if (cells[0].toLowerCase() === "idea") continue;
    const folderMatch = cells[1].match(/`([^`]+)`/);
    if (!folderMatch) continue;
    const sourceMatch = cells[2].match(/\[([^\]]+)\]\((https?:[^)]+)\)/);
    map.set(path.basename(folderMatch[1]), {
      ideaCell: cells[0],
      folder: folderMatch[1],
      sourceLabel: sourceMatch ? sourceMatch[1] : "",
      sourceUrl: sourceMatch ? sourceMatch[2] : "",
      score: cells[3],
      status: cells[4],
    });
  }
  return map;
}

/** Body of a "## Heading" section, until the next "## " heading. */
function section(md, headingRe) {
  const lines = md.split(/\r?\n/);
  let start = -1;
  for (let i = 0; i < lines.length; i += 1) {
    if (/^##\s+/.test(lines[i]) && headingRe.test(lines[i])) {
      start = i + 1;
      break;
    }
  }
  if (start < 0) return "";
  const out = [];
  for (let i = start; i < lines.length && !/^##\s+/.test(lines[i]); i += 1) out.push(lines[i]);
  return out.join("\n").trim();
}

function parsePack(dir, row) {
  const planPath = path.join(dir, "PRODUCT-PLAN.md");
  if (!fs.existsSync(planPath)) return null;
  const plan = fs.readFileSync(planPath, "utf8");
  let readme = "";
  try {
    readme = fs.readFileSync(path.join(dir, "README.md"), "utf8");
  } catch {
    /* README optional */
  }

  // Working name: "Working name: **Pesa Ledger**." — falls back to the IDEAS idea cell.
  const name = clean(plan.match(/Working name:\s*\*\*(.+?)\*\*/)?.[1] || row.ideaCell.split("(")[0]);

  // Pitch: the README's opening paragraph (first non-heading, non-bullet line).
  const readmePara = readme
    .split(/\r?\n/)
    .find((l) => l.trim() && !l.trim().startsWith("#") && !l.trim().startsWith("-"));
  const problem = section(plan, /^##\s+Problem/i);
  const pitch = clean(readmePara || problem).slice(0, 400) || name;

  // Audience: the first sentence of the Problem section (best honest clue in the pack).
  const problemText = clean(problem);
  const dot = problemText.indexOf(". ");
  const targetAudience =
    (dot > 40 ? problemText.slice(0, dot + 1) : problemText).slice(0, 300) || "To be sharpened in Refine";

  // Features: the numbered MVP scope list.
  const mvp = section(plan, /^##\s+MVP scope/i);
  const features = mvp
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => /^\d+\.\s+/.test(l))
    .map((l) => clean(l.replace(/^\d+\.\s+/, "")))
    .filter(Boolean);

  // Monetization: first bullet under "Why it can sell".
  const sell = section(plan, /^##\s+Why it can sell/i);
  const sellLines = sell.split(/\r?\n/);
  const sellLine = clean(sellLines.find((l) => l.trim().startsWith("-")) || sellLines[0] || "");
  const monetization = sellLine ? sellLine.slice(0, 400) : null;

  const sourceUrl = row.sourceUrl || (plan.match(/Source thread:\s*(https?:\/\/\S+)/)?.[1] ?? "");

  return { name, pitch, targetAudience, features, monetization, sourceUrl, plan };
}

async function main() {
  const { PrismaClient } = await import("@prisma/client");
  const prisma = new PrismaClient();
  try {
    const email = (argValue("--email") || process.env.PACK_OWNER_EMAIL || "").trim().toLowerCase();
    if (!email) {
      console.error("Pass --email <the login email to own the imported projects> or set PACK_OWNER_EMAIL.");
      process.exitCode = 1;
      return;
    }
    const user = await prisma.user.findUnique({
      where: { email },
      select: { id: true, email: true, name: true },
    });
    if (!user) {
      console.error(`No user with email ${email}. Pass --email <the login email to own the imported projects>.`);
      process.exitCode = 1;
      return;
    }
    console.log(`Owner: ${user.email}\nPacks root: ${PACKS_ROOT}\n`);

    const rows = parseIdeasRows();
    let created = 0;
    let skipped = 0;

    // Load the user's existing pack imports once. (Matching is done in JS, not
    // with a SQL "contains": the marker holds Windows backslashes, which a SQL
    // LIKE pattern would treat as escapes.)
    const MINED = await prisma.project.findMany({
      where: { userId: user.id, category: CATEGORY },
      orderBy: { createdAt: "asc" },
      select: { id: true, name: true, preferences: true },
    });
    const markerOf = (p) => ((p.preferences || "").match(/Pack folder: [^\r\n]+/) || [""])[0];
    const existingByMarker = new Map();
    for (const p of MINED) {
      const m = markerOf(p);
      if (!m) continue;
      if (!existingByMarker.has(m)) {
        existingByMarker.set(m, p);
      } else {
        // Self-heal: an earlier run duplicated a pack — keep the oldest, drop the copy.
        await prisma.project.delete({ where: { id: p.id } });
        console.log(`removed duplicate ${p.name} (${p.id}) — kept ${existingByMarker.get(m).id}`);
      }
    }

    for (const folder of PACK_FOLDERS) {
      const dir = path.join(PACKS_ROOT, folder);
      const row = rows.get(folder) || { ideaCell: folder, folder: dir, sourceUrl: "", score: "", status: "" };
      const pack = parsePack(dir, row);
      if (!pack) {
        console.log(`skip  ${folder} — no PRODUCT-PLAN.md at ${dir}`);
        skipped += 1;
        continue;
      }

      // Idempotent: the pack folder marker lives in preferences; if it is
      // already on one of this user's projects, leave it alone.
      const marker = `Pack folder: ${dir}`;
      const existing = existingByMarker.get(marker);
      if (existing) {
        console.log(`skip  ${pack.name} — already imported (${existing.id})`);
        skipped += 1;
        continue;
      }

      const preferences = [
        marker,
        pack.sourceUrl ? `Source: ${pack.sourceUrl}` : "",
        row.score ? `Digest score: ${row.score}` : "",
        row.status ? `Pack status: ${row.status}` : "",
        "Pack files: PRODUCT-PLAN.md (saved as this project's PRD), AGENT-INSTRUCTIONS.md, README.md, REPORTS.md",
      ]
        .filter(Boolean)
        .join("\n");

      const project = await prisma.project.create({
        data: {
          userId: user.id,
          name: pack.name,
          category: CATEGORY,
          status: "refine",
          preferences,
          ideas: {
            create: {
              title: pack.name,
              pitch: pack.pitch,
              features: JSON.stringify(pack.features),
              targetAudience: pack.targetAudience,
              monetization: pack.monetization,
              status: "approved",
              documents: { create: { kind: "PRD", content: pack.plan } },
            },
          },
        },
        include: { ideas: true },
      });
      const idea = project.ideas[0];
      created += 1;
      console.log(
        `added ${pack.name} · project ${project.id} · idea ${idea.id} · PRD ${pack.plan.length} chars · ${pack.features.length} features`
      );
    }

    console.log(`\nDone — ${created} created, ${skipped} skipped (owner ${user.email}).`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
