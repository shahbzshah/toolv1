import Link from "next/link";
import Card from "@/components/ui/card";

export const metadata = {
  title: "Methodology — Ideas App",
  description: "How Ideas App scores opportunities, estimates revenue, and generates documents.",
};

export default function MethodologyPage() {
  return (
    <div className="mx-auto w-full max-w-3xl px-4 py-8 md:px-6 md:py-12">
      <Link href="/" className="text-sm text-muted-foreground transition-colors hover:text-primary">
        ← Back to Home
      </Link>
      <h1 className="mt-4 font-serif text-3xl font-semibold text-foreground md:text-4xl">
        Methodology
      </h1>
      <p className="mt-2 text-base leading-relaxed text-muted-foreground">
        How the numbers are made, what the AI does, and what the documents
        are built from. Nothing here is a guess — every figure has a stated
        formula.
      </p>

      <div className="mt-8 flex flex-col gap-4">
        <Card label="How scoring works">
          <p className="text-sm leading-relaxed text-foreground">
            Every opportunity scores 0–100 from three inputs: its user rating,
            its installs, and the <strong>competition gap</strong> — how thin
            the competition is for what the app does. The gap is weighted with
            gap², so a hidden gem (a decent rating, few installs, thin
            competition) outranks a giant. 71 and above is a High Opportunity,
            41–70 a Medium Score, below 41 a Low Score.
          </p>
        </Card>
        <Card label="How Est. revenue is computed">
          <p className="text-sm leading-relaxed text-foreground">
            Paid price × minimum installs — lifetime gross from paid downloads
            only. It assumes every install paid, so the figure is lower:
            Google takes roughly a 30% cut, and refunds and free installs are
            ignored. It is <strong>never a monthly figure</strong> and never
            net revenue. Free apps show “$0 from paid downloads” because
            in-app purchase revenue is unknown.
          </p>
        </Card>
        <Card label="How AI is used">
          <ul className="list-disc space-y-1.5 pl-5 text-sm leading-relaxed text-foreground">
            <li>Refine: the chat sharpens the idea; anything agreed is written back into the specification.</li>
            <li>Design: AI checks feature coverage against the Stitch screens and reviews the design.</li>
            <li>Docs: AI writes each document from the idea, the designs, and the locked stack and decisions.</li>
            <li>Default provider is MegahAI (model defaults to auto; set auto:code or another model in Settings). Users can bring their own OpenAI-compatible key in Settings. Quota: 200 AI calls per user per 24 hours on the shared key, with a global daily ceiling on shared usage.</li>
          </ul>
        </Card>
        <Card label="How docs are generated">
          <p className="text-sm leading-relaxed text-foreground">
            19 document kinds. The locked tech stack and the seven locked
            technical decisions are injected into every doc prompt as a
            mandatory block. Only the newest Stitch export batch is used,
            capped at 32,000 characters of upload text and 4,000 visible
            characters per screen — older versions are ignored. A
            deterministic consistency audit then flags any doc that disagrees
            with the lock or with the other docs.
          </p>
        </Card>
        <Card label="How exports work">
          <p className="text-sm leading-relaxed text-foreground">
            The zip download and the GitHub push use the same pack builder, so
            the two are always identical: all documents, the designs,{" "}
            <code className="rounded bg-muted px-1 font-mono text-[0.85em]">.env.example</code>,{" "}
            <code className="rounded bg-muted px-1 font-mono text-[0.85em]">.gitignore</code>, and
            a vendored agent-skills bundle. The GitHub push creates the repo
            if needed and pushes the pack as one commit.
          </p>
        </Card>
      </div>

      <p className="mt-8 font-mono text-[11px] uppercase tracking-[0.08em] text-muted-foreground">
        Last updated 28 November 2026
      </p>
    </div>
  );
}
