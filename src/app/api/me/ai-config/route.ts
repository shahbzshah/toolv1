import { NextResponse } from "next/server";
import { requireUser } from "@/lib/auth";
import { getSharedKeyMode } from "@/lib/settings";
import {
  deleteAiConfig,
  normalizeBaseUrl,
  publicAiConfig,
  saveAiConfig,
  type AiProvider,
} from "@/lib/user-ai";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET/PUT/DELETE /api/me/ai-config — the signed-in user's own AI provider
 * choice (BYOK OpenAI-compatible endpoint + key, or the shared app key).
 * The key is write-only: responses carry status only, never the value.
 * Sensitive (holds keys): real session required, no dev bypass.
 */
async function authed(req: Request) {
  const auth = await requireUser(req, { allowBypass: false });
  return "response" in auth ? null : auth;
}

export async function GET(req: Request) {
  const auth = await authed(req);
  if (!auth) return NextResponse.json({ error: "Not signed in." }, { status: 401 });
  // sharedMode = the workspace master switch (Settings → System vault):
  // "on" → every AI call uses the shared app key; "off" → personal keys only.
  return NextResponse.json({
    config: await publicAiConfig(auth.user.id),
    sharedMode: await getSharedKeyMode(),
  });
}

export async function PUT(req: Request) {
  const auth = await authed(req);
  if (!auth) return NextResponse.json({ error: "Not signed in." }, { status: 401 });

  const body = (await req.json().catch(() => ({}))) as {
    provider?: string;
    baseUrl?: string;
    model?: string;
    apiKey?: string;
  };
  const provider: AiProvider = body.provider === "openai" ? "openai" : "megahai";

  if (provider === "openai") {
    // normalizeBaseUrl rejects non-https URLs and private/internal hosts.
    try {
      normalizeBaseUrl(body.baseUrl);
    } catch (err) {
      return NextResponse.json(
        { error: err instanceof Error ? err.message : "Base URL is not allowed." },
        { status: 400 }
      );
    }
  }

  try {
    await saveAiConfig(auth.user.id, {
      provider,
      baseUrl: body.baseUrl,
      model: body.model,
      apiKey: body.apiKey,
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Could not save AI settings." },
      { status: 400 }
    );
  }
  return NextResponse.json({
    config: await publicAiConfig(auth.user.id),
    sharedMode: await getSharedKeyMode(),
  });
}

export async function DELETE(req: Request) {
  const auth = await authed(req);
  if (!auth) return NextResponse.json({ error: "Not signed in." }, { status: 401 });
  await deleteAiConfig(auth.user.id);
  return NextResponse.json({
    config: await publicAiConfig(auth.user.id),
    sharedMode: await getSharedKeyMode(),
  });
}
