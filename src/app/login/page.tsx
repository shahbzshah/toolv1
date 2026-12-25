"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Button, Card } from "@/components/ui";
import { usePageTitle } from "@/lib/usePageTitle";
import { absorbLegacyNext, consumeLoginNext } from "@/lib/client-state";

export default function LoginPage() {
  usePageTitle("Sign in");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const errorRef = useRef<HTMLParagraphElement>(null);

  useEffect(() => {
    if (error) errorRef.current?.focus();
  }, [error]);

  useEffect(() => {
    // Capture an OAuth error from the callback before cleaning the URL.
    const params = new URLSearchParams(window.location.search);
    if (params.get("github") === "error") {
      setError(params.get("msg") || "GitHub sign-in did not complete — try again.");
    }
    // Legacy /loginnext=... links: move the target into sessionStorage and
    // clean the address bar. New redirects go straight to /login.
    absorbLegacyNext("/login");
  }, []);

  function continueWithGitHub() {
    if (busy) return;
    setError("");
    setBusy(true);
    const savedTarget = consumeLoginNext();
    const next =
      savedTarget && !/^\/(?:login|register)(?:[/?#]|$)/.test(savedTarget)
        ? savedTarget
        : "/";
    window.location.href = `/api/github/auth?mode=login&returnTo=${encodeURIComponent(next)}`;
  }

  return (
    <div className="mx-auto flex min-h-dvh w-full max-w-[420px] flex-col justify-center px-4 py-8">
      <div className="mb-6 text-center">
        <p className="font-serif text-3xl font-medium tracking-tight text-foreground">
          TheTool
        </p>
        <p className="mt-1 text-sm text-muted-foreground">
          Turn a Play Store keyword into a finished build pack.
        </p>
      </div>
      <Card>
        <div className="flex items-start justify-between gap-3 border-b border-border pb-5">
          <div className="flex h-11 w-11 items-center justify-center rounded-md border border-primary-hover bg-primary text-primary-foreground">
            <span className="material-symbols text-[24px]">radar</span>
          </div>
          <span className="pill border border-border bg-muted text-muted-foreground">
            Secure access
          </span>
        </div>
        <h1 className="mt-5 font-serif text-2xl">Welcome back</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Sign in with GitHub to open your projects.
        </p>
        {error && (
          <p
            ref={errorRef}
            id="login-error"
            role="alert"
            tabIndex={-1}
            className="mt-4 flex items-start gap-2 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive"
          >
            <span className="material-symbols mt-0.5 shrink-0 text-[18px]">error</span>
            {error}
          </p>
        )}
        <Button
          type="button"
          loading={busy}
          onClick={continueWithGitHub}
          className="mt-6 w-full"
        >
          <span className="material-symbols text-[20px]">code</span>
          Continue with GitHub
        </Button>
        <p className="mt-4 text-xs leading-relaxed text-muted-foreground">
          One GitHub sign-in covers both login and repo export. We ask for your
          public profile, email and repo access so exporting creates your repo
          without another prompt.
        </p>
        <p className="mt-4 text-center text-sm text-muted-foreground">
          No account?{" "}
          <Link href="/register" className="font-medium text-primary hover:underline">
            Create one with GitHub
          </Link>
        </p>
        <p className="mt-6 border-t border-border pt-4 text-center text-xs text-muted-foreground">
          Your data is owner-scoped — you only see your own projects.
        </p>
      </Card>
    </div>
  );
}
