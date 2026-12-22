import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";

/**
 * Edge middleware: page auth and nonce-based CSP for the app shell.
 *
 * - Page auth is cookie presence only (cookie name from src/lib/auth.ts —
 *   `tt_session`). Full JWT verification happens inside routes; middleware is
 *   the coarse gate so deep links don't flash a signed-out shell.
 * - CSP: the app shell gets a per-request nonce for scripts (no
 *   'unsafe-inline', no Tailwind CDN). Stitch preview HTML is served from
 *   /api/preview/[id], which sets its own relaxed CSP because it renders
 *   third-party Tailwind exports; that path is skipped here.
 * - API rate limiting moved to src/lib/rate-limit.ts (Postgres-backed): the
 *   edge runtime cannot use Prisma, and the old in-memory Map reset on cold
 *   starts and wasn't shared across serverless instances.
 */

export const config = {
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico|icon.svg|manifest.json|fonts/).*)",
  ],
};

const COOKIE_NAME = "tt_session";

const PROTECTED_PAGE_PREFIXES = [
  "/refine",
  "/stitch",
  "/docs",
  "/export",
  "/history",
  "/projects",
  "/ideas",
  "/rooms",
  "/settings",
  "/hunter",
  "/dashboard",
  "/account",
  "/admin",
  "/engine",
];

function isProtectedPage(pathname: string): boolean {
  return (
    pathname === "/" ||
    PROTECTED_PAGE_PREFIXES.some(
      (p) => pathname === p || pathname.startsWith(p + "/")
    )
  );
}

function buildCsp(nonce: string): string {
  const dev = process.env.NODE_ENV !== "production";
  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${dev ? " 'unsafe-eval'" : ""}`,
    // Inline style attributes (React style props, progress bars) still need
    // 'unsafe-inline'; scripts are the part tightened to nonces.
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https:",
    "font-src 'self' data:",
    `connect-src 'self'${dev ? " ws: wss:" : ""}`,
    "frame-src 'self'",
    "media-src 'self' data: blob: https:",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; ");
}

export default function middleware(req: NextRequest) {
  const { pathname } = req.nextUrl;

  // Preview HTML route sets its own relaxed CSP and must be frameable by the
  // app (no X-Frame-Options DENY here).
  if (pathname.startsWith("/api/preview/")) {
    return NextResponse.next();
  }

  // API routes carry JSON, not the app shell; rate limiting is handled in the
  // route layer (lib/rate-limit) where Prisma is available.
  if (pathname.startsWith("/api/")) {
    return NextResponse.next();
  }

  // Legacy ?idea= links on /refine/[projectId] and /stitch/[projectId] move
  // to the clean path /.../[projectId]/[ideaId] before rendering.
  const legacyStep = pathname.match(/^\/(refine|stitch)\/([^/]+)$/);
  const legacyIdea = req.nextUrl.searchParams.get("idea")?.trim();
  if (legacyStep && legacyIdea) {
    return NextResponse.redirect(
      new URL(
        `/${legacyStep[1]}/${encodeURIComponent(legacyStep[2])}/${encodeURIComponent(legacyIdea)}`,
        req.url
      )
    );
  }

  // Page auth: protected pages need a session cookie.
  if (isProtectedPage(pathname) && !req.cookies.get(COOKIE_NAME)?.value) {
    return NextResponse.redirect(new URL("/login", req.url));
  }

  const nonce = Buffer.from(crypto.randomUUID()).toString("base64");
  const csp = buildCsp(nonce);
  const requestHeaders = new Headers(req.headers);
  requestHeaders.set("x-nonce", nonce);
  // Lets the root layout know on the first server render whether this route
  // is a bare auth screen (no chrome) or the full app shell.
  requestHeaders.set("x-pathname", pathname);
  // Next.js reads the nonce from the CSP on the request and adds it to its
  // own framework scripts; layout.tsx reads x-nonce for our inline scripts.
  requestHeaders.set("Content-Security-Policy", csp);

  const res = NextResponse.next({ request: { headers: requestHeaders } });
  res.headers.set("Content-Security-Policy", csp);
  res.headers.set("X-Frame-Options", "DENY");
  return res;
}
