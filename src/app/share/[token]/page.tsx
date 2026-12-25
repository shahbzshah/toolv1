import { notFound } from "next/navigation";
import Link from "next/link";
import type { Metadata } from "next";
import { prisma } from "@/lib/db";
import { DOC_KINDS, applicableKinds, toIdeaLike } from "@/lib/constants";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const KIND_META = new Map(DOC_KINDS.map((d) => [d.kind, d]));

/* ------------------------------------------------------------------ */
/* Minimal markdown renderer (headings, bold/italic, lists, code,      */
/* fenced code blocks). HTML-escaped first, so shared content can't    */
/* inject markup.                                                      */
/* ------------------------------------------------------------------ */

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function renderInline(s: string): string {
  let out = escapeHtml(s);
  out = out.replace(/`([^`]+)`/g, "<code>$1</code>");
  out = out.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  out = out.replace(/\*([^*]+)\*/g, "<em>$1</em>");
  // Links: URL is already HTML-escaped above; validate scheme to block
  // javascript: and data: URIs that survived escaping.
  out = out.replace(
    /\[([^\]]+)\]\((https?:[^)\s]+)\)/g,
    (m, text, url) => {
      if (!/^https?:\/\//i.test(url)) return text;
      return `<a href="${url}" target="_blank" rel="noopener noreferrer">${text}</a>`;
    }
  );
  return out;
}

function renderMarkdown(src: string): string {
  const lines = src.replace(/\r\n?/g, "\n").split("\n");
  const html: string[] = [];
  let inFence = false;
  let fence: string[] = [];
  let list: "ul" | "ol" | null = null;
  let paragraph: string[] = [];

  const flushParagraph = () => {
    if (paragraph.length) {
      html.push(`<p>${renderInline(paragraph.join(" "))}</p>`);
      paragraph = [];
    }
  };
  const closeList = () => {
    if (list) {
      html.push(`</${list}>`);
      list = null;
    }
  };

  for (const raw of lines) {
    const line = raw.trimEnd();
    if (line.trim().startsWith("```")) {
      if (inFence) {
        html.push(
          `<pre><code>${escapeHtml(fence.join("\n"))}</code></pre>`
        );
        fence = [];
        inFence = false;
      } else {
        flushParagraph();
        closeList();
        inFence = true;
      }
      continue;
    }
    if (inFence) {
      fence.push(line);
      continue;
    }
    const trimmed = line.trim();
    if (!trimmed) {
      flushParagraph();
      closeList();
      continue;
    }
    const h = trimmed.match(/^(#{1,4})\s+(.*)$/);
    if (h) {
      flushParagraph();
      closeList();
      const level = h[1].length;
      html.push(`<h${level + 1}>${renderInline(h[2])}</h${level + 1}>`);
      continue;
    }
    const bullet = trimmed.match(/^[-*]\s+(.*)$/);
    if (bullet) {
      flushParagraph();
      if (list !== "ul") {
        closeList();
        list = "ul";
        html.push("<ul>");
      }
      html.push(`<li>${renderInline(bullet[1])}</li>`);
      continue;
    }
    const numbered = trimmed.match(/^\d+[.)]\s+(.*)$/);
    if (numbered) {
      flushParagraph();
      if (list !== "ol") {
        closeList();
        list = "ol";
        html.push("<ol>");
      }
      html.push(`<li>${renderInline(numbered[1])}</li>`);
      continue;
    }
    paragraph.push(trimmed);
  }
  if (inFence) {
    html.push(`<pre><code>${escapeHtml(fence.join("\n"))}</code></pre>`);
  }
  flushParagraph();
  closeList();
  return html.join("\n");
}

/* ------------------------------------------------------------------ */

type ShareData = {
  projectName: string;
  idea: {
    title: string;
    pitch: string;
    features: string[];
    targetAudience: string;
    monetization: string | null;
  } | null;
  docs: { kind: string; title: string; label: string; content: string }[];
  applicableReady: number;
  applicableTotal: number;
};

