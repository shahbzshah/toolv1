import { NextResponse } from "next/server";
import { randomBytes } from "crypto";
import { requireUser } from "@/lib/auth";
import { getSetting } from "@/lib/settings";
import { githubCallbackUrl } from "@/lib/github";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function cookie(name: string, value: string, maxAge: number): string {
  const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
  return `${name}=${encodeURIComponent(value)}; Path=/; Max-Age=${maxAge}; HttpOnly; SameSite=Lax${secure}`;
}

/** Required scopes: identity + email + repo so export never re-prompts. */
const GITHUB_SCOPES = "read:user user:email repo";

/**
 * GET /api/github/auth?returnTo=/export/<ideaId>[&mode=login]
 *
 * Two flows share one OAuth callback:
 *  - mode=connect (default, signed-in): connect this user's GitHub account to
 *    their existing TheTool account (Settings/Export "Connect GitHub").
 *  - mode=login (no session required): GitHub-only sign-in / sign-up. The
 *    callback finds or creates the user from their GitHub identity and sets
 *    the normal session cookie.
 *
 * The callback URL is the same registered GitHub OAuth App callback.
 */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const mode = url.searchParams.get("mode") === "login" ? "login" : "connect";

  let userId = "";
  if (mode === "connect") {
    const auth = await requireUser(req, { allowBypass: false });
    if ("response" in auth) return auth.response;
    userId = auth.user.id;
  }

  const clientId = await getSetting("GITHUB_OAUTH_CLIENT_ID");
  if (!clientId) {
    const message =
      "GitHub OAuth App is not set up yet — add the Client ID and Secret in Settings first.";
    if (mode === "login") {
      return NextResponse.redirect(
        new URL(`/login?github=error&msg=${encodeURIComponent(message)}`, url.origin)
      );
    }
    return NextResponse.json({ error: message }, { status: 400 });
  }

  const returnTo = url.searchParams.get("returnTo") ?? "/";
  const safePath =
    returnTo.startsWith("/") && !returnTo.startsWith("//") ? returnTo : "/";
  // Never bounce a completed login back onto the auth screens.
  const safeReturnTo =
    mode === "login" && /^\/(?:login|register)(?:[/?#]|$)/.test(safePath)
      ? "/"
      : safePath;
  const state = randomBytes(16).toString("hex");

  const authorize = new URL("https://github.com/login/oauth/authorize");
  authorize.searchParams.set("client_id", clientId);
  authorize.searchParams.set("redirect_uri", githubCallbackUrl(req));
  authorize.searchParams.set("scope", GITHUB_SCOPES);
  authorize.searchParams.set("state", state);
  authorize.searchParams.set("allow_signup", "true");

  const res = NextResponse.redirect(authorize);
  // Bind the nonce to the mode (and signed-in user for connect). Login mode
  // intentionally carries no user id: the callback resolves/creates the user
  // from the GitHub identity.
  res.headers.append(
    "Set-Cookie",
    cookie("github_oauth_state", `${state}.${mode}.${userId}`, 600)
  );
  res.headers.append("Set-Cookie", cookie("github_oauth_return", safeReturnTo, 600));
  return res;
}
