import { NextResponse } from "next/server";
import {
  getSessionUser,
  createSessionToken,
  sessionCookie,
  sessionMaxAgeSeconds,
} from "@/lib/auth";
import { getSetting } from "@/lib/settings";
import { getGitHubProfile, githubCallbackUrl } from "@/lib/github";
import { saveGitHubConnection } from "@/lib/github-connection";
import {
  findOrCreateGitHubUser,
  linkGitHubProfileToUser,
  GitHubAccountLinkError,
} from "@/lib/github-login";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function readCookie(header: string | null, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(";")) {
    const [k, ...rest] = part.trim().split("=");
    if (k === name) return decodeURIComponent(rest.join("="));
  }
  return null;
}

function clearCookie(name: string): string {
  const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
  return `${name}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax${secure}`;
}

/**
 * GET /api/github/callback?code=...&state=... — GitHub sends the user back
 * here after authorizing.
 *
 * Shared by two flows, encoded in the state cookie by /api/github/auth:
 *  - connect: signed-in user connects their GitHub account; token saved
 *    encrypted on their GitHubConnection, redirect back with github=connected.
 *  - login: GitHub-only login/sign-up; finds/links/creates the user from the
 *    GitHub identity, saves the token, mints the normal session cookie and
 *    redirects to the requested app page.
 */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  const cookieHeader = req.headers.get("cookie");
  const savedState = readCookie(cookieHeader, "github_oauth_state");
  const returnTo = readCookie(cookieHeader, "github_oauth_return") ?? "/";
  const safeReturnTo =
    returnTo.startsWith("/") && !returnTo.startsWith("//") ? returnTo : "/";
  // New format: <nonce>.<mode>.<userId> (userId empty for login mode).
  const parts = (savedState ?? "").split(".");
  const savedNonce = parts[0] ?? "";
  const savedMode = parts[1] === "login" ? "login" : "connect";
  const savedUserId = parts.slice(2).join(".");

  const fail = (message: string) => {
    const base =
      savedMode === "login"
        ? "/login"
        : /^\/(?:login|register)(?:[/?#]|$)/.test(safeReturnTo)
          ? "/login"
          : safeReturnTo;
    const res = NextResponse.redirect(
      new URL(
        `${base}${base.includes("?") ? "&" : "?"}github=error&msg=${encodeURIComponent(message)}`,
        url.origin
      )
    );
    res.headers.append("Set-Cookie", clearCookie("github_oauth_state"));
    res.headers.append("Set-Cookie", clearCookie("github_oauth_return"));
    return res;
  };

  if (!code || !state || !savedNonce || state !== savedNonce) {
    return fail("GitHub sign-in did not complete — try again.");
  }
  if (savedMode === "connect" && !savedUserId) {
    return fail("GitHub sign-in did not complete — try connecting again.");
  }

  // Connect mode is bound to the signed-in user; login mode resolves the
  // user from the GitHub identity itself.
  let connectedUserId = "";
  if (savedMode === "connect") {
    const session = await getSessionUser(req);
    if (!session || session.id !== savedUserId) {
      return fail("Your session changed — try connecting GitHub again.");
    }
    connectedUserId = session.id;
  }

  const [clientId, clientSecret] = await Promise.all([
    getSetting("GITHUB_OAUTH_CLIENT_ID"),
    getSetting("GITHUB_OAUTH_SECRET"),
  ]);
  if (!clientId || !clientSecret) {
    return fail("GitHub OAuth App is not set up — add the Client ID and Secret in Settings first.");
  }

  let token = "";
  let scopes = "read:user user:email repo";
  try {
    const res = await fetch("https://github.com/login/oauth/access_token", {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        client_id: clientId,
        client_secret: clientSecret,
        code,
        redirect_uri: githubCallbackUrl(req),
      }),
    });
    const data = await res.json().catch(() => ({}));
    token = (data as { access_token?: string }).access_token ?? "";
    if (!token) {
      const message =
        (data as { error_description?: string }).error_description ||
        "GitHub did not return an access token.";
      return fail(message);
    }
    scopes = (data as { scope?: string }).scope ?? scopes;
  } catch (err) {
    console.error(
      "[github/callback] token exchange failed:",
      err instanceof Error ? err.message : err
    );
    return fail("Could not finish GitHub sign-in. Try again.");
  }

  try {
    const profile = await getGitHubProfile(token);

    if (savedMode === "login") {
      const account = await findOrCreateGitHubUser(profile);
      await saveGitHubConnection(account.user.id, {
        token,
        login: profile.login,
        scopes,
      });
      const sessionToken = await createSessionToken({
        id: account.user.id,
        email: account.user.email,
        name: account.user.name,
      });
      const res = NextResponse.redirect(new URL(safeReturnTo, url.origin));
      res.headers.append(
        "Set-Cookie",
        sessionCookie(sessionToken, sessionMaxAgeSeconds(account.user.isAdmin))
      );
      res.headers.append("Set-Cookie", clearCookie("github_oauth_state"));
      res.headers.append("Set-Cookie", clearCookie("github_oauth_return"));
      return res;
    }

    await linkGitHubProfileToUser(connectedUserId, profile);
    await saveGitHubConnection(connectedUserId, {
      token,
      login: profile.login,
      scopes,
    });
  } catch (err) {
    if (err instanceof GitHubAccountLinkError) return fail(err.message);
    console.error(
      "[github/callback] finish failed:",
      err instanceof Error ? err.message : err
    );
    return fail(
      err instanceof Error ? err.message : "Could not finish the GitHub connection."
    );
  }

  const res = NextResponse.redirect(
    new URL(
      `${safeReturnTo}${safeReturnTo.includes("?") ? "&" : "?"}github=connected`,
      url.origin
    )
  );
  res.headers.append("Set-Cookie", clearCookie("github_oauth_state"));
  res.headers.append("Set-Cookie", clearCookie("github_oauth_return"));
  return res;
}
