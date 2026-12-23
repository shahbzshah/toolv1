/**
 * Tiny markdown → HTML renderer for Scout chat bubbles and PRD streams.
 * Ported from the crawler UI's md(): headings, lists, tables, quotes, code
 * fences with a copy button, inline code/bold/italic/links. Client-safe.
 */

export const escHtml = (s: unknown): string =>
  String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c] as string);

const copyIcon = '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="8" y="8" width="12" height="12" rx="2"/><path d="M4 16V6a2 2 0 0 1 2-2h10"/></svg>';

export function renderMarkdown(src: string): string {
  const blocks: string[] = [];
  const inl: string[] = [];
  let s = escHtml(String(src || ""));
  s = s.replace(/```(\w*)\n?([\s\S]*?)```/g, (_m, _lang, code: string) => {
    blocks.push(code.replace(/\n$/, ""));
    return `\u0000CB${blocks.length - 1}\u0000`;
  });
  s = s.replace(/`([^`\n]+)`/g, (_m, c: string) => {
    inl.push(c);
    return `\u0000IL${inl.length - 1}\u0000`;
  });
  const inline = (t: string): string =>
    t
      .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
      .replace(/(^|[^*])\*([^*\n]+)\*/g, "$1<em>$2</em>")
      .replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>')
      .replace(/\u0000IL(\d+)\u0000/g, (_m, n: string) => `<code>${inl[Number(n)]}</code>`);
  const listItemRe = /^\s*(?:[-*+]|\d+[.)])\s+/;
  const isSpecial = (l: string): boolean =>
    /^(#{1,4} |---+\s*$|\|.*\|\s*$|&gt; |\u0000CB\d+\u0000$)/.test(l) || listItemRe.test(l);
  const lines = s.split("\n");
  const out: string[] = [];
  let i = 0;
  while (i < lines.length) {
    const l = lines[i];
    const cb = l.match(/^\u0000CB(\d+)\u0000\s*$/);
    if (cb) {
      out.push(`<pre><button class="sc-copy-btn" type="button">${copyIcon}copy</button><code>${blocks[Number(cb[1])]}</code></pre>`);
      i += 1;
      continue;
    }
    if (/^#{1,4} /.test(l)) {
      const lvl = (l.match(/^#+/) as RegExpMatchArray)[0].length;
      out.push(`<h${lvl}>${inline(l.replace(/^#+ /, ""))}</h${lvl}>`);
      i += 1;
      continue;
    }
    if (/^---+\s*$/.test(l)) {
      out.push("<hr>");
      i += 1;
      continue;
    }
    if (/^\|.*\|\s*$/.test(l)) {
      const rows: string[] = [];
      while (i < lines.length && /^\|.*\|\s*$/.test(lines[i])) {
        rows.push(lines[i].trim());
        i += 1;
      }
      const cells = (r: string): string[] =>
        r
          .replace(/^\||\|$/g, "")
          .split("|")
          .map((c) => c.trim());
      const hasSep = rows[1] && /^[\s:|-]+$/.test(rows[1]) && rows[1].includes("-");
      let html =
        "<table><thead><tr>" + cells(rows[0]).map((h) => `<th>${inline(h)}</th>`).join("") + "</tr></thead><tbody>";
      for (const r of rows.slice(hasSep ? 2 : 1)) {
        html += "<tr>" + cells(r).map((c) => `<td>${inline(c)}</td>`).join("") + "</tr>";
      }
      out.push(`${html}</tbody></table>`);
      continue;
    }
    if (/^&gt; /.test(l)) {
      const buf: string[] = [];
      while (i < lines.length && /^&gt; /.test(lines[i])) {
        buf.push(lines[i].replace(/^&gt; /, ""));
        i += 1;
      }
      out.push(`<blockquote>${inline(buf.join(" "))}</blockquote>`);
      continue;
    }
    if (/^\s*[-*+]\s+/.test(l)) {
      const items: string[] = [];
      while (i < lines.length) {
        const m = lines[i].match(/^\s*[-*+]\s+(.*)$/);
        if (!m) break;
        items.push(m[1]);
        i += 1;
        // Indented wrapped continuation lines belong to the current item —
        // without this a wrapped bullet split the list.
        while (i < lines.length && /^\s+\S/.test(lines[i]) && !listItemRe.test(lines[i])) {
          items[items.length - 1] += " " + lines[i].trim();
          i += 1;
        }
      }
      out.push(`<ul>${items.map((t) => `<li>${inline(t)}</li>`).join("")}</ul>`);
      continue;
    }
    if (/^\s*\d+[.)]\s+/.test(l)) {
      const items: string[] = [];
      const startNum = Number((l.match(/^\s*(\d+)/) as RegExpMatchArray)[1]) || 1;
      while (i < lines.length) {
        const m = lines[i].match(/^\s*\d+[.)]\s+(.*)$/);
        if (!m) break;
        items.push(m[1]);
        i += 1;
        // Same wrapping fix for numbered lists: an indented continuation
        // line (e.g. the wrapped rest of a founder question) stays inside
        // its item instead of splitting the <ol> so the next item restarts
        // at "1.".
        while (i < lines.length && /^\s+\S/.test(lines[i]) && !listItemRe.test(lines[i])) {
          items[items.length - 1] += " " + lines[i].trim();
          i += 1;
        }
      }
      out.push(
        `<ol${startNum !== 1 ? ` start="${startNum}"` : ""}>${items
          .map((t) => `<li>${inline(t)}</li>`)
          .join("")}</ol>`
      );
      continue;
    }
    if (!l.trim()) {
      i += 1;
      continue;
    }
    const buf: string[] = [];
    while (i < lines.length && lines[i].trim() && !isSpecial(lines[i])) {
      buf.push(lines[i]);
      i += 1;
    }
    out.push(`<p>${buf.map((x) => inline(x.trim())).join("<br>")}</p>`);
  }
  return out.join("\n");
}
