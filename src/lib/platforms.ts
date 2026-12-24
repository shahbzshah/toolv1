/**
 * App platform: native mobile (Android + iOS) or web application.
 * Stored on Project.platform ("mobile" | "web" | null — null means the AI
 * decides, the historical default). The platform switch on the Design
 * page flips a project between the two; nothing is deleted by switching,
 * but the Stitch prompt and the docs were made for the old platform and
 * need regenerating for the new one.
 */

export type AppPlatform = "mobile" | "web";

export const PLATFORM_LABELS: Record<AppPlatform, string> = {
  mobile: "Android + iOS native",
  web: "Web application",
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
};

const MOBILE_SIGNALS =
  /\b(android|ios|iphone|ipad)\b|play store|app store|native mobile|mobile app|react native|expo\b|flutter|swift|kotlin|offline-first mobile|phone app/gi;
const WEB_SIGNALS =
  /\b(web app(?:lication)?|website|saas|browser|desktop web|next\.js|web platform|web dashboard|responsive website)\b/gi;

/**
 * Detect the target platform from idea/brief text (write-time heuristic, used
 * when the project has no explicit platform yet). Returns null when the text
 * is ambiguous — never guesses a platform it cannot support.
 */
export function inferAppPlatform(text: string | null | undefined): AppPlatform | null {
  const t = String(text ?? "").toLowerCase();
  if (!t.trim()) return null;
  const mobile = (t.match(MOBILE_SIGNALS) ?? []).length;
  const web = (t.match(WEB_SIGNALS) ?? []).length;
  if (mobile > web) return "mobile";
  if (web > mobile) return "web";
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
  if (
    /\b(web application|web app|website|desktop[- ]first|desktop web|responsive website)\b/.test(
      t
    )
  ) {
    return "web";
  }
  if (/^\s*mobile\b|\bmobile app\b|native app|\bandroid\b|\bios\b/.test(t)) {
    return "mobile";
  }
  return null;
}

/** Canonical stack lock derived from the platform (one source of truth). */
export function deriveStackLock(platform: AppPlatform): string {
  return PLATFORM_STACKS[platform];
}
