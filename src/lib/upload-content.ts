import { prisma } from "@/lib/db";

/**
 * Shared upload blobs.
 *
 * Duplicating a project used to copy every Upload row's `content` (up to 2M
 * chars of HTML per screen), doubling stored bytes for an identical design.
 * Now a duplicate's rows keep `content = null` and a `contentRef` pointing at
 * the original upload, which owns the single stored copy.
 *
 * Call resolveUploadContents() on upload rows before reading `.content`
 * whenever a duplicated project may be involved. Rows that own their content
 * pass through untouched; the lookup is one batched query and only runs when
 * a reference actually needs resolving (duplicates and their children always
 * point straight at the root holder, so one hop is enough).
 */

export interface UploadContentRow {
  content?: string | null;
  contentRef?: string | null;
}

function needsResolve(
  u: UploadContentRow
): u is UploadContentRow & { contentRef: string } {
  return (
    (u.content == null || u.content === "") &&
    typeof u.contentRef === "string" &&
    u.contentRef.length > 0
  );
}

export async function resolveUploadContents<T extends UploadContentRow>(
  uploads: T[]
): Promise<T[]> {
  const refs = new Set<string>();
  for (const u of uploads) {
    if (needsResolve(u)) refs.add(u.contentRef);
  }
  if (refs.size === 0) return uploads;
  const donors = await prisma.upload.findMany({
    where: { id: { in: [...refs] } },
    select: { id: true, content: true },
  });
  const byId = new Map(donors.map((d) => [d.id, d.content]));
  return uploads.map((u) => {
    if (!needsResolve(u)) return u;
    const content = byId.get(u.contentRef);
    return content != null ? ({ ...u, content } as T) : u;
  });
}
