import Link from "next/link";
import Card from "@/components/ui/card";

export const metadata = {
  title: "Privacy — Ideas App",
  description: "How Ideas App handles your data.",
};

export default function PrivacyPage() {
  return (
    <div className="mx-auto w-full max-w-3xl px-4 py-8 md:px-6 md:py-12">
      <Link href="/" className="text-sm text-muted-foreground transition-colors hover:text-primary">
        ← Back to Home
      </Link>
      <h1 className="mt-4 font-serif text-3xl font-semibold text-foreground md:text-4xl">
        Privacy
      </h1>
      <p className="mt-2 text-base leading-relaxed text-muted-foreground">
        Short version: your projects are yours. The app never sells data, and
        one account can never see another account&apos;s work.
      </p>

      <div className="mt-8 flex flex-col gap-4">
        <Card label="Owner-scoped data">
          <p className="text-sm leading-relaxed text-foreground">
            Every idea, project, document, design upload and export belongs to
            the account that created it. API routes check ownership on every
            request — a signed-in account that asks for someone else&apos;s idea
            gets “not found”, not the data.
          </p>
        </Card>
        <Card label="What is stored">
          <ul className="list-disc space-y-1.5 pl-5 text-sm leading-relaxed text-foreground">
            <li>Your email and a hashed password (passwords are never stored in readable form).</li>
            <li>Your scans, opportunities, ideas, chats, documents and design uploads.</li>
            <li>Settings you save (API keys, the AI model, the GitHub token) — encrypted in the database with AES-256-GCM and never shown back.</li>
          </ul>
        </Card>
        <Card label="Video uploads">
          <p className="text-sm leading-relaxed text-foreground">
            Frames are pulled out of a video on your phone; the full video is
            never uploaded. Only the frames needed to understand the idea
            leave your device.
          </p>
        </Card>
        <Card label="Sessions and sign-in">
          <p className="text-sm leading-relaxed text-foreground">
            Sign-in uses a JWT session cookie. Signing out clears it. If a
            session expires while you work, the app sends you back to the
            login page.
          </p>
        </Card>
        <Card label="Deleting things">
          <p className="text-sm leading-relaxed text-foreground">
            Delete a project from its card in Projects and everything in it —
            ideas, documents, uploads — goes with it. Deleting an opportunity
            or an AI analysis removes that item only.
          </p>
        </Card>
        <Card label="Questions">
          <p className="text-sm leading-relaxed text-foreground">
            Anything else, use the{" "}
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
