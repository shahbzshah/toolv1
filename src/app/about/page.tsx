import Link from "next/link";
import Card from "@/components/ui/card";

export const metadata = {
  title: "About — Ideas App",
  description: "What Ideas App is, who it is for, and what data it analyzes.",
};

export default function AboutPage() {
  return (
    <div className="mx-auto w-full max-w-3xl px-4 py-8 md:px-6 md:py-12">
      <Link href="/" className="text-sm text-muted-foreground transition-colors hover:text-primary">
        ← Back to Home
      </Link>
      <h1 className="mt-4 font-serif text-3xl font-semibold text-foreground md:text-4xl">
        About Ideas App
      </h1>
      <p className="mt-2 text-base leading-relaxed text-muted-foreground">
        Ideas App turns a Play Store keyword into a finished build pack an AI
        coding tool can build from.
      </p>

      <div className="mt-8 flex flex-col gap-4">
        <Card label="What it is">
          <p className="text-sm leading-relaxed text-foreground">
            Scan Play Store apps and rank the underrated ones, sharpen the
            pick into an idea by chatting with AI, design it in Google Stitch,
            generate up to 19 specification documents from the idea and the designs,
            and export the whole pack as a zip — or push it straight to GitHub
            as a repository. The pipeline is Ideas → Refine → Design → Docs →
            Export, and each stage unlocks from the one before it.
          </p>
        </Card>
        <Card label="Who it is for">
          <p className="text-sm leading-relaxed text-foreground">
            Independent builders who want to find a gap in the Play Store
            and go from that gap to a buildable specification without writing
            the paperwork by hand. One account, one pipeline; every account
            only ever sees its own projects.
          </p>
        </Card>
        <Card label="What data is analyzed">
          <ul className="list-disc space-y-1.5 pl-5 text-sm leading-relaxed text-foreground">
            <li>Public Play Store listings: ratings, installs, reviews, prices, categories.</li>
            <li>Trending public discussions (Hacker News) in Idea Radar.</li>
            <li>Things you bring yourself: an uploaded image or video, a pasted link, or a typed idea.</li>
            <li>Your own words in the Refine chat, which shape the idea specification.</li>
          </ul>
        </Card>
        <Card label="Video uploads are privacy-safe">
          <p className="text-sm leading-relaxed text-foreground">
            Frames are pulled out of a video on your phone; the full video is
            never uploaded. Only the frames the AI needs to understand the
            idea leave your device.
          </p>
        </Card>
        <Card label="Contact">
          <p className="text-sm leading-relaxed text-foreground">
            Ideas App is a personal project by Megah (shahbzshah on GitHub).
            Questions and bug reports go through the{" "}
            <Link href="/contact" className="text-primary underline decoration-primary/40 underline-offset-2 hover:decoration-primary">
              contact page
            </Link>
            .
          </p>
        </Card>
      </div>

      <p className="mt-8 font-mono text-[11px] uppercase tracking-[0.08em] text-muted-foreground">
        Last updated 28 November 2026
      </p>
    </div>
  );
}
