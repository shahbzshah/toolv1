import { NextResponse } from "next/server";
import { checkAiAccess } from "@/lib/ai-quota";
import { completeAiUsage, estimateTokens, logAiUsage } from "@/lib/usage";
import { prisma } from "@/lib/db";
import { requireUser } from "@/lib/auth";
import { chatJson, AIConfigError } from "@/lib/ai";
import {
  parseStoryTitles,
  requiredScreensFromStories,
} from "@/lib/story-screens";
import { pickPalette } from "@/lib/palettes";
import { pickPaletteEngine, describePaletteEngine } from "@/lib/palette-engine";
import { designMemoryBlock, rememberDesignOnRegenerate } from "@/lib/design-memory";
import { parseTechDecisions, techDecisionsBlock } from "@/lib/decisions";
import {
  describeDesignTheme,
  getDesignTheme,
  parseDesignThemeSnapshot,
  themeCandidatesList,
  themePromptBlock,
} from "@/lib/design-themes";
import {
  chooseDesignTheme,
  isDesignPilotEnabled,
  recordThemeEvent,
} from "@/lib/design-selection";
import { STITCH_LINK_RESET } from "@/lib/stitch-link";
import { platformFromPrompt } from "@/lib/platforms";

export const runtime = "nodejs";
export const maxDuration = 120;
export const dynamic = "force-dynamic";

const IS_BUILD = process.env.NEXT_PHASE === "phase-production-build";

function parseFeatures(json: string): string[] {
  try {
    const arr = JSON.parse(json);
    return Array.isArray(arr) ? arr.map(String) : [];
  } catch {
    return [];
  }
}

// The opportunity score is not a stored Idea field — it lives inside the
// pitch text ("Opportunity score 51.7/100 from your own idea research.").
// Extract it so it can be carried to Design instead of paraphrased away.
function extractOpportunityScore(pitch: string): string | null {
  const m = pitch.match(/Opportunity score\s*([\d.]+)\/100/i);
  return m ? m[1] : null;
}

// Significant words (4+ chars) of a value — used to check whether the AI
// prompt actually names that value, case-insensitively.
function significantWords(s: string): string[] {
  return s
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 4);
}

