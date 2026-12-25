"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Button, Card } from "@/components/ui";
import { usePageTitle } from "@/lib/usePageTitle";
import { absorbLegacyNext, consumeLoginNext } from "@/lib/client-state";

export default function RegisterPage() {
  usePageTitle("Create account");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const errorRef = useRef<HTMLParagraphElement>(null);

  useEffect(() => {
    if (error) errorRef.current?.focus();
  }, [error]);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get("github") === "error") {
      setError(params.get("msg") || "GitHub sign-up did not complete — try again.");
    }
    absorbLegacyNext("/register");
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
            New account
          </span>
        </div>
        <h1 className="mt-5 font-serif text-2xl">Create your account</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Sign up with GitHub — your account and repo connection are set up in one step.
        </p>
        {error && (
          <p
            ref={errorRef}
            id="register-error"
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
          GitHub confirms who you are and lets TheTool create your project repo
          when you export. No password to remember or reset.
        </p>
        <p className="mt-4 text-center text-sm text-muted-foreground">
          Already have an account?{" "}
          <Link href="/login" className="font-medium text-primary hover:underline">
            Sign in
          </Link>
        </p>
        <p className="mt-6 border-t border-border pt-4 text-center text-xs text-muted-foreground">
          Your data is owner-scoped — you only see your own projects.
        </p>
      </Card>
    </div>
  );
}
