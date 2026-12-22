import Link from "next/link";
import Card from "@/components/ui/card";

export const metadata = {
  title: "Contact — Ideas App",
  description: "How to reach the maker of Ideas App.",
};

export default function ContactPage() {
  return (
    <div className="mx-auto w-full max-w-3xl px-4 py-8 md:px-6 md:py-12">
      <Link href="/" className="text-sm text-muted-foreground transition-colors hover:text-primary">
        ← Back to Home
      </Link>
      <h1 className="mt-4 font-serif text-3xl font-semibold text-foreground md:text-4xl">
        Contact
      </h1>
      <p className="mt-2 text-base leading-relaxed text-muted-foreground">
        Ideas App is a personal project by Megah. There is no support desk —
        the fastest way to reach him is GitHub.
      </p>

      <div className="mt-8 flex flex-col gap-4">
        <Card label="GitHub">
          <ul className="space-y-2 text-sm leading-relaxed text-foreground">
            <li>
              Profile:{" "}
              <a
                href="https://github.com/shahbzshah"
                target="_blank"
                rel="noreferrer"
                className="text-primary underline decoration-primary/40 underline-offset-2 hover:decoration-primary"
              >
                github.com/shahbzshah
              </a>
            </li>
            <li>
              This app&apos;s repo:{" "}
              <a
                href="https://github.com/shahbzshah/The-Tool"
                target="_blank"
                rel="noreferrer"
                className="text-primary underline decoration-primary/40 underline-offset-2 hover:decoration-primary"
              >
                github.com/shahbzshah/The-Tool
              </a>
            </li>
            <li className="text-muted-foreground">
              Bug reports and feature requests go to the repo&apos;s Issues.
            </li>
          </ul>
        </Card>
        <Card label="About the app">
          <p className="text-sm leading-relaxed text-foreground">
            How the app works is written up in the{" "}
            <Link href="/about" className="text-primary underline decoration-primary/40 underline-offset-2 hover:decoration-primary">
              About page
            </Link>{" "}
            and the{" "}
            <Link href="/methodology" className="text-primary underline decoration-primary/40 underline-offset-2 hover:decoration-primary">
              Methodology page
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
