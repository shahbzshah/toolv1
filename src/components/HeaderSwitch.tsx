"use client";

import type { ReactNode } from "react";
import { usePathname } from "next/navigation";
import AppHeader from "./AppHeader";
import Footer from "./Footer";
import Onboarding from "./Onboarding";
import ShortcutProvider from "./ShortcutProvider";
import { ToastViewport } from "@/components/ui/toast";
import { isBareAuthPath } from "@/lib/chrome";

function SkipLink() {
  return (
    <a
      href="#main"
      className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-4 focus:z-[200] focus:rounded-md focus:border focus:border-border focus:bg-card focus:px-4 focus:py-2 focus:text-sm focus:text-foreground focus:shadow-lg"
    >
      Skip to content
    </a>
  );
}

/**
 * Layout chrome gate.
 * - Auth routes (/login, /register, /forgot-password, /reset-password,
 *   /verify...) render children only: no header, sidebar, dock, footer,
 *   onboarding, shortcuts or toasts.
 * - /share also stays bare (no app chrome).
 * - Everywhere else gets the full AppHeader + Footer + overlays.
 *
 * initialPath comes from the middleware x-pathname header so the very first
 * server-rendered HTML already has no chrome on auth/share routes (no flash);
 * usePathname keeps client-side navigation correct afterwards.
 */
export default function HeaderSwitch({
  initialPath = "",
  children,
}: {
  initialPath?: string;
  children?: ReactNode;
}) {
  const pathname = usePathname();
  const path = pathname || initialPath;

  if (isBareAuthPath(path) || path.startsWith("/share")) {
    return <>{children}</>;
  }

  return (
    <>
      <SkipLink />
      <AppHeader>
        {/* lg:pb-24 clears the floating steps dock so the last row of a page
            stays reachable while the dock is showing. */}
        <main id="main" tabIndex={-1} className="flex-1 outline-none lg:pb-24">
          {children}
        </main>
        <Footer />
      </AppHeader>
      <Onboarding />
      <ToastViewport />
      <ShortcutProvider />
    </>
  );
}
