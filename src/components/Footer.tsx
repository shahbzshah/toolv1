import Link from "next/link";
import EnvBadge from "@/components/EnvBadge";

/** Shared footer: trust links. Rendered in the root layout so it appears
 *  on every page, including the public share page. */
export default function Footer() {
  return (
    <footer className="print-hide border-t border-border bg-card-elevated">
      <div className="mx-auto flex w-full max-w-[1580px] flex-wrap items-center gap-x-6 gap-y-2 px-4 pb-4 pt-4 text-sm md:px-6 lg:pb-24">
        <nav aria-label="About this app" className="flex flex-wrap items-center gap-x-5 gap-y-2">
          <Link href="/about" className="text-muted-foreground transition-colors hover:text-foreground">
            About
          </Link>
          <Link href="/methodology" className="text-muted-foreground transition-colors hover:text-foreground">
            Methodology
          </Link>
          <Link href="/privacy" className="text-muted-foreground transition-colors hover:text-foreground">
            Privacy
          </Link>
          <Link href="/contact" className="text-muted-foreground transition-colors hover:text-foreground">
            Contact
          </Link>
        </nav>
        {/* Which host/environment this tab is actually on (prod vs preview vs local). */}
        <EnvBadge />
      </div>
    </footer>
  );
}
