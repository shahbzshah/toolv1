-- Shared upload blobs: a duplicated project no longer copies Upload.content
-- bytes. The duplicate's Upload row keeps `content = NULL` and points
-- `contentRef` at the original upload, which owns the single stored copy.
-- Reads resolve the reference through lib/upload-content.ts.
-- Additive only; existing rows keep their own content and a NULL ref.

ALTER TABLE "Upload" ADD COLUMN IF NOT EXISTS "contentRef" TEXT;
