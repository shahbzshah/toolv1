"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { Button, Card } from "@/components/ui";
import EarthBackdrop from "@/components/EarthBackdrop";
import { usePageTitle } from "@/lib/usePageTitle";
import { absorbLegacyNext, consumeLoginNext } from "@/lib/client-state";
import { validatePassword } from "@/lib/password-policy";

export default function RegisterPage() {
  const router = useRouter();
  usePageTitle("Create account");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [githubBusy, setGithubBusy] = useState(false);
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

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const policyError = validatePassword(password, { email, name });
    if (policyError) {
      setError(policyError);
      return;
    }
    setError("");
    setBusy(true);
    try {
      const res = await fetch("/api/auth/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, password, name }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error ?? "Registration failed.");
        return;
      }
      if (data.message && !data.user) {
        setError(data.message);
        return;
      }
      const savedTarget = consumeLoginNext();
      router.push(savedTarget && savedTarget !== "/register" ? savedTarget : "/");
      router.refresh();
    } catch {
      setError("Registration failed. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  }

  function continueWithGitHub() {
    if (githubBusy || busy) return;
    setError("");
    setGithubBusy(true);
    const savedTarget = consumeLoginNext();
    const next =
      savedTarget && !/^\/(?:login|register)(?:[/?#]|$)/.test(savedTarget)
        ? savedTarget
        : "/";
    window.location.href = `/api/github/auth?mode=login&returnTo=${encodeURIComponent(next)}`;
  }

  return (
    <div className="relative flex min-h-dvh w-full flex-col overflow-hidden bg-background lg:grid lg:grid-cols-[42%_58%]">
      <EarthBackdrop />
      <div className="relative z-10 flex flex-1 flex-col justify-center px-4 py-8 lg:col-start-1 lg:row-start-1 lg:min-h-dvh lg:border-r lg:border-border/60">
        <div className="mx-auto w-full max-w-[420px]">
      <div className="mb-6 text-center">
        <p className="font-serif text-3xl font-medium tracking-tight text-foreground">TheTool</p>
        <p className="mt-1 text-sm text-muted-foreground">
          Turn a Play Store keyword into a finished build pack.
        </p>
      </div>
      <Card>
        <div className="flex items-start justify-between gap-3 border-b border-border pb-5">
          <div className="flex h-11 w-11 items-center justify-center rounded-md border border-primary-hover bg-primary text-primary-foreground">
            <span className="material-symbols text-[24px]">radar</span>
          </div>
          <span className="pill border border-border bg-muted text-muted-foreground">New account</span>
        </div>
        <h1 className="mt-5 font-serif text-2xl">Create your account</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Sign up with email and a password, or continue with GitHub.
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
        <form onSubmit={submit} className="mt-6 space-y-4">
          <div>
            <label htmlFor="register-name" className="label-caps mb-1.5 block text-muted-foreground">
              Name <span className="font-normal normal-case tracking-normal">(optional)</span>
            </label>
            <input
              id="register-name"
              autoComplete="name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="input-paper"
            />
          </div>
          <div>
            <label htmlFor="register-email" className="label-caps mb-1.5 block text-muted-foreground">
              Email
            </label>
            <input
              id="register-email"
              type="email"
              required
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? "register-error" : undefined}
              className="input-paper"
            />
          </div>
          <div>
            <label htmlFor="register-password" className="label-caps mb-1.5 block text-muted-foreground">
              Password
            </label>
            <div className="relative">
              <input
                id="register-password"
                type={showPassword ? "text" : "password"}
                required
                minLength={10}
                autoComplete="new-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                aria-invalid={error ? true : undefined}
                aria-describedby={error ? "register-error" : undefined}
                className="input-paper pr-11"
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
          <Button type="submit" loading={busy} className="w-full">
            Create account
          </Button>
        </form>
        <div className="my-5 flex items-center gap-3">
          <span className="h-px flex-1 bg-border" />
          <span className="label-caps text-muted-foreground">or</span>
          <span className="h-px flex-1 bg-border" />
        </div>
        <Button type="button" loading={githubBusy} onClick={continueWithGitHub} className="w-full">
          <span className="material-symbols text-[20px]">code</span>
          Continue with GitHub
        </Button>
        <p className="mt-4 text-xs leading-relaxed text-muted-foreground">
          The first account created after a fresh start becomes admin automatically.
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
      </div>
    </div>
  );
}
