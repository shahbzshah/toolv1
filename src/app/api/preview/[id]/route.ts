import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { requireUser } from "@/lib/auth";
import { inlineCss, quietPreviewConsole } from "@/lib/preview-html";
import { resolveUploadContents } from "@/lib/upload-content";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Relaxed CSP for third-party Stitch exports (Tailwind Play CDN + inline
 * scripts/styles). This is a separate document with its own policy, so the app
 * shell CSP no longer has to allow inline scripts or cdn.tailwindcss.com.
 */
const PREVIEW_CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline' 'unsafe-eval' https://cdn.tailwindcss.com",
  "style-src 'unsafe-inline' https://fonts.googleapis.com",
  "font-src data: https://fonts.gstatic.com",
  "img-src data: blob: https:",
  "media-src data: blob: https:",
  "connect-src https://cdn.tailwindcss.com",
  "frame-src 'none'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'self'",
].join("; ");

function textResponse(body: string, status: number): NextResponse {
  return new NextResponse(body, {
    status,
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Content-Security-Policy": PREVIEW_CSP,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
    },
  });
}

/**
 * GET /api/preview/[uploadId] — HTML document for one uploaded screen, served
 * for the sandboxed iframe (sandbox="allow-scripts", no allow-same-origin).
 * Ownership is checked via the parent project, same as /api/uploads/[id].
 */
export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const auth = await requireUser(req);
  if ("response" in auth) return auth.response;

  const { id } = await params;
  const found = await prisma.upload.findFirst({
    where: { id, project: { userId: auth.user.id } },
    select: {
      id: true,
      projectId: true,
      type: true,
      filename: true,
      batchId: true,
      content: true,
      contentRef: true,
    },
  });
  if (!found) return textResponse("Upload not found.", 404);
  // Hydrate shared-blob refs (duplicated projects) before reading content.
  const [upload] = await resolveUploadContents([found]);
  if (upload.type !== "html" || !upload.content) {
    return textResponse("No HTML preview for this screen.", 404);
  }

  // CSS sits in the same design version (batchId) as the HTML screen.
  const foundCss = await prisma.upload.findMany({
    where: {
      projectId: upload.projectId,
      type: "css",
      ...(upload.batchId ? { batchId: upload.batchId } : {}),
    },
    select: { filename: true, content: true, contentRef: true },
  });
  const cssRows = await resolveUploadContents(foundCss);
  const cssByName: Record<string, string> = {};
  for (const c of cssRows) {
    if (typeof c.content !== "string") continue;
    const base = c.filename.split("/").pop() || c.filename;
    cssByName[base.toLowerCase()] = c.content;
    cssByName[c.filename.toLowerCase()] = c.content;
  }

  const html = quietPreviewConsole(inlineCss(upload.content, cssByName));
  return new NextResponse(html, {
    status: 200,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Security-Policy": PREVIEW_CSP,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
    },
  });
}
