import type { Metadata } from "next";
import { headers } from "next/headers";
import localFont from "next/font/local";
import HeaderSwitch from "@/components/HeaderSwitch";
import "./globals.css";

const noFlashScript = `(function(){try{document.documentElement.classList.add('dark');localStorage.setItem('theme','dark');localStorage.removeItem('ui-theme')}catch(e){}})()`;

/**
 * Browser-extension noise filter.
 *
 * "Could not establish connection. Receiving end does not exist." is thrown by
 * an extension's injected script when its content script messages a background
 * worker that is not running. Nothing in this app calls chrome.runtime (grep
 * src for sendMessage — there is none), so the error cannot originate here,
 * but it lands in the page's console and looks like an app failure.
 *
 * This suppresses only that exact message. Delete this script if you would
 * rather see every extension error.
 */
const extNoiseScript = `(function(){window.addEventListener('unhandledrejection',function(e){try{var r=e.reason;var m=String((r&&(r.message||r))||'');if(m.indexOf('Receiving end does not exist')!==-1){e.preventDefault()}}catch(_){}})})();`;

/**
 * One UI family. Headings get hierarchy from size, weight and tracking —
 * not from a second typeface — so there is no separate display face.
 * `--font-serif` is a legacy variable name that now points at the same
 * Instrument Sans stack (see globals.css `@theme inline`).
 */
const sans = localFont({
  src: [
    { path: "./fonts/instrument-sans-latin-wght-normal.woff2", weight: "100 900", style: "normal" },
    { path: "./fonts/instrument-sans-latin-wght-italic.woff2", weight: "100 900", style: "italic" },
  ],
  variable: "--font-sans",
  display: "swap",
});

const mono = localFont({
  src: [
    { path: "./fonts/spline-sans-mono-latin-wght-normal.woff2", weight: "100 900", style: "normal" },
    { path: "./fonts/spline-sans-mono-latin-wght-italic.woff2", weight: "100 900", style: "italic" },
  ],
  variable: "--font-mono",
  display: "swap",
});

const editorial = localFont({
  src: [
    { path: "./fonts/instrument-serif-latin-400-normal.woff2", weight: "400", style: "normal" },
    { path: "./fonts/instrument-serif-latin-400-italic.woff2", weight: "400", style: "italic" },
  ],
  variable: "--font-editorial",
  display: "swap",
});

export const metadata: Metadata = {
  metadataBase: new URL("https://thetool.megahent.cv"),
  title: {
    default: "TheTool — Idea to App Pipeline",
    template: "%s — TheTool",
  },
  description:
    "Generate app ideas with AI + trends, create Stitch prompts, and export full documentation for AI coding tools.",
  alternates: { canonical: "/" },
  openGraph: {
    type: "website",
    siteName: "TheTool",
    url: "https://thetool.megahent.cv",
    title: "TheTool — Idea to App Pipeline",
    description:
      "Generate app ideas with AI + trends, create Stitch prompts, and export full documentation for AI coding tools.",
  },
  twitter: {
    card: "summary_large_image",
    title: "TheTool — Idea to App Pipeline",
    description:
      "Generate app ideas with AI + trends, create Stitch prompts, and export full documentation for AI coding tools.",
  },
  icons: { icon: "/icon.svg" },
  manifest: "/manifest.json",
};

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  // Per-request CSP nonce set in middleware (see src/middleware.ts). Next.js
  // adds it to framework scripts automatically; our inline scripts need it
  // explicitly so script-src can drop 'unsafe-inline'.
  const hdrs = headers();
  const nonce = hdrs.get("x-nonce") ?? undefined;
  // Middleware also records the pathname so auth routes render bare on the
  // very first HTML response (no app chrome flash before hydration/auth).
  const pathname = hdrs.get("x-pathname") ?? "";
  return (
    <html
      lang="en"
      className={`${sans.variable} ${mono.variable} ${editorial.variable}`}
      suppressHydrationWarning
    >
      <head>
        <link
          rel="preload"
          href="/fonts/material-symbols-outlined.woff2"
          as="font"
          type="font/woff2"
          crossOrigin="anonymous"
        />
        {/* Browsers hide the nonce content attribute, so React's dev hydration check sees "" and warns; suppress the attribute diff on these inline scripts. */}
        <script
          type="application/ld+json"
          nonce={nonce}
          suppressHydrationWarning
          dangerouslySetInnerHTML={{
            __html: JSON.stringify({
              "@context": "https://schema.org",
              "@type": "WebSite",
              name: "TheTool",
              url: "https://thetool.megahent.cv",
              description:
                "Generate app ideas with AI + trends, create Stitch prompts, and export full documentation for AI coding tools.",
            }),
          }}
        />
        <script
          nonce={nonce}
          suppressHydrationWarning
          dangerouslySetInnerHTML={{ __html: noFlashScript }}
        />
        <script
          nonce={nonce}
          suppressHydrationWarning
          dangerouslySetInnerHTML={{ __html: extNoiseScript }}
        />
      </head>
      <body className="flex min-h-dvh flex-col">
        <div className="mh-ambient" aria-hidden="true">
          <span className="mh-beam mh-beam-1" />
          <span className="mh-beam mh-beam-2" />
        </div>
        <HeaderSwitch initialPath={pathname}>{children}</HeaderSwitch>
      </body>
    </html>
  );
}
