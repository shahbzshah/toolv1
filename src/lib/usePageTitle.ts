"use client";

import { useEffect } from "react";

const SUFFIX = "TheTool";

/**
 * Sets the document title for a client route. Pages that export `metadata`
 * (about, contact, methodology, privacy) don't need this; these app routes are
 * client components, so the title is applied after mount.
 *
 * No cleanup: restoring the previous title on unmount would race the next
 * route's title. Every page sets its own.
 */
export function usePageTitle(title: string | null | undefined) {
  useEffect(() => {
    if (!title) return;
    document.title = `${title} — ${SUFFIX}`;
  }, [title]);
}
