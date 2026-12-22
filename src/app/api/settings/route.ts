import { NextResponse } from "next/server";
import { requireUser, isAdminUser } from "@/lib/auth";
import { settingsStatus, setSetting, SETTING_DEFS } from "@/lib/settings";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Admin-only guard: 401 when signed out, 403 when not an admin. */
async function requireAdmin(
  req: Request
): Promise<NextResponse | null> {
  const auth = await requireUser(req, { allowBypass: false });
  if ("response" in auth) return auth.response;
  if (!(await isAdminUser(auth.user.id, auth.user.email))) {
    return NextResponse.json(
      { error: "Admin access required." },
      { status: 403 }
    );
  }
  return null;
}

/** GET /api/settings — which keys are configured (never returns values). */
export async function GET(req: Request) {
  const denied = await requireAdmin(req);
  if (denied) return denied;
  return NextResponse.json({ settings: await settingsStatus() });
}

/** POST /api/settings — body: { key, value }. Empty value deletes. */
export async function POST(req: Request) {
  const denied = await requireAdmin(req);
  if (denied) return denied;

  const { key, value } = await req.json().catch(() => ({}));
  if (!SETTING_DEFS.some((d) => d.key === key)) {
    return NextResponse.json({ error: "Unknown setting." }, { status: 400 });
  }
  if (process.env.NODE_ENV === "production" && key === "DEV_NO_AUTH_UNTIL") {
    return NextResponse.json(
      { error: "The dev login bypass cannot be changed in production." },
      { status: 403 }
    );
  }
  // The OpenAI-compatible base URL is fetched server-side with the saved key:
  // reject non-https / private hosts at save time (same rule as BYOK).
  if (key === "OPENAI_COMPAT_BASE_URL" && String(value ?? "").trim()) {
    try {
      const { checkUrlShape } = await import("@/lib/url-safety");
      checkUrlShape(String(value).trim());
    } catch (err) {
      return NextResponse.json(
        { error: err instanceof Error ? err.message : "Base URL is not allowed." },
        { status: 400 }
      );
    }
  }
  try {
    await setSetting(String(key), String(value ?? ""));
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Save failed." },
      { status: 500 }
    );
  }
  return NextResponse.json({ ok: true, settings: await settingsStatus() });
}