export async function GET(req: Request) {
  if (IS_BUILD) {
    return NextResponse.json({ prompt: null, building: true });
  }
  const auth = await requireUser(req);
  if ("response" in auth) return auth.response;

  const projectId = new URL(req.url).searchParams.get("projectId");
  if (!projectId) {
    return NextResponse.json(
      { error: "projectId query param is required." },
      { status: 400 }
    );
  }
  // C5: can't findUnique with a relation filter — findFirst on
  // { projectId, project: { userId } } instead.
  const prompt = await prisma.stitchPrompt.findFirst({
    where: { projectId, project: { userId: auth.user.id } },
  });
  // Feature list from the approved idea — the Design page uses it for the
  // feature-coverage checklist (all derived from real project data).
  // The Design page also shows the Refine fields themselves ("From Refine"),
  // so return the approved idea's identity fields too — never invented,
  // only what Refine stored. The opportunity score lives inside the pitch.
  const project = await prisma.project.findFirst({
    where: { id: projectId, userId: auth.user.id },
    include: {
      ideas: {
        where: { status: "approved" },
        take: 1,
        select: {
          id: true,
          features: true,
          title: true,
          pitch: true,
          targetAudience: true,
          monetization: true,
          updatedAt: true,
        },
      },
    },
  });
  if (!project && !prompt) {
    return NextResponse.json({ error: "Project not found." }, { status: 404 });
  }
  const approved = project?.ideas[0];
  const features = approved ? parseFeatures(approved.features) : [];
  const idea = approved
    ? {
        id: approved.id,
        title: approved.title,
        pitch: approved.pitch,
        targetAudience: approved.targetAudience,
        monetization: approved.monetization ?? null,
        opportunityScore: extractOpportunityScore(approved.pitch),
        updatedAt: approved.updatedAt.toISOString(),
      }
    : null;
  // The palette is picked deterministically from the idea (see
  // src/lib/palette-engine.ts) — the Design page shows it without
  // regenerating, and the same project always gets the same colours.
  const paletteSeed = new URL(req.url).searchParams.get("paletteSeed") ?? "";
  const paletteModeRaw = new URL(req.url).searchParams.get("paletteMode");
  const paletteMode = paletteModeRaw === "dark" || paletteModeRaw === "light" ? paletteModeRaw : undefined;
  const picked = approved
    ? pickPaletteEngine({
        projectId,
        title: approved.title,
        pitch: approved.pitch,
        features,
        seedSuffix: paletteSeed ? `:${paletteSeed}` : undefined,
        mode: paletteMode,
      })
    : null;
  const manualFromPrompt = picked?.candidates.find((c) =>
    String(prompt?.colorScheme ?? "").toLowerCase().includes(c.palette.primary.toLowerCase())
  );
  const hexes = String(prompt?.colorScheme ?? "").match(/#[0-9a-fA-F]{6}/g) ?? [];
  const rememberedPalette = hexes.length >= 3 ? { id:"remembered", name:"Remembered design", mode:"dark" as const, background:hexes[0], surface:hexes[1] ?? hexes[0], primary:hexes[2] ?? hexes[0], secondary:hexes[3] ?? hexes[2] ?? hexes[0], accent:hexes[4] ?? hexes[2] ?? hexes[0], ink:hexes[5] ?? "#f9fbfd", fits:[] } : null;
  const palette = rememberedPalette ?? manualFromPrompt?.palette ?? picked?.palette ?? null;
  const themeSnapshot = parseDesignThemeSnapshot(prompt?.designThemeSnapshot);
  // The Design page's platform switch needs the project's current
  // platform, stack lock and locked decisions to flip them together.
  return NextResponse.json({
    prompt,
    features,
    idea,
    palette,
    designTheme: themeSnapshot?.theme ?? null,
    designCandidates: (themeSnapshot?.candidates ?? []).map((c) => {
      const full = getDesignTheme(c.id);
      return full ? themeCandidatesList([full])[0] : c;
    }),
    designDirectionReason: prompt?.designDirectionReason ?? null,
    designDirectionSource: prompt?.designDirectionSource ?? null,
    // Provenance for the Design page: which catalogue anchor the palette was
    // derived from, its score, and the full token set.
    paletteAnchor: picked?.anchor ?? null,
    paletteScore: picked?.score ?? null,
    paletteTokens: picked?.tokens ?? null,
    paletteCandidates: picked?.candidates ?? [],
    platform: project?.platform ?? null,
    // The prompt's own platform is the display fallback for the selector when
    // the project has none yet (write-time persistence happens on save).
    promptPlatform: prompt?.platform ?? null,
    stackLock: project?.stackLock ?? null,
    techDecisions: project?.techDecisions ?? null,
    designReviewAi: project?.designReviewAi ?? null,
  });
}

export async function POST(req: Request) {
  const auth = await requireUser(req);
  if ("response" in auth) return auth.response;

  // Cost cap + email verification: gate BEFORE the AI call (fixplan finding 5).
  const aiGate = await checkAiAccess(auth.user.id);
  if (!aiGate.ok) {
    return NextResponse.json({ error: aiGate.error }, { status: aiGate.status });
  }

  try {
    const body = await req.json();
    const projectId = String(body?.projectId ?? "").trim();
    const shuffleTheme = body?.shuffleTheme === true;
    const manualThemeId = typeof body?.themeId === "string" ? body.themeId.trim() : null;
    const manualPrimary = typeof body?.palettePrimary === "string" ? body.palettePrimary.trim() : null;
    const hexOk = (v: unknown): v is string => typeof v === "string" && /^#[0-9a-fA-F]{6}$/.test(v.trim());
    const cp = body?.customPalette;
    const customPalette = cp && hexOk(cp.background) && hexOk(cp.surface) && hexOk(cp.ink) && hexOk(cp.primary) && hexOk(cp.accent)
      ? {
          id: "custom",
          name: typeof cp.name === "string" && cp.name.trim() ? cp.name.trim().slice(0, 60) : "Custom colors",
          mode: cp.mode === "dark" ? "dark" as const : "light" as const,
          background: cp.background, surface: cp.surface, ink: cp.ink,
          primary: cp.primary, secondary: hexOk(cp.secondary) ? cp.secondary : cp.accent,
          accent: cp.accent, fits: [] as string[],
        }
      : null;
    if (!projectId) {
      return NextResponse.json(
        { error: "projectId is required." },
        { status: 400 }
      );
    }

    const project = await prisma.project.findFirst({
      where: { id: projectId, userId: auth.user.id },
      include: { ideas: true },
    });
    if (!project) {
      return NextResponse.json({ error: "Project not found." }, { status: 404 });
    }

    const approvedIdea = project.ideas.find((i) => i.status === "approved");
    if (!approvedIdea) {
      return NextResponse.json(
        { error: "Approve an idea first (click 'I Like This!')." },
        { status: 400 }
      );
    }

    const features = parseFeatures(approvedIdea.features);
    // Monetisation and the opportunity score were never passed to the
    // prompt before, so the AI could not carry them to Design.
    const monetization = (approvedIdea.monetization ?? "").trim();
    const opportunityScore = extractOpportunityScore(approvedIdea.pitch);

    // Colour: the Hallmark pilot uses sample-derived material themes chosen by
    // a random deal + AI + per-user memory (stable per project). Legacy mode
    // keeps the deterministic catalogue palette engine unchanged.
    const designPilot = await isDesignPilotEnabled();
    const existingPrompt = await prisma.stitchPrompt.findUnique({
          where: { projectId },
          select: {
            designThemeId: true,
            designThemeSnapshot: true,
            designDirectionReason: true,
            designDirectionSource: true,
            colorScheme: true,
            style: true,
            components: true,
          },
        });
    const designSelection = designPilot
      ? await chooseDesignTheme({
          userId: auth.user.id,
          projectId,
          idea: {
            title: approvedIdea.title,
            pitch: approvedIdea.pitch,
            targetAudience: approvedIdea.targetAudience,
            features,
            platform: project.platform,
          },
          shuffle: shuffleTheme,
          manualThemeId,
          existingPrompt,
        })
      : null;

    const picked = pickPaletteEngine({
      projectId,
      title: approvedIdea.title,
      pitch: approvedIdea.pitch,
      features,
      manualPrimary,
    });
    const palette = customPalette ?? picked.palette;
    // Remembered design (colors / style / components) survives an ordinary
    // regeneration; it resets only when the user picks new colors, a theme id
    // or shuffles. See src/lib/design-memory.ts.
    const remembered = rememberDesignOnRegenerate(existingPrompt, {
      customPalette,
      manualPrimary,
      shuffleTheme,
      manualThemeId,
    });
    const paletteText = remembered ? remembered.colorScheme : customPalette
      ? `${customPalette.name} (${customPalette.mode}) — background ${customPalette.background}, surface ${customPalette.surface}, primary ${customPalette.primary}, secondary ${customPalette.secondary}, accent ${customPalette.accent}, text ${customPalette.ink}`
      : designSelection
        ? describeDesignTheme(designSelection.theme)
        : describePaletteEngine(picked);
    const designThemeBlock = remembered ? designMemoryBlock(remembered) : designSelection
      ? `\n\n${themePromptBlock(designSelection.theme)}\n`
      : "";

    // User stories define the flows — and flows are what need screens.
    // Without them, designs ship without sign-up, login, or edit screens.
    const storiesDoc = await prisma.document.findUnique({
      where: { ideaId_kind: { ideaId: approvedIdea.id, kind: "USER_STORIES" } },
      select: { content: true },
    });
    const storyTitles = storiesDoc
      ? parseStoryTitles(storiesDoc.content)
      : [];
    const requiredScreens = requiredScreensFromStories(storyTitles);
    const storyList =
      storyTitles.length > 0
        ? storyTitles.map((t, i) => `${i + 1}. ${t}`).join("\n")
        : "n/a — no USER_STORIES document yet; generate it from the Docs page for a complete screen list.";

    // Everything agreed upstream must reach Design: the refined brief
    // from Refine chat, plus the locked stack/decisions from Docs.
    const briefDoc = await prisma.document
      .findUnique({
        where: { ideaId_kind: { ideaId: approvedIdea.id, kind: "REFINED_BRIEF" } },
        select: { content: true },
      })
      .catch(() => null);
    const briefContext = briefDoc?.content?.trim()
      ? `\nREFINED BRIEF (agreed in Refine chat — canonical, wins on conflict):\n${briefDoc.content.slice(0, 8000)}\n`
      : "REFINED BRIEF: none saved yet.\n";
    const stackContext = `LOCKED TECH STACK: ${project.stackLock || "none specified"}\n${techDecisionsBlock(parseTechDecisions(project.techDecisions))}\n`;

    const system =
      "You are a UI/UX designer who writes expert prompts for Google Stitch (Google's AI UI design tool). You respond ONLY with valid JSON — no markdown fences, no commentary.";

    const featureList =
      features.length > 0
        ? features.map((f, i) => `${i + 1}. ${f}`).join("\n")
        : "n/a";

    // Play Store opportunities are mobile apps — don't let the AI guess web.
    // A project explicitly switched to web gets a web prompt instead.
    const platformRequirement =
      project.platform === "mobile"
        ? '- "platform": MUST be "mobile (Android + iOS native app)". This is a Play Store opportunity — a mobile app, not a website.\n'
        : project.platform === "web"
          ? '- "platform": MUST be "web application (responsive website for desktop and mobile browsers — NOT a native app)". Design web screens with a responsive desktop-first layout (sidebar/top-nav navigation, data tables, wide content areas), not phone screens.\n'
          : project.platform === "desktop"
            ? '- "platform": MUST be "PC desktop application (wide 1440px desktop layout, sidebar navigation, keyboard/barcode friendly — NOT mobile, NOT a website)". Design desktop screens only: no phone frame, no bottom nav, no FAB.\n'
            : '- "platform": mobile, web, or PC desktop recommendation that best fits the idea.\n';

    const requiredScreensBlock =
      requiredScreens.length > 0
        ? `REQUIRED SCREENS — derived from the user stories below. Every screen listed here MUST appear in "screens" and in "promptText". These are not optional: auth screens, create/edit forms, and settings screens come from the stories, not from the feature list:
${requiredScreens.map((s, i) => `${i + 1}. ${s}`).join("\n")}

USER STORIES — every story must have a corresponding screen:
${storyList}`
        : "";

    // Component examples must fit the platform — a bottom nav bar is a
    // phone pattern, not a website one.
    const componentsHint =
      project.platform === "web" || project.platform === "desktop"
        ? `"components": 5-8 key UI components (e.g. "sidebar nav", "data table", "top bar") needed to implement the features.`
        : `"components": 5-8 key UI components (e.g. "bottom nav bar", "line charts", "FAB button") needed to implement the features.`;

    const user = `Create a copy-paste-ready prompt for Google Stitch based on this approved app idea.

App: ${approvedIdea.title}
Pitch: ${approvedIdea.pitch}
Target audience: ${approvedIdea.targetAudience}
Monetisation: ${monetization || "n/a"}
Opportunity score: ${opportunityScore ? `${opportunityScore}/100` : "n/a"}
${briefContext}${stackContext}
COMPLETE FEATURE LIST — every feature below MUST be reflected in the screens and components you design. Do not drop any:
${featureList}

${requiredScreensBlock}

Design direction: ${project.preferences || "none specified — choose a clean, modern direction that fits the app type and audience"}

COLOUR PALETTE — use EXACTLY this palette. Do not substitute and do not invent another one — the background must be the exact colour below:
${paletteText}${designThemeBlock}

DARK + LIGHT MODE — ALWAYS include BOTH modes in every design, no exceptions:
- Primary/secondary/accent hexes stay IDENTICAL in both modes.
- Dark mode: near-black tinted background + raised dark surfaces + off-white text.
- Light (white) mode: white/off-white background + white cards + dark text.
- Include a visible dark/light mode toggle in Settings (and top bar where it fits).
- Design every screen so it works in both modes; show at least the home/dashboard screen in both dark and light variants.

Requirements:
- "screens": ${requiredScreens.length > 0 ? "7-10" : "5-7"} concrete screen names for this app (e.g. "Dashboard", "Settings"). Cover ALL features above across these screens.${requiredScreens.length > 0 ? " The \"screens\" array MUST include every REQUIRED SCREEN listed above." : ""}
- "colorScheme": MUST be exactly: "${paletteText}".
- "style": visual style direction (e.g. "minimal, clean, card-based layout with generous whitespace").
${designSelection ? '- Follow the DESIGN THEME material, layout, chart, component, and quality-floor guidance above. Do not invent a different theme or add generic AI-design tells.\n' : ''}
- ${componentsHint}
${platformRequirement}- "promptText": the full Stitch prompt as ONE detailed paragraph (120-250 words) that weaves together the app type, all screens, the color scheme, style, components, and platform. It must be ready to paste directly into Stitch and produce a consistent, beautiful multi-screen design. The paragraph MUST name the target audience, the monetisation model, and EVERY feature in the list above — do not drop any feature, including security/privacy features. It MUST name the colour palette by name and hex codes from the COLOUR PALETTE above. It MUST state that the app ships BOTH dark mode and light (white) mode with a mode toggle, same primary/accent colors in both, and home/dashboard shown in both variants. When an opportunity score is given above, the paragraph MUST state it.${requiredScreens.length > 0 ? " The paragraph MUST name every REQUIRED SCREEN." : ""}

Respond with JSON:
{"appType": string, "screens": string[], "colorScheme": string, "style": string, "components": string[], "platform": string, "promptText": string}`;

    // F5: log the attempt BEFORE the AI call so a killed call still counts
    // against the daily quota; fill in tokensOut after it succeeds.
    const attemptId = await logAiUsage({
      userId: auth.user.id,
      projectId,
      kind: "design",
      tokensIn: estimateTokens(system.length + user.length),
    });

    type StitchData = {
      appType: string;
      screens: string[];
      colorScheme: string;
      style: string;
      components: string[];
      platform: string;
      promptText: string;
    };
    // Thinking models often spend the whole budget reasoning out loud and
    // never emit the JSON (observed 500s) — retry once with a strict
    // output-only instruction, and give the call real headroom.
    let data: StitchData | null = null;
    let lastErr: unknown = null;
    for (let attempt = 0; attempt < 2 && !data; attempt++) {
      try {
        const parsed = await chatJson<StitchData>(
          [
            { role: "system", content: system },
            {
              role: "user",
              content:
                attempt === 0
                  ? user
                  : `${user}\n\nIMPORTANT: Output ONLY the JSON object now. No reasoning text, no markdown fences, no commentary before or after it.`,
            },
          ],
          { temperature: 0.4, maxTokens: 4096, userId: auth.user.id }
        );
        if (!parsed?.promptText || !Array.isArray(parsed?.screens)) {
          throw new Error("AI returned an invalid Stitch prompt structure.");
        }
        data = parsed;
      } catch (err) {
        lastErr = err;
      }
    }
    if (!data) throw lastErr ?? new Error("AI returned an invalid Stitch prompt structure.");

    // Fill in the output-token estimate on the attempt row (F5).
    await completeAiUsage(attemptId, estimateTokens(JSON.stringify(data).length));

    const asStringArr = (v: unknown) =>
      Array.isArray(v) ? v.map(String) : [];

    // Enforce the required screens even if the AI drops one: the recorded
    // screen list is what coverage checks against.
    const screens = asStringArr(data.screens);
    for (const required of requiredScreens) {
      if (!screens.some((s) => s.toLowerCase() === required.toLowerCase())) {
        screens.push(required);
      }
    }

    // Deterministic guard — the AI paraphrases and drops fields (verified:
    // audience, monetisation, opportunity score, and the security feature
    // never reached Design). Check the returned promptText for each one and
    // append a short sentence carrying it when missing. Only values that
    // actually exist are appended — "n/a" is never written into the prompt.
    let promptText = String(data.promptText);
    const lower = promptText.toLowerCase();
    const hasAnyWord = (text: string, words: string[]) =>
      words.some((w) => text.includes(w));
    // Strip trailing periods so an appended sentence never ends "backup.."
    // when the source value already ends with a full stop.
    const clean = (s: string) => s.trim().replace(/\.+$/, "");
    const additions: string[] = [];
    if (
      approvedIdea.targetAudience.trim() &&
      !hasAnyWord(lower, significantWords(approvedIdea.targetAudience))
    ) {
      additions.push(`Design for ${clean(approvedIdea.targetAudience)}.`);
    }
    // Monetisation: one matching word ("freemium") is not enough — the
    // free-tier terms are the point. Append the full model unless at
    // least half its significant words are already in the prompt — and
    // always append when a number in the model (e.g. "20 trades") is
    // missing, since a paraphrase can cover the words while dropping
    // the actual free-tier limit.
    if (monetization) {
      const monWords = significantWords(monetization);
      const monCovered = monWords.filter((w) => lower.includes(w)).length;
      const monNumbers = monetization.match(/\d[\d,.]*/g) ?? [];
      const numbersMissing = monNumbers.some((n) => !lower.includes(n));
      if (
        (monWords.length > 0 && monCovered < Math.ceil(monWords.length / 2)) ||
        numbersMissing
      ) {
        additions.push(`Monetisation: ${clean(monetization)}.`);
      }
    }
    const securityFeature = features.find((f) =>
      /secur|encrypt|privacy/i.test(f)
    );
    // Security: "encrypted" alone is not enough — both words "security"
    // AND "privacy" must be in the prompt. The matched feature text
    // itself may not contain them (live: it only said "encrypted cloud
    // backup"), so the appended sentence states them explicitly.
    if (
      securityFeature &&
      (!lower.includes("security") || !lower.includes("privacy"))
    ) {
      additions.push(
        `Also include this feature: ${clean(securityFeature)} — with data security and privacy controls for sensitive financial information.`
      );
    }
    if (opportunityScore && !lower.includes(opportunityScore)) {
      additions.push(`Opportunity score: ${opportunityScore}/100.`);
    }
    // Colour: the palette hexes must survive into the prompt — if the AI
    // dropped them, append the full palette so Stitch gets exact colours.
    const requiredBg = designSelection ? designSelection.theme.tokens.bg : palette.background;
    const themeNameMissing =
      !!designSelection && !lower.includes(designSelection.theme.name.toLowerCase());
    const themeHexMissing =
      !!designSelection &&
      [
        designSelection.theme.tokens.bg,
        designSelection.theme.tokens.primary,
        designSelection.theme.tokens.secondary,
        designSelection.theme.tokens.accent,
      ].some((hex) => !lower.includes(hex.toLowerCase()));
    if (themeNameMissing || themeHexMissing || !lower.includes(requiredBg.toLowerCase())) {
      additions.push(
        designSelection
          ? `Design theme: ${paletteText}. Use exactly this theme, its material rules, and these colours.`
          : `Colour palette: ${paletteText}. Use exactly these colours; no grey or slate.`
      );
    }
    if (additions.length > 0) {
      promptText = `${promptText.trim()} ${additions.join(" ")}`;
    }

    const prompt = await prisma.stitchPrompt.upsert({
      where: { projectId },
      create: {
        projectId,
        promptText,
        appType: String(data.appType ?? ""),
        screens: JSON.stringify(screens),
        // The palette is authoritative — store it, not the AI's paraphrase.
        colorScheme: paletteText,
        style: String(data.style ?? ""),
        components: JSON.stringify(asStringArr(data.components)),
        platform: String(data.platform ?? ""),
        designThemeId: designSelection?.theme.id ?? null,
        designThemeSnapshot: designSelection ? JSON.stringify(designSelection.snapshot) : null,
        designDirectionReason: designSelection?.reason ?? null,
        designDirectionSource: designSelection?.source ?? null,
      },
      update: {
        promptText,
        appType: String(data.appType ?? ""),
        screens: JSON.stringify(screens),
        colorScheme: paletteText,
        style: String(data.style ?? ""),
        components: JSON.stringify(asStringArr(data.components)),
        platform: String(data.platform ?? ""),
        designThemeId: designSelection?.theme.id ?? null,
        designThemeSnapshot: designSelection ? JSON.stringify(designSelection.snapshot) : null,
        designDirectionReason: designSelection?.reason ?? null,
        designDirectionSource: designSelection?.source ?? null,
        // A regenerated prompt is a new design brief: forget the previous
        // Stitch project link, its idempotency state and generated batch.
        // Imported uploads stay until the next generation replaces them.
        ...STITCH_LINK_RESET,
      },
    });

    // The prompt's platform is a write-time signal: when the project has no
    // platform yet, persist the platform the prompt was built for so the Docs
    // header and docgen platformLine follow it (never left null/"AI decides").
    if (!project.platform) {
      const fromPrompt = platformFromPrompt(String(data.platform ?? ""));
      if (fromPrompt) {
        await prisma.project
          .update({ where: { id: projectId }, data: { platform: fromPrompt } })
          .catch(() => {});
      }
    }

    // Stitch job rows are keyed by the prompt id + device type, which don't
    // change when the prompt text is regenerated — clear their result/link so
    // the next Send to Stitch generates fresh instead of replaying the old
    // batch or resuming the old project.
    await prisma.stitchGenerationJob
      .updateMany({
        where: { projectId },
        data: { status: "cancelled", externalProjectId: null, batchId: null },
      })
      .catch(() => {});

    if (designSelection && !designSelection.reused) {
      if (shuffleTheme) {
        await recordThemeEvent({
          userId: auth.user.id,
          projectId,
          themeId: designSelection.theme.id,
          type: "shuffled",
        });
      }
      await recordThemeEvent({
        userId: auth.user.id,
        projectId,
        themeId: designSelection.theme.id,
        type: "used",
      });
    }

    return NextResponse.json({
      prompt,
      designTheme: designSelection?.theme ?? null,
      designCandidates: designSelection?.candidates ?? [],
      designDirectionReason: designSelection?.reason ?? null,
      designDirectionSource: designSelection?.source ?? null,
      palette,
      paletteCandidates: picked.candidates,
    });
  } catch (err) {
    if (err instanceof AIConfigError) {
      return NextResponse.json({ error: err.message }, { status: 502 });
    }
    console.error("Stitch prompt generation failed:", err);
    // Parse/structure failures mean the model answered in prose instead
    // of JSON — surface a retryable message, not the raw SyntaxError.
    const isParseFailure =
      err instanceof SyntaxError ||
      (err instanceof Error && /invalid Stitch prompt|JSON|Unexpected token/.test(err.message));
    return NextResponse.json(
      {
        error: isParseFailure
          ? "The AI returned an unreadable response. Please try Regenerate again."
          : "Failed to generate Stitch prompt.",
      },
      { status: 502 }
    );
  }
}
