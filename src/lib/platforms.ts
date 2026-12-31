/**
 * App platform: native mobile (Android + iOS) or web application.
 * Stored on Project.platform ("mobile" | "web" | null — null means the AI
 * decides, the historical default). The platform switch on the Design
 * page flips a project between the two; nothing is deleted by switching,
 * but the Stitch prompt and the docs were made for the old platform and
 * need regenerating for the new one.
 */

export type AppPlatform = "mobile" | "web" | "desktop";

export const PLATFORM_LABELS: Record<AppPlatform, string> = {
  mobile: "Android + iOS native",
  web: "Web application",
  desktop: "PC Desktop",
};

/**
 * Canonical stack-lock text per platform. Supabase stays the backend on
 * BOTH — only the client changes. (The "Next.js full-stack" preset in the
 * stack-lock panel is the Neon/NextAuth variant; the web switch uses this
 * Supabase variant so the lock agrees with the locked decisions instead
 * of fighting them.)
 */
export const PLATFORM_STACKS: Record<AppPlatform, string> = {
  mobile:
    "React Native + Expo (TypeScript) + Expo Router. Supabase (Postgres + Auth + Storage). Zustand for state. Tailwind via NativeWind. EAS Build for distribution.",
  web: "Next.js 14 (App Router) + TypeScript + Tailwind CSS. Supabase (Postgres + Auth + Storage). API via Next.js route handlers. State: React hooks (no Redux). Deployed on Vercel.",
  desktop: "PC desktop application (Windows-first, wide desktop layout). Local-first data. Keyboard and barcode-scanner friendly. Self-hosted on the PC.",
};

/**
 * The locked decisions that are platform-determined. The switch only
 * touches these two keys — database, backend, auth, speech and sync stay
 * exactly as they are, so switching is reversible with no surprises.
 */
export const PLATFORM_DECISIONS: Record<
  AppPlatform,
  { frontend: string; hosting: string }
> = {
  mobile: { frontend: "React Native + Expo", hosting: "EAS" },
  web: { frontend: "Next.js", hosting: "Vercel" },
  desktop: { frontend: "PC Desktop UI", hosting: "Self-hosted" },
};

const NATIVE_SIGNALS =
  /\b(android|ios|iphone|ipad)\b|play store|app store|native mobile|mobile app|react native|expo\b|flutter|swift|kotlin|offline-first mobile|phone app|\bmac(os)?\b|mac app|menu[- ]bar app|\bdesktop app\b|\bwindows app\b|native (?:mac|desktop) app/gi;
const WEB_SIGNALS =
  /\b(web app(?:lication)?|website|saas|browser|desktop web|next\.js|web platform|web dashboard|responsive website)\b/gi;

/**
 * Detect the target platform from idea/brief text (write-time heuristic, used
 * when the project has no explicit platform yet). Returns null when the text
 * is ambiguous — never guesses a platform it cannot support. Native desktop
 * apps (a Mac menu-bar app) count as native, like Android/iOS: the label is
 * "Android + iOS native" but the point is native client, not a web app.
 */
export function inferAppPlatform(text: string | null | undefined): AppPlatform | null {
  const t = String(text ?? "").toLowerCase();
  if (!t.trim()) return null;
  if (/\b(pc desktop|desktop pc|desktop app|windows app|till pc|point.of.sale|\bpos\b)/.test(t)) return "desktop";
  const native = (t.match(NATIVE_SIGNALS) ?? []).length;
  const web = (t.match(WEB_SIGNALS) ?? []).length;
  if (native > web) return "mobile";
  if (web > native) return "web";
  return null;
}

/**
 * Parse the platform string the Stitch prompt model returned ("mobile (Android
 * + iOS native app)", "web application (responsive website…)") into the
 * stored AppPlatform. Null when it names neither.
 */
export function platformFromPrompt(value: string | null | undefined): AppPlatform | null {
  const t = String(value ?? "").toLowerCase();
  if (!t.trim()) return null;
  // Explicit web wording wins even when the sentence mentions "mobile browsers".
  if (/\b(pc desktop|desktop pc|desktop application|windows desktop)\b/.test(t)) return "desktop";
  if (
    /\b(web application|web app|website|desktop[- ]first|desktop web|responsive website)\b/.test(
      t
    )
  ) {
    return "web";
  }
  if (
    /^\s*mobile\b|\bmobile app\b|native app|\bandroid\b|\bios\b|\bmac(os)?\b|desktop app/.test(t)
  ) {
    return "mobile";
  }
  return null;
}

/** Canonical stack lock derived from the platform (one source of truth). */
export function deriveStackLock(platform: AppPlatform): string {
  return PLATFORM_STACKS[platform];
}

export type PlatformEvidence = {
  /** Project.platform as stored ("mobile" | "web" | null). */
  current: string | null | undefined;
  /** StitchPrompt.platform field ("mobile (Android + iOS native app)"). */
  promptPlatform?: string | null;
  /** StitchPrompt.promptText — the design the project actually asked for. */
  promptText?: string | null;
  /** Idea title/pitch/features/audience + the Refined Brief text. */
  briefText?: string | null;
  /** Project.stackLock and the locked frontend decision (user intent). */
  stackLock?: string | null;
  frontend?: string | null;
};

export type PlatformRepair = {
  platform: AppPlatform | null;
  changed: boolean;
  source: "prompt" | "brief" | "stack" | "repaired" | "keep" | "none";
};

/**
 * Repair the stored platform for EXISTING projects (2026-12-24: Duka showed
 * Android on Design but "Web application" on Docs because Project.platform was
 * never written before round 1). Rules:
 *  - no platform: derive from the design prompt first, then the brief, then the
 *    locked stack;
 *  - platform "web" while the design prompt says native (or the locked stack /
 *    frontend is React Native/Expo/Flutter) → repair to mobile;
 *  - platform "mobile" or a platform that agrees with the evidence → keep.
 * Nothing is ever flipped to web automatically.
 */
export function repairPlatform(e: PlatformEvidence): PlatformRepair {
  const current: AppPlatform | null =
    e.current === "mobile" || e.current === "web" || e.current === "desktop" ? e.current : null;
  const lockText = `${e.stackLock ?? ""} ${e.frontend ?? ""}`;
  const lockedNative =
    /react native|expo\b|flutter/i.test(lockText) &&
    !/next\.js/i.test(`${e.stackLock ?? ""}`);
  const lockedWeb = /next\.js|vercel/i.test(lockText) && !lockedNative;
  const fromPrompt =
    platformFromPrompt(e.promptPlatform) ?? inferAppPlatform(e.promptText ?? "");
  const fromBrief = inferAppPlatform(e.briefText ?? "");
  const fromStack =
    platformFromPrompt(e.stackLock ?? "") ??
    inferAppPlatform(e.stackLock ?? "") ??
    platformFromPrompt(e.frontend ?? "");

  if (current === null) {
    const next = fromPrompt ?? fromBrief ?? fromStack ?? null;
    return {
      platform: next,
      changed: next !== null,
      source: next === null ? "none" : fromPrompt ? "prompt" : fromBrief ? "brief" : "stack",
    };
  }
  if (current === "web") {
    // The design prompt is the strongest evidence of what was built.
    if (fromPrompt === "mobile" && !lockedWeb) {
      return { platform: "mobile", changed: true, source: "repaired" };
    }
    if (lockedNative) {
      return { platform: "mobile", changed: true, source: "stack" };
    }
    if (fromPrompt === null && fromBrief === "mobile" && !lockedWeb) {
      return { platform: "mobile", changed: true, source: "repaired" };
    }
  }
  return { platform: current, changed: false, source: "keep" };
}
