"use client";

import { useEffect, useState } from "react";
import { SlideOver } from "@/components/ui/modal";
import { toast } from "@/components/ui";

/**
 * "Add a link or idea" — the Idea Engine's manual-add box, living inside the
 * Ideas inbox now. Posts to the same endpoint the engine used; the item lands
 * at the top of the "Added by you" chip.
 */
export default function AddIdeaPanel({
  open,
  onClose,
  onAdded,
}: {
  open: boolean;
  onClose: () => void;
  onAdded?: () => void;
}) {
  const [idea, setIdea] = useState("");
  const [url, setUrl] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (open) setError("");
  }, [open]);

  async function add(e?: React.FormEvent) {
    e?.preventDefault();
    const i = idea.trim();
    const u = url.trim();
    if (!i && !u) {
      setError("Paste a link, write the idea — or both.");
      return;
    }
    if (saving) return;
    setSaving(true);
    setError("");
    try {
      const res = await fetch("/api/engine/items", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ idea: i, url: u }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        setError(data.error || "Couldn't add that right now.");
        return;
      }
      setIdea("");
      setUrl("");
      toast("Added to Ideas", "success");
      onAdded?.();
      onClose();
    } catch {
      setError("Couldn't reach the server — try again.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <SlideOver open={open} onClose={onClose} title="Add a link or idea">
      <form onSubmit={add} className="flex flex-col gap-4">
        <p className="text-sm leading-relaxed text-muted-foreground">
          Something you found yourself — a link, a product, or an idea in your own words. It
          lands at the top of the &ldquo;Added by you&rdquo; chip.
        </p>
        <label className="flex flex-col gap-1.5">
          <span className="label-caps text-muted-foreground">Link (optional)</span>
          <input
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder="https://…"
            inputMode="url"
            className="input-paper min-h-[40px] w-full text-xs"
          />
        </label>
        <label className="flex flex-col gap-1.5">
          <span className="label-caps text-muted-foreground">The idea</span>
          <textarea
            value={idea}
            onChange={(e) => setIdea(e.target.value)}
            rows={4}
            placeholder="One or two lines — who it's for and what it does."
            className="input-paper w-full resize-y p-3 text-sm"
          />
        </label>
        {error ? (
          <p role="alert" className="rounded-md border border-score-low/40 bg-score-low/10 px-3 py-2 text-sm text-score-low">
            {error}
          </p>
        ) : null}
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className="btn-ghost min-h-[40px] text-xs">
            Cancel
          </button>
          <button
            type="submit"
            disabled={saving || (!idea.trim() && !url.trim())}
            className="btn-primary min-h-[40px] text-xs disabled:opacity-40"
          >
            {saving ? "Adding…" : "Add to Ideas"}
          </button>
        </div>
      </form>
    </SlideOver>
  );
}
