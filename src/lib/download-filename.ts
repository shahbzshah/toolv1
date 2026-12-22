/**
 * Safe Content-Disposition filename helpers.
 *
 * Download names are assembled from user-controlled text (project names,
 * idea titles, tool ids). Everything outside a conservative ASCII charset is
 * folded to "-", so quotes, CR/LF (header injection), path separators and
 * non-ASCII can never reach the header; length is capped. The client parses
 * the `filename="…"` form, so the header shape stays the same.
 */

export function safeFilename(input: string, fallback = "download"): string {
  const cleaned = String(input ?? "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "") // strip accents (é → e)
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^[-.]+/, "")
    .slice(0, 100)
    .replace(/[-.]+$/, "");
  return cleaned || fallback;
}

/** `attachment; filename="…"` with the name made header-safe. */
export function attachmentHeader(filename: string, fallback = "download"): string {
  return `attachment; filename="${safeFilename(filename, fallback)}"`;
}
