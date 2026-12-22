"use client";

import { useEffect, useRef } from "react";
import { renderMarkdown } from "@/lib/scout/markdown";
import type { SourceRef } from "@/lib/scout/types";

/**
 * Renders Scout markdown (chat bubbles, PRD stream) with working copy buttons.
 * When `sources` is passed, inline citation markers ([1], [2]…) become links
 * to the numbered web sources under the answer.
 */
export default function ScoutMarkdown({
  text,
  className = "",
  sources,
}: {
  text: string;
  className?: string;
  sources?: SourceRef[];
}) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const onClick = (e: MouseEvent) => {
      const btn = (e.target as HTMLElement).closest(".sc-copy-btn");
      if (!btn) return;
      const code = btn.closest("pre")?.querySelector("code");
      navigator.clipboard?.writeText(code ? (code as HTMLElement).innerText : "").catch(() => {});
    };
    el.addEventListener("click", onClick);
    return () => el.removeEventListener("click", onClick);
  }, []);

  // Wrap [n] markers in links after the markdown HTML lands. Handles grouped
  // markers like [1,2,8] — each number links to its own source. The walker
  // skips text inside anchors/code/pre so already-linked citations stay put.
  useEffect(() => {
    const el = ref.current;
    if (!el || !sources || sources.length === 0) return;
    const byId = new Map(sources.map((s) => [s.id, s]));
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    const nodes: Text[] = [];
    let current: Node | null;
    while ((current = walker.nextNode())) nodes.push(current as Text);
    const re = /\[(\d+(?:\s*,\s*\d+)*)\]/g;
    const citeLink = (n: number, label: string): Node => {
      const src = byId.get(n);
      if (!src) return document.createTextNode(label);
      const a = document.createElement("a");
      a.href = src.url;
      a.target = "_blank";
      a.rel = "noopener noreferrer";
      a.className = "sc-cite";
      a.title = src.title;
      a.textContent = label;
      return a;
    };
    for (const node of nodes) {
      const value = node.nodeValue || "";
      if (!re.test(value)) continue;
      re.lastIndex = 0;
      if (node.parentElement?.closest("a, code, pre")) continue;
      const frag = document.createDocumentFragment();
      let last = 0;
      let match: RegExpExecArray | null;
      let changed = false;
      while ((match = re.exec(value))) {
        const ids = match[1].split(",").map((s) => Number(s.trim())).filter((n) => Number.isFinite(n));
        if (!ids.some((n) => byId.has(n))) continue;
        if (match.index > last) {
          frag.appendChild(document.createTextNode(value.slice(last, match.index)));
        }
        frag.appendChild(document.createTextNode("["));
        ids.forEach((n, i) => {
          if (i > 0) frag.appendChild(document.createTextNode(", "));
          frag.appendChild(citeLink(n, String(n)));
        });
        frag.appendChild(document.createTextNode("]"));
        last = match.index + match[0].length;
        changed = true;
      }
      if (!changed) continue;
      if (last < value.length) {
        frag.appendChild(document.createTextNode(value.slice(last)));
      }
      node.parentNode?.replaceChild(frag, node);
    }
  }, [text, sources]);

  return (
    <div
      ref={ref}
      className={`sc-md ${className}`.trim()}
      dangerouslySetInnerHTML={{ __html: renderMarkdown(text) }}
    />
  );
}
