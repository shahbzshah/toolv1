"use client";

import { useEffect, useRef, useState } from "react";
import { useSearchParams, useRouter } from "next/navigation";
import Link from "next/link";
import { Button, Card } from "@/components/ui";
import { usePageTitle } from "@/lib/usePageTitle";

export default function ResetPasswordPage() {
  const params = useSearchParams();
  const router = useRouter();
  usePageTitle("Reset password");
  const token = params.get("token") ?? "";
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);
  const [status, setStatus] = useState("");
  const [saving, setSaving] = useState(false);
  const [done, setDone] = useState(false);
  const statusRef = useRef<HTMLParagraphElement>(null);

  useEffect(() => {
    if (status) statusRef.current?.focus();
  }, [status]);

  async function submit() {
    if (password.length < 10) {
      setStatus("Password must be at least 10 characters.");
      return;
    }
    if (password !== confirm) {
      setStatus("Passwords don't match.");
      return;
    }
    setSaving(true);
    setStatus("");
    try {
      const r = await fetch("/api/auth/reset-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token, newPassword: password }),
      });
      const d = await r.json();
      if (d.ok) {
        setDone(true);
      } else {
        setStatus(d.error || "Reset failed.");
      }
    } catch {
      setStatus("Reset failed — try again.");
    } finally {
      setSaving(false);
    }
  }

  if (!token) {
    return (
      <div className="mx-auto flex min-h-[60vh] max-w-md flex-col items-center justify-center px-4 py-8">
        <div className="mb-6 text-center">
          <p className="font-serif text-3xl font-medium tracking-tight text-foreground">
            TheTool
          </p>
          <p className="mt-1 text-sm text-muted-foreground">
            Turn a Play Store keyword into a finished build pack.
          </p>
        </div>
        <Card className="w-full space-y-4 text-center">
          <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-md border border-primary-hover bg-primary text-primary-foreground">
            <span className="material-symbols text-[24px]">link_off</span>
          </div>
          <h1 className="font-serif text-xl font-semibold">Invalid link</h1>
          <p className="text-sm text-muted-foreground">
            This password reset link is missing its token.
          </p>
          <Link href="/login" className="btn-primary inline-flex">
            Back to login
          </Link>
        <p className="mt-6 border-t border-border pt-4 text-center text-xs text-muted-foreground">
          Your data is owner-scoped — you only see your own projects.
        </p>
        </Card>
      </div>
    );
  }

  return (
    <div className="mx-auto flex min-h-[60vh] max-w-md flex-col items-center justify-center px-4 py-8">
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
        <h1 className="font-serif text-xl font-semibold">Set a new password</h1>
        {done ? (
          <div className="space-y-4 text-center">
            <p className="flex items-start justify-center gap-2 text-sm text-muted-foreground">
              <span className="material-symbols mt-0.5 shrink-0 text-[18px] text-score-high">
                check_circle
              </span>
              Your password has been reset.
            </p>
            <button onClick={() => router.push("/login")} className="btn-primary w-full">
              Go to login
            </button>
          </div>
        ) : (
          <>
            <div>
              <label
                htmlFor="reset-password"
                className="label-caps mb-1.5 block text-muted-foreground"
              >
                New password
              </label>
              <div className="relative">
                <input
                  id="reset-password"
                  type={showPassword ? "text" : "password"}
                  autoComplete="new-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="New password (min 10 characters)"
                  aria-invalid={status ? true : undefined}
                  aria-describedby={status ? "reset-hint reset-error" : "reset-hint"}
                  className="input-paper min-h-[44px] w-full pr-11"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((v) => !v)}
                  aria-label={showPassword ? "Hide password" : "Show password"}
                  className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1 text-muted-foreground hover:text-foreground"
                >
                  <span className="material-symbols text-[20px]">
                    {showPassword ? "visibility_off" : "visibility"}
                  </span>
                </button>
              </div>
            </div>
            <p id="reset-hint" className="text-xs text-muted-foreground">
              At least 10 characters.
            </p>
            <div>
              <label
                htmlFor="reset-confirm"
                className="label-caps mb-1.5 block text-muted-foreground"
              >
                Confirm password
              </label>
              <div className="relative">
                <input
                  id="reset-confirm"
                  type={showConfirm ? "text" : "password"}
                  autoComplete="new-password"
                  value={confirm}
                  onChange={(e) => setConfirm(e.target.value)}
                  placeholder="Confirm new password"
                  aria-invalid={status ? true : undefined}
                  aria-describedby={status ? "reset-error" : undefined}
                  className="input-paper min-h-[44px] w-full pr-11"
                />
                <button
                  type="button"
                  onClick={() => setShowConfirm((v) => !v)}
                  aria-label={showConfirm ? "Hide password" : "Show password"}
                  className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1 text-muted-foreground hover:text-foreground"
                >
                  <span className="material-symbols text-[20px]">
                    {showConfirm ? "visibility_off" : "visibility"}
                  </span>
                </button>
              </div>
            </div>
            <Button
              onClick={submit}
              loading={saving}
              className="min-h-[44px] w-full"
            >
              Reset password
            </Button>
            {status && (
              <p
                ref={statusRef}
                id="reset-error"
                role="alert"
                tabIndex={-1}
                className="flex items-start gap-2 text-sm text-destructive"
              >
                <span className="material-symbols mt-0.5 shrink-0 text-[18px]">error</span>
                {status}
              </p>
            )}
          </>
        )}
        <p className="mt-6 border-t border-border pt-4 text-center text-xs text-muted-foreground">
          Your data is owner-scoped — you only see your own projects.
        </p>
      </Card>
    </div>
  );
}
