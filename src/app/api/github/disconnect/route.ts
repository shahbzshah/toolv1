import { NextResponse } from "next/server";
import { requireUser } from "@/lib/auth";
import { getSetting } from "@/lib/settings";
import { revokeGitHubToken } from "@/lib/github";
import {
  deleteGitHubConnection,
  getGitHubConnection,
} from "@/lib/github-connection";
import { clearAllBuildProgressCache } from "@/lib/build-progress";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/github/disconnect — revoke THIS user's stored GitHub token.
 * 1. Best-effort remote revocation at GitHub with the app credentials.
 * 2. Always delete the local encrypted GitHubConnection row (the token is
 *    forgotten even if GitHub is unreachable).
 * 3. Clear cached build-progress state for the process.
 * Never returns or logs the token. Export/progress then ask to reconnect; a
 * fresh GitHub login (or connect from Settings/Export) stores a new token.
 */
export async function POST(req: Request) {
  const auth = await requireUser(req, { allowBypass: false });
  if ("response" in auth) return auth.response;

  const connection = await getGitHubConnection(auth.user.id);
  let revoked = false;
  if (connection) {
    const [clientId, clientSecret] = await Promise.all([
      getSetting("GITHUB_OAUTH_CLIENT_ID"),
      getSetting("GITHUB_OAUTH_SECRET"),
    ]);
    if (clientId && clientSecret) {
      revoked = await revokeGitHubToken(connection.token, clientId, clientSecret);
    }
    await deleteGitHubConnection(auth.user.id);
    clearAllBuildProgressCache();
  }
  return NextResponse.json({ ok: true, revoked });
}