async function loadShare(token: string): Promise<ShareData | null> {
  const record = await prisma.shareToken.findUnique({
    where: { token },
    include: {
      project: {
        select: {
          id: true,
          name: true,
          category: true,
          ideas: {
            where: { status: "approved" },
            orderBy: { updatedAt: "desc" },
            take: 1,
            select: {
              id: true,
              title: true,
              pitch: true,
              features: true,
              targetAudience: true,
              monetization: true,
            },
          },
        },
      },
    },
  });
  if (!record || !record.project) return null;
  if (record.expiresAt < new Date()) return null;

  // Audit trail: remember the last time the public link was opened.
  prisma.shareToken
    .update({ where: { id: record.id }, data: { lastViewedAt: new Date() } })
    .catch(() => {});

  const idea = record.project.ideas[0] ?? null;

  let docs: ShareData["docs"] = [];
  if (idea) {
    const rows = await prisma.document.findMany({
      where: { ideaId: idea.id },
      select: { kind: true, content: true },
    });
    const order = new Map(DOC_KINDS.map((d, i) => [d.kind, i]));
    docs = rows
      .sort(
        (a, b) =>
          (order.get(a.kind) ?? 999) - (order.get(b.kind) ?? 999)
      )
      .map((r) => ({
        kind: r.kind,
        title: KIND_META.get(r.kind)?.title ?? r.kind,
        label: KIND_META.get(r.kind)?.label ?? r.kind,
        content: r.content,
      }));
  }

  let features: string[] = [];
  if (idea?.features) {
    try {
      const parsed = JSON.parse(idea.features);
      if (Array.isArray(parsed)) {
        features = parsed.filter((f) => typeof f === "string");
      }
    } catch {
      features = [];
    }
  }

  const applicableSet = new Set(
    idea
      ? applicableKinds(
          toIdeaLike(
            { title: idea.title, pitch: idea.pitch, features: idea.features },
            { category: record.project.category }
          )
        ).map((d) => d.kind)
      : []
  );
  const applicableTotal = applicableSet.size;
  const applicableReady = docs.filter((d) => applicableSet.has(d.kind)).length;

  return {
    projectName: record.project.name,
    idea: idea
      ? {
          title: idea.title,
          pitch: idea.pitch,
          features,
          targetAudience: idea.targetAudience,
          monetization: idea.monetization,
        }
      : null,
    docs,
    applicableReady,
    applicableTotal,
  };
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ token: string }>;
}): Promise<Metadata> {
  const { token } = await params;
  const data = await loadShare(token);
  if (!data) return { title: "Shared idea — TheTool" };
  return {
    title: `${data.projectName} — TheTool`,
    description: `Shared dossier: ${data.docs.length} document${data.docs.length === 1 ? "" : "s"} from TheTool.`,
  };
}

