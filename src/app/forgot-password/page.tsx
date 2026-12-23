"use client";

import { useState } from "react";
import Link from "next/link";
import { Button, Card } from "@/components/ui";
import { usePageTitle } from "@/lib/usePageTitle";

export default function ForgotPasswordPage() {
  usePageTitle("Forgot password");
  const [email, setEmail] = useState("");
  const [sent, setSent] = useState(false);
  const [sending, setSending] = useState(false);

  async function submit() {
    if (!email.trim()) return;
    setSending(true);
    try {
      await fetch("/api/auth/forgot-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: email.trim() }),
      });
    } catch {
      // ignore — always show the confirmation
    } finally {
      setSent(true);
      setSending(false);
    }
  }

  return (
    <div className="mx-auto flex min-h-dvh max-w-md flex-col items-center justify-center px-4 py-8">
      <div className="mb-6 text-center">
        <p className="font-serif text-3xl font-medium tracking-tight text-foreground">
          TheTool
        </p>
        <p className="mt-1 text-sm text-muted-foreground">
          Turn a Play Store keyword into a finished build pack.
        </p>
      </div>
      <Card className="w-full space-y-4">
        <div className="flex items-start justify-between gap-3 border-b border-border pb-5">
          <div className="flex h-11 w-11 items-center justify-center rounded-md border border-primary-hover bg-primary text-primary-foreground">
            <span className="material-symbols text-[24px]">lock_reset</span>
          </div>
          <span className="pill border border-border bg-muted text-muted-foreground">
            Password reset
          </span>
        </div>
        <h1 className="font-serif text-xl font-semibold">Forgot password</h1>
        {sent ? (
          <div className="space-y-4" role="status">
            <p className="flex items-start gap-2 text-sm text-muted-foreground">
              <span className="material-symbols mt-0.5 shrink-0 text-[18px] text-score-high">
                check_circle
              </span>
              If an account exists for that email, a reset link is on its way.
              Check your inbox (and spam).
            </p>
            <Link href="/login" className="btn-secondary inline-block w-full text-center">
              Back to login
            </Link>
          </div>
        ) : (
          <>
            <p className="text-sm text-muted-foreground">
              Enter your account email and we&apos;ll send you a reset link.
            </p>
            <div>
              <label
                htmlFor="forgot-email"
                className="label-caps mb-1.5 block text-muted-foreground"
              >
                Email
              </label>
              <input
                id="forgot-email"
                type="email"
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@example.com"
                className="input-paper min-h-[44px] w-full"
                onKeyDown={(e) => e.key === "Enter" && submit()}
              />
            </div>
            <Button
              onClick={submit}
              loading={sending}
              disabled={!email.trim()}
              className="min-h-[44px] w-full"
            >
              Send reset link
            </Button>
            <Link
              href="/login"
              className="block text-center text-sm text-muted-foreground hover:text-foreground"
            >
              Back to login
            </Link>
          </>
        )}
        <p className="mt-6 border-t border-border pt-4 text-center text-xs text-muted-foreground">
          Your data is owner-scoped — you only see your own projects.
        </p>
      </Card>
    </div>
  );
}