export default async function SharePage({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  const { token } = await params;
  const data = await loadShare(token);
  if (!data) notFound();

  const { projectName, idea, docs, applicableReady, applicableTotal } = data;

  return (
    <div id="top" className="mx-auto max-w-[1200px] px-4 py-10 md:px-6 md:py-16">
      {/* Masthead */}
      <header className="mb-10 border-b border-border pb-8 text-center">
        <p className="label-caps mb-3 text-primary">Shared from TheTool</p>
        <h1 className="font-serif text-4xl tracking-tight text-foreground md:text-5xl">
          {projectName}
        </h1>
        <div className="mt-4 flex items-center justify-center gap-2">
          <span className="pill border border-border bg-muted text-muted-foreground">
            Public dossier, read-only
          </span>
          <span className="pill border border-border bg-muted text-muted-foreground">
            {docs.length} document{docs.length === 1 ? "" : "s"}
          </span>
        </div>
      </header>

      <div className="flex flex-col gap-8 lg:flex-row lg:items-start">
        <nav aria-label="Documents" className="print-hide shrink-0 lg:sticky lg:top-6 lg:w-[260px]">
          <div className="card-paper p-5">
            <p className="label-caps text-muted-foreground">On this page</p>
            <ul className="mt-3 space-y-1">
              <li>
                <a href="#idea" className="block rounded-md px-2 py-1.5 text-sm text-foreground/90 transition-colors hover:bg-muted hover:text-foreground">
                  The approved idea
                </a>
              </li>
              {docs.map((doc) => (
                <li key={doc.kind}>
                  <a href={`#doc-${doc.kind}`} className="block rounded-md px-2 py-1.5 text-sm text-foreground/90 transition-colors hover:bg-muted hover:text-foreground">
                    {doc.title}
                  </a>
                </li>
              ))}
            </ul>
          </div>
        </nav>
        <div className="min-w-0 flex-1">

      {/* Approved idea */}
      {idea ? (
        <section id="idea" className="card-elevated mb-8 scroll-mt-24 overflow-hidden">
          <div className="flex items-center justify-between gap-3 border-b border-border bg-card-elevated px-6 py-4 md:px-6">
            <p className="label-caps text-muted-foreground">
              The approved idea
            </p>
            <span className="pill border border-score-high/30 bg-score-high/10 text-score-high">
              <span className="h-1.5 w-1.5 rounded-full bg-score-high" />
              Approved
            </span>
          </div>
          <div className="p-6 md:p-8">
            <h2 className="mb-3 font-serif text-2xl text-foreground">
              {idea.title}
            </h2>
            <p className="text-[1.05rem] leading-relaxed text-foreground/90">
              {idea.pitch}
            </p>

            {idea.features.length > 0 && (
              <div className="mt-6">
                <p className="label-caps mb-2 text-muted-foreground">
                  Key features
                </p>
                <ul className="space-y-1.5 text-sm leading-relaxed text-foreground/90">
                  {idea.features.map((f, i) => (
                    <li key={i} className="flex items-start gap-2">
                      <span className="material-symbols mt-0.5 shrink-0 text-[16px] text-primary">
                        check
                      </span>
                      <span>{f}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            <div className="mt-6 grid gap-4 border-t border-border pt-5 sm:grid-cols-2">
              <div>
                <p className="label-caps mb-1.5 text-muted-foreground">
                  Target audience
                </p>
                <p className="text-sm leading-relaxed text-foreground/90">
                  {idea.targetAudience}
                </p>
              </div>
              {idea.monetization && (
                <div>
                  <p className="label-caps mb-1.5 text-muted-foreground">
                    Monetization
                  </p>
                  <p className="text-sm leading-relaxed text-foreground/90">
                    {idea.monetization}
                  </p>
                </div>
              )}
            </div>
          </div>
        </section>
      ) : (
        <section id="idea" className="card-paper mb-8 scroll-mt-24 overflow-hidden">
          <div className="border-b border-border bg-card-elevated px-6 py-4 md:px-6">
            <p className="label-caps text-muted-foreground">
              The approved idea
            </p>
          </div>
          <p className="p-6 text-center text-sm text-muted-foreground md:p-8">
            This project has no approved idea yet.
          </p>
        </section>
      )}

      {/* Documents */}
      <section className="mb-10">
        <div className="mb-4 flex items-end justify-between gap-3">
          <p className="label-caps text-muted-foreground">
            Generated documents ({docs.length})
          </p>
          {docs.length > 0 && (
            <p className="font-mono text-xs text-muted-foreground">
              {applicableReady} / {applicableTotal} required kinds
            </p>
          )}
        </div>
        {docs.length === 0 ? (
          <div className="card-paper p-8 text-center">
            <p className="text-sm text-muted-foreground">
              No documents have been generated for this idea yet.
            </p>
          </div>
        ) : (
          <div className="space-y-6">
            {docs.map((doc, i) => (
              <article key={doc.kind} id={`doc-${doc.kind}`} className="card-paper scroll-mt-24 overflow-hidden">
                <div className="flex items-center justify-between gap-3 border-b border-border bg-card-elevated px-6 py-4 md:px-6">
                  <p className="label-caps text-primary">{doc.label}</p>
                  <span className="pill border border-border bg-muted font-mono text-muted-foreground">
                    Doc {String(i + 1).padStart(2, "0")}
                  </span>
                </div>
                <div className="p-6 md:p-8">
                  <h3 className="mb-4 font-serif text-2xl text-foreground">
                    {doc.title}
                  </h3>
                  <div
                    className="share-doc-body"
                    dangerouslySetInnerHTML={{
                      __html: renderMarkdown(doc.content),
                    }}
                  />
                </div>
              </article>
            ))}
          </div>
        )}
      </section>
        </div>
      </div>

      {/* Footer */}
      <footer className="border-t border-border pt-8 text-center">
        <p className="text-sm text-muted-foreground">
          This page was generated with TheTool — from idea to full
          documentation in one pipeline.
        </p>
        <Link
          href="/"
          className="btn-primary print-hide mt-5"
        >
          Try it yourself
          <span className="material-symbols text-[18px]">arrow_forward</span>
        </Link>
      </footer>

      {/* Sticky back to top */}
      <a
        href="#top"
        className="print-hide fixed bottom-6 right-6 z-40 inline-flex min-h-[44px] items-center gap-1.5 rounded-full border border-border bg-card px-4 py-2 text-sm font-medium text-foreground shadow-lg transition-colors hover:border-primary hover:text-primary"
      >
        <span className="material-symbols text-[18px]">arrow_upward</span>
        Back to top
      </a>
    </div>
  );
}
