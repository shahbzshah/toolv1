"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { apiFetch, readJson } from "@/lib/api";
import {
  readChromePins,
  setChromePinned,
  type ChromeBar,
} from "@/lib/chrome-prefs";
import { Card, LoadingState } from "@/components/ui";
import ChangePasswordCard from "@/components/ChangePasswordCard";
import ConfirmDialog from "@/components/ConfirmDialog";

type Profile = {
  id: string;
  email: string;
  name: string | null;
  emailVerified: boolean;
  pendingEmail: string | null;
  createdAt: string;
  isAdmin: boolean;
};

type AiConfig = {
  provider: "megahai" | "openai";
  baseUrl: string;
  model: string;
  hasKey: boolean;
  updatedAt: string | null;
};

function Notice({ notice }: { notice: { kind: "ok" | "error"; text: string } | null }) {
  if (!notice) return null;
  return (
    <p
      role={notice.kind === "error" ? "alert" : "status"}
      className={`rounded-md border px-3 py-2 text-sm ${
        notice.kind === "error"
          ? "border-score-low/30 bg-score-low/10 text-score-low"
          : "border-score-high/30 bg-score-high/10 text-score-high"
      }`}
    >
      {notice.text}
    </p>
  );
}

function ProfilePanel() {
  const [profile, setProfile] = useState<Profile | null>(null);
  const [name, setName] = useState("");
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [password, setPassword] = useState("");
  const [newEmail, setNewEmail] = useState("");
  const [changing, setChanging] = useState(false);
  const [changeNotice, setChangeNotice] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [devLink, setDevLink] = useState<string | null>(null);
  const [resendBusy, setResendBusy] = useState(false);

  async function load() {
    const res = await apiFetch("/api/me/profile");
    const data = (await readJson(res)) as { profile?: Profile } | null;
    if (data?.profile) {
      setProfile(data.profile);
      setName(data.profile.name ?? "");
    }
  }
  useEffect(() => {
    void load().catch(() => setNotice({ kind: "error", text: "Could not load your profile." }));
  }, []);

  async function saveName() {
    setSaving(true);
    setNotice(null);
    try {
      const res = await apiFetch("/api/me/profile", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name }),
      });
      const data = (await readJson(res)) as { error?: string; name?: string | null } | null;
      if (!res.ok) throw new Error(data?.error || "Could not save your name.");
      setProfile((p) => (p ? { ...p, name: data?.name ?? null } : p));
      setName(data?.name ?? "");
      setNotice({ kind: "ok", text: "Display name saved." });
    } catch (err) {
      setNotice({ kind: "error", text: err instanceof Error ? err.message : "Could not save." });
    } finally {
      setSaving(false);
    }
  }

  async function resendVerification() {
    setResendBusy(true);
    setNotice(null);
    try {
      const res = await apiFetch("/api/auth/verify-email/send", { method: "POST" });
      const data = (await readJson(res)) as {
        ok?: boolean;
        sent?: boolean;
        alreadyVerified?: boolean;
        error?: string;
      } | null;
      if (!res.ok) {
        throw new Error(data?.error || "Could not resend the verification email.");
      }
      if (data?.alreadyVerified) {
        setProfile((p) => (p ? { ...p, emailVerified: true } : p));
        setNotice({ kind: "ok", text: "Your email is already verified." });
      } else {
        setNotice({ kind: "ok", text: "Verification email sent — check your inbox and spam." });
      }
    } catch (err) {
      setNotice({
        kind: "error",
        text: err instanceof Error ? err.message : "Could not resend the verification email.",
      });
    } finally {
      setResendBusy(false);
    }
  }

  async function requestEmailChange() {
    setChanging(true);
    setChangeNotice(null);
    setDevLink(null);
    try {
      const res = await apiFetch("/api/me/email/change", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ currentPassword: password, newEmail }),
      });
      const data = (await readJson(res)) as {
        error?: string;
        sent?: boolean;
        pendingEmail?: string;
        devChangeUrl?: string;
      } | null;
      if (!res.ok) throw new Error(data?.error || "Could not start the email change.");
      setPassword("");
      setNewEmail("");
      setDevLink(data?.devChangeUrl ?? null);
      setChangeNotice({
        kind: data?.sent === false ? "error" : "ok",
        text:
          data?.sent === false
            ? `${data.error || "Email could not be sent."} Local fallback: use the confirmation link below.`
            : `Confirmation sent to ${data?.pendingEmail}. Your current email stays active until you confirm.`,
      });
      await load();
    } catch (err) {
      setChangeNotice({
        kind: "error",
        text: err instanceof Error ? err.message : "Could not start the email change.",
      });
    } finally {
      setChanging(false);
    }
  }

  if (!profile) return <LoadingState label="Loading profile..." />;

  return (
    <div className="flex flex-col gap-4">
      {notice && <Notice notice={notice} />}
      <Card className="flex flex-col gap-3">
        <h2 className="font-serif text-xl font-medium">Profile</h2>
        <div className="text-sm text-muted-foreground">
          Email: <span className="font-medium text-foreground">{profile.email}</span>{" "}
          {profile.emailVerified ? (
            <span className="pill bg-score-high/15 text-score-high">Verified</span>
          ) : (
            <span className="pill bg-score-medium/15 text-score-medium">Unverified</span>
          )}
          {profile.pendingEmail && (
            <span className="mt-1 block text-xs">
              Pending new email: <span className="font-medium text-foreground">{profile.pendingEmail}</span> (check its inbox to confirm)
            </span>
          )}
        </div>
        {!profile.emailVerified && (
          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={() => void resendVerification()}
              disabled={resendBusy}
              className="btn-secondary min-h-[40px]"
            >
              {resendBusy ? "Sending..." : "Resend verification email"}
            </button>
            <span className="text-xs text-muted-foreground">
              Check your inbox and spam, or resend the verification link.
            </span>
          </div>
        )}
        <label className="flex flex-col gap-1.5">
          <span className="label-caps text-muted-foreground">Display name</span>
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={80}
            placeholder="Your name"
            className="input-paper max-w-md"
          />
        </label>
        <div>
          <button type="button" onClick={() => void saveName()} disabled={saving} className="btn-primary min-h-[40px]">
            {saving ? "Saving..." : "Save name"}
          </button>
        </div>
        <p className="text-xs text-muted-foreground">
          Joined {new Date(profile.createdAt).toLocaleDateString()}
        </p>
      </Card>

      <Card className="flex flex-col gap-3">
        <div>
          <h2 className="font-serif text-xl font-medium">Change email</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            Confirm your password, then open the verification link sent to the new address. Your current email stays active until then.
          </p>
        </div>
        {changeNotice && <Notice notice={changeNotice} />}
        {devLink && (
          <p className="text-sm">
            <a href={devLink} className="font-medium text-primary underline">Open email-change confirmation link</a>
          </p>
        )}
        <form
          className="flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            void requestEmailChange();
          }}
        >
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="flex flex-col gap-1.5">
              <span className="label-caps text-muted-foreground">Current password</span>
              <input
                type="password"
                name="current-password"
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="input-paper"
              />
            </label>
            <label className="flex flex-col gap-1.5">
              <span className="label-caps text-muted-foreground">New email</span>
              <input
                type="email"
                name="new-email"
                autoComplete="email"
                value={newEmail}
                onChange={(e) => setNewEmail(e.target.value)}
                placeholder="new@example.com"
                className="input-paper"
              />
            </label>
          </div>
          <div>
            <button
              type="submit"
              disabled={changing || !password || !newEmail.trim()}
              className="btn-secondary min-h-[40px]"
            >
              {changing ? "Sending..." : "Send confirmation to new email"}
            </button>
          </div>
        </form>
      </Card>
    </div>
  );
}

function SecurityPanel() {
  const [profile, setProfile] = useState<Profile | null>(null);
  const [busy, setBusy] = useState(false);
  const [deletePassword, setDeletePassword] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [notice, setNotice] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  useEffect(() => {
    apiFetch("/api/me/profile")
      .then((r) => r.json())
      .then((d: { profile?: Profile }) => setProfile(d.profile ?? null))
      .catch(() => {});
  }, []);

  async function logoutAll() {
    if (!window.confirm("Sign out of every device, including this one?")) return;
    setBusy(true);
    try {
      const res = await apiFetch("/api/auth/logout-all", { method: "POST" });
      if (!res.ok) throw new Error("Could not sign out all sessions.");
      window.location.href = "/login";
    } catch (err) {
      setNotice({ kind: "error", text: err instanceof Error ? err.message : "Could not sign out." });
      setBusy(false);
    }
  }

  async function deleteAccount() {
    setConfirmDelete(false);
    setBusy(true);
    setNotice(null);
    try {
      const res = await apiFetch("/api/me", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password: deletePassword }),
      });
      const data = (await readJson(res)) as { error?: string } | null;
      if (!res.ok) throw new Error(data?.error || "Could not delete your account.");
      window.location.href = "/login";
    } catch (err) {
      setNotice({ kind: "error", text: err instanceof Error ? err.message : "Could not delete your account." });
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-4">
      {notice && <Notice notice={notice} />}
      <ChangePasswordCard identity={profile ? { email: profile.email, name: profile.name } : null} />
      <Card className="flex flex-col gap-3">
        <h2 className="font-serif text-xl font-medium">Sessions</h2>
        <p className="text-sm text-muted-foreground">
          Sign out of every device. This immediately invalidates all active sessions, including this one.
        </p>
        <div>
          <button type="button" onClick={() => void logoutAll()} disabled={busy} className="btn-secondary min-h-[40px]">
            Sign out all devices
          </button>
        </div>
      </Card>
      <Card className="flex flex-col gap-3 border-score-low/30">
        <h2 className="font-serif text-xl font-medium text-score-low">Delete account</h2>
        <p className="text-sm text-muted-foreground">
          Permanently delete your account and all owned projects, ideas, documents, Engine items, and sessions. This cannot be undone.
        </p>
        <form
          className="flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (!busy && deletePassword) setConfirmDelete(true);
          }}
        >
          <label className="flex max-w-md flex-col gap-1.5">
            <span className="label-caps text-muted-foreground">Confirm your password</span>
            <input
              type="password"
              name="confirm-password"
              autoComplete="current-password"
              value={deletePassword}
              onChange={(e) => setDeletePassword(e.target.value)}
              className="input-paper"
            />
          </label>
          <div>
            <button
              type="submit"
              disabled={busy || !deletePassword}
              className="btn-danger min-h-[40px]"
            >
              Delete my account
            </button>
          </div>
        </form>
      </Card>
      {confirmDelete && (
        <ConfirmDialog
          title="Delete your account permanently?"
          message="All your projects, ideas, docs, uploads, and Engine data will be permanently deleted. This cannot be undone."
          confirmLabel="Delete account"
          onCancel={() => setConfirmDelete(false)}
          onConfirm={() => void deleteAccount()}
        />
      )}
    </div>
  );
}

function AiPanel() {
  const [loading, setLoading] = useState(true);
  const [provider, setProvider] = useState<"megahai" | "openai">("megahai");
  const [sharedMode, setSharedMode] = useState<"on" | "off">("off");
  const [baseUrl, setBaseUrl] = useState("");
  const [model, setModel] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [hasKey, setHasKey] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [notice, setNotice] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [testResult, setTestResult] = useState<{ ok: boolean; text: string; models?: string[] } | null>(null);
  const [usage, setUsage] = useState<{ used: number; quota: number } | null>(null);

  useEffect(() => {
    (async () => {
      try {
        const res = await apiFetch("/api/me/ai-config");
        const json = (await res.json().catch(() => ({}))) as { config?: AiConfig; sharedMode?: string };
        if (res.ok && json.config) {
          setProvider(json.config.provider);
          setBaseUrl(json.config.baseUrl || "");
          setModel(json.config.model || "");
          setHasKey(json.config.hasKey);
          setSharedMode(json.sharedMode === "on" ? "on" : "off");
        }
        apiFetch("/api/usage")
          .then((r) => r.json())
          .then((d: { used?: number; quota?: number }) => {
            if (typeof d.used === "number" && typeof d.quota === "number") setUsage({ used: d.used, quota: d.quota });
          })
          .catch(() => {});
      } catch {
        setNotice({ kind: "error", text: "Could not load your AI settings." });
      } finally {
        setLoading(false);
      }
    })();
  }, []);

  async function save() {
    setSaving(true);
    setNotice(null);
    try {
      const res = await apiFetch("/api/me/ai-config", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ provider, baseUrl, model, apiKey: apiKey || undefined }),
      });
      const json = (await res.json().catch(() => ({}))) as { error?: string; config?: AiConfig; sharedMode?: string };
      if (!res.ok) throw new Error(json.error || "Could not save.");
      if (json.config) {
        setProvider(json.config.provider);
        setHasKey(json.config.hasKey);
        setBaseUrl(json.config.baseUrl || "");
        setModel(json.config.model || "");
      }
      const modeNow = json.sharedMode === "on" ? "on" : sharedMode;
      if (json.sharedMode) setSharedMode(modeNow);
      setApiKey("");
      setNotice({
        kind: "ok",
        text:
          modeNow === "on"
            ? "Saved. Shared AI key is ON — AI calls use the workspace's provider until an admin changes it in Settings → System vault."
            : provider === "openai"
              ? "Saved. AI calls now run on your own endpoint and key."
              : "Saved. Shared AI key is OFF — add your own key above, otherwise AI steps will ask for one.",
      });
    } catch (err) {
      setNotice({ kind: "error", text: err instanceof Error ? err.message : "Could not save." });
    } finally {
      setSaving(false);
    }
  }

  async function removeConfig() {
    setConfirmRemove(false);
    setSaving(true);
    setNotice(null);
    try {
      const res = await apiFetch("/api/me/ai-config", { method: "DELETE" });
      if (!res.ok) throw new Error("Could not remove the configuration.");
      setProvider("megahai");
      setBaseUrl("");
      setModel("");
      setApiKey("");
      setHasKey(false);
      setTestResult(null);
      setNotice({
        kind: "ok",
        text:
          sharedMode === "on"
            ? "Removed. AI calls still use the shared app key."
            : "Removed. Shared AI key is OFF, so AI steps will ask for a key until you save one or an admin turns the shared key on.",
      });
    } catch {
      setNotice({ kind: "error", text: "Could not remove the configuration." });
    } finally {
      setSaving(false);
    }
  }

  async function test() {
    setTesting(true);
    setTestResult(null);
    try {
      const res = await apiFetch("/api/me/ai-config/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ baseUrl, apiKey: apiKey || undefined }),
      });
      const json = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string; models?: string[] };
      if (json.ok) {
        setTestResult({ ok: true, text: `Connected. ${json.models?.length ?? 0} models available.`, models: json.models });
      } else {
        setTestResult({ ok: false, text: json.error || "Connection failed." });
      }
    } catch {
      setTestResult({ ok: false, text: "Connection test failed." });
    } finally {
      setTesting(false);
    }
  }

  const providerBtn = (value: "megahai" | "openai", title: string, sub: string) => (
    <button
      type="button"
      onClick={() => setProvider(value)}
      aria-pressed={provider === value}
      className={`rounded-lg border px-4 py-3 text-left transition-colors ${
        provider === value ? "border-primary bg-primary/10 text-foreground" : "border-border bg-background text-muted-foreground hover:text-foreground"
      }`}
    >
      <span className="block text-sm font-semibold">{title}</span>
      <span className="mt-0.5 block text-xs">{sub}</span>
    </button>
  );

  if (loading) return <LoadingState label="Loading AI settings..." />;

  return (
    <div className="flex flex-col gap-4">
      {usage && (
        <p className="text-xs text-muted-foreground">
          AI usage in the last 24 hours: <span className="font-mono text-foreground">{usage.used} / {usage.quota}</span> calls.
        </p>
      )}
      {notice && <Notice notice={notice} />}
      <Card className="flex flex-col gap-4">
        <div>
          <h2 className="font-serif text-xl font-medium">AI provider</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            Use the shared MegahAI app key or bring your own OpenAI-compatible endpoint. Your key is stored encrypted and never shown again.
          </p>
        </div>
        <div
          role="status"
          className={`rounded-md border px-3 py-2.5 text-sm ${
            sharedMode === "on"
              ? "border-score-high/30 bg-score-high/10 text-score-high"
              : "border-score-medium/30 bg-score-medium/10 text-score-medium"
          }`}
        >
          {sharedMode === "on"
            ? "Shared AI key is ON — every AI call uses the workspace's provider (the shared MegahAI key, or the OpenAI-compatible endpoint an admin saved in Settings → System vault). Personal keys are paused; an admin can change this in Settings → System vault."
            : "Shared AI key is OFF — AI calls (Refine chat, Docs, Design) run on your own key. Save one below, or an admin can turn the shared key on in Settings → System vault."}
        </div>
        <form
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2" role="group" aria-label="AI provider">
          {providerBtn("megahai", "Shared app key (MegahAI)", "Uses the workspace's shared key — needs Shared AI key ON.")}
          {providerBtn("openai", "OpenAI-compatible (own key)", "Your endpoint, your bill, no shared cap. Used while Shared AI key is OFF; for every account, set a workspace endpoint in Settings → System vault.")}
        </div>
        {provider === "openai" && (
          <>
            <label className="flex flex-col gap-1.5">
              <span className="label-caps text-muted-foreground">Base URL</span>
              <input value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder="https://api.openai.com/v1" inputMode="url" className="input-paper" />
            </label>
            <label className="flex flex-col gap-1.5">
              <span className="label-caps text-muted-foreground">API key</span>
              <input type="password" name="ai-api-key" autoComplete="off" value={apiKey} onChange={(e) => setApiKey(e.target.value)} placeholder={hasKey ? "Saved - paste a new key to replace it" : "sk-..."} className="input-paper" />
            </label>
            <label className="flex flex-col gap-1.5">
              <span className="label-caps text-muted-foreground">Model</span>
              <input value={model} onChange={(e) => setModel(e.target.value)} placeholder="gpt-4o-mini" className="input-paper" />
            </label>
            {testResult && (
              <div role={testResult.ok ? "status" : "alert"} className={`rounded-md border px-3 py-2.5 text-sm ${testResult.ok ? "border-score-high/30 bg-score-high/10 text-score-high" : "border-score-low/30 bg-score-low/10 text-score-low"}`}>
                <p>{testResult.text}</p>
                {testResult.ok && testResult.models && testResult.models.length > 0 && (
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {testResult.models.slice(0, 12).map((m) => (
                      <button key={m} type="button" onClick={() => setModel(m)} className="rounded-full border border-border bg-background px-2.5 py-1 font-mono text-[11px] text-foreground">
                        {m}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
            <div className="flex flex-wrap gap-2">
              <button type="button" onClick={() => void test()} disabled={testing} className="btn-secondary">{testing ? "Testing..." : "Test connection"}</button>
              {hasKey && (
                <button type="button" onClick={() => setConfirmRemove(true)} disabled={saving} className="btn-ghost text-score-low">Remove my key</button>
              )}
            </div>
          </>
        )}
        <div>
          <button type="submit" disabled={saving} className="btn-primary min-h-[44px]">
            {saving ? "Saving..." : "Save AI settings"}
          </button>
        </div>
        </form>
      </Card>
      {confirmRemove && (
        <ConfirmDialog
          title="Remove your AI key?"
          message="Your OpenAI-compatible endpoint and key will be deleted. AI calls then follow the workspace's Shared AI key setting."
          confirmLabel="Remove key"
          onCancel={() => setConfirmRemove(false)}
          onConfirm={() => void removeConfig()}
        />
      )}
    </div>
  );
}

function IntegrationsPanel() {
  const [stitchSource, setStitchSource] = useState<"yours" | "shared" | "env" | null>(null);
  const [stitchUnreadable, setStitchUnreadable] = useState<{ own: boolean; shared: boolean }>({
    own: false,
    shared: false,
  });
  const [stitchKeyInput, setStitchKeyInput] = useState("");
  const [stitchBusy, setStitchBusy] = useState(false);
  const [stitchNotice, setStitchNotice] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [github, setGithub] = useState<{ connected: boolean; login: string | null; oauthConfigured?: boolean; isAdmin?: boolean } | null>(null);
  const [githubBusy, setGithubBusy] = useState(false);
  const [githubNotice, setGithubNotice] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  type StitchStatusShape = {
    connected?: boolean;
    source?: "yours" | "shared" | "env" | null;
    ownKeyUnreadable?: boolean;
    sharedKeyUnreadable?: boolean;
  };
  const applyStitchStatus = (stmt: StitchStatusShape | undefined) => {
    setStitchSource(stmt?.connected ? stmt.source ?? null : null);
    setStitchUnreadable({
      own: !!stmt?.ownKeyUnreadable,
      shared: !!stmt?.sharedKeyUnreadable,
    });
  };

  async function loadGithub() {
    try {
      const res = await apiFetch("/api/github/status", undefined, { redirectOn401: false });
      if (res.ok) setGithub(await res.json());
    } catch {
      /* ignore */
    }
  }
  useEffect(() => {
    (async () => {
      try {
        const res = await apiFetch("/api/me/stitch-config");
        const json = (await res.json().catch(() => ({}))) as { stitch?: StitchStatusShape };
        if (res.ok) applyStitchStatus(json.stitch);
      } catch {
        /* ignore */
      }
    })();
    void loadGithub();
  }, []);

  async function saveStitchKey() {
    const key = stitchKeyInput.trim();
    if (!key || stitchBusy) return;
    setStitchBusy(true);
    setStitchNotice(null);
    try {
      const res = await apiFetch("/api/me/stitch-config", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ apiKey: key }),
      });
      const json = (await res.json().catch(() => ({}))) as { error?: string; stitch?: StitchStatusShape };
      if (!res.ok) throw new Error(json.error || "Stitch rejected that key.");
      setStitchKeyInput("");
      applyStitchStatus(json.stitch ?? { connected: true, source: "yours" });
      setStitchNotice({ kind: "ok", text: "Stitch connected. \"Send to Stitch (auto)\" on the Design page will generate and import automatically." });
    } catch (err) {
      setStitchNotice({ kind: "error", text: err instanceof Error ? err.message : "Could not connect Stitch." });
    } finally {
      setStitchBusy(false);
    }
  }

  async function removeStitchKey() {
    setStitchBusy(true);
    setStitchNotice(null);
    try {
      const res = await apiFetch("/api/me/stitch-config", { method: "DELETE" });
      const json = (await res.json().catch(() => ({}))) as { stitch?: StitchStatusShape };
      if (!res.ok) throw new Error("Could not remove the Stitch key.");
      applyStitchStatus(json.stitch);
      setStitchNotice({ kind: "ok", text: "Your Stitch key was removed." });
    } catch {
      setStitchNotice({ kind: "error", text: "Could not remove the Stitch key." });
    } finally {
      setStitchBusy(false);
    }
  }

  async function disconnectGithub() {
    setGithubBusy(true);
    setGithubNotice(null);
    try {
      const res = await apiFetch("/api/github/disconnect", { method: "POST" });
      const data = (await res.json().catch(() => ({}))) as { revoked?: boolean; error?: string };
      if (!res.ok) throw new Error(data.error || "Could not disconnect GitHub.");
      await loadGithub();
      setGithubNotice({
        kind: "ok",
        text: data.revoked
          ? "GitHub disconnected and the stored token was revoked. Export and Build Progress will ask you to reconnect."
          : "GitHub disconnected and the stored token was deleted. Export and Build Progress will ask you to reconnect.",
      });
    } catch (err) {
      setGithubNotice({
        kind: "error",
        text: err instanceof Error ? err.message : "Could not disconnect GitHub.",
      });
    } finally {
      setGithubBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <Card className="flex flex-col gap-4">
        <div>
          <h2 className="font-serif text-xl font-medium text-foreground">Stitch auto-generation</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            The &ldquo;Send to Stitch (auto)&rdquo; hand generates your design via Google&apos;s Stitch API and imports the screens into your project.{" "}
            {stitchSource === "yours"
              ? "Connected with your own Stitch API key."
              : stitchSource === "shared"
                ? "Connected with the shared app key."
                : stitchSource === "env"
                  ? "Connected with the STITCH_API_KEY env key."
                  : "Not connected yet - add your key below."}
          </p>
          {(stitchUnreadable.own || stitchUnreadable.shared) && (
            <p className="mt-2 rounded-md border border-score-medium/40 bg-score-medium/10 px-3 py-2 text-xs text-foreground">
              {stitchUnreadable.own
                ? "A previously saved Stitch key can't be decrypted on this deployment (AUTH_SECRET differs from the one that saved it). Paste your key again below, or restore the original AUTH_SECRET."
                : ""}
              {stitchUnreadable.own && stitchUnreadable.shared ? " " : ""}
              {stitchUnreadable.shared
                ? "The shared STITCH_API_KEY setting stored in the database also can't be decrypted here — align AUTH_SECRET across deployments or re-save it in Settings → System."
                : ""}
            </p>
          )}
        </div>
        {stitchNotice && <Notice notice={stitchNotice} />}
        <form
          className="flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            void saveStitchKey();
          }}
        >
          <label className="flex flex-col gap-1.5">
            <span className="label-caps text-muted-foreground">Your Stitch API key</span>
            <input
              type="password"
              name="stitch-api-key"
              autoComplete="off"
              value={stitchKeyInput}
              onChange={(e) => setStitchKeyInput(e.target.value)}
              placeholder={stitchSource === "yours" ? "Saved - paste a new key to replace it" : "AIza..."}
              className="input-paper max-w-lg"
            />
            <span className="text-xs text-muted-foreground">
              Create one in{" "}
              <a href="https://stitch.withgoogle.com/settings" target="_blank" rel="noopener noreferrer" className="font-medium text-primary hover:text-primary-hover">
                Stitch Settings - API keys
              </a>
              . Stored encrypted, never shown again.
            </span>
          </label>
          <div className="flex flex-wrap gap-2">
            <button type="submit" disabled={stitchBusy || !stitchKeyInput.trim()} className="btn-primary">
              {stitchBusy ? "Connecting..." : "Connect Stitch"}
            </button>
            {stitchSource === "yours" && (
              <button type="button" onClick={() => void removeStitchKey()} disabled={stitchBusy} className="btn-ghost text-score-low">
                Remove my key
              </button>
            )}
          </div>
        </form>
      </Card>

      <Card className="flex flex-col gap-3">
        <div>
          <h2 className="font-serif text-xl font-medium text-foreground">GitHub</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            Each user connects their own GitHub account to export packs and show Build Progress. The token is stored encrypted, never shown, and revocable with Disconnect.
          </p>
        </div>
        {githubNotice && <Notice notice={githubNotice} />}
        {!github ? (
          <p className="text-sm text-muted-foreground">Checking GitHub connection...</p>
        ) : github.connected ? (
          <div className="flex flex-wrap items-center gap-3">
            <span className="text-sm text-foreground">Connected as <span className="font-mono font-medium">@{github.login}</span></span>
            <button
              type="button"
              onClick={() => void disconnectGithub()}
              disabled={githubBusy}
              title="Revoke the stored GitHub token and disconnect this account"
              className="btn-ghost text-score-low"
            >
              {githubBusy ? "Disconnecting…" : "Disconnect"}
            </button>
          </div>
        ) : (
          <div className="flex flex-col gap-2">
            {github.oauthConfigured ? (
              <div>
                <a href="/api/github/auth?returnTo=%2Fsettings%3Ftab%3Dintegrations" className="btn-primary inline-flex min-h-[40px] items-center">
                  Connect GitHub
                </a>
              </div>
            ) : (
              <p className="text-sm text-muted-foreground">
                GitHub OAuth is not configured yet.{github.isAdmin ? (
                  <> Add the Client ID and Secret in <Link href="/settings?tab=admin-system" className="underline">Settings - System vault</Link>.</>
                ) : (
                  " Ask an admin to configure GitHub OAuth in Settings."
                )}
              </p>
            )}
          </div>
        )}
      </Card>
    </div>
  );
}

const CHROME_BARS: Array<{ bar: ChromeBar; label: string }> = [
  { bar: "nav", label: "Auto-hide the left navigation bar" },
  { bar: "header", label: "Auto-hide the top bar" },
  { bar: "dock", label: "Auto-hide the steps dock" },
];

function InterfacePanel() {
  // Pinned = auto-hide off (bar always visible). Stored on this device.
  const [pins, setPins] = useState<Record<ChromeBar, boolean>>({
    nav: false,
    header: false,
    dock: false,
  });

  useEffect(() => {
    setPins(readChromePins());
  }, []);

  function toggle(bar: ChromeBar, autoHide: boolean) {
    setChromePinned(bar, !autoHide);
    setPins(readChromePins());
  }

  return (
    <Card className="flex flex-col gap-3">
      <h2 className="font-serif text-xl font-medium">Interface</h2>
      <p className="text-sm text-muted-foreground">
        Navigation bars hide themselves when idle to give your work room.
        Turn auto-hide off for any bar you want always visible. Changes
        apply immediately on this device.
      </p>
      {CHROME_BARS.map(({ bar, label }) => (
        <label key={bar} className="flex items-center gap-2 text-sm text-foreground">
          <input
            type="checkbox"
            checked={!pins[bar]}
            onChange={(e) => toggle(bar, e.target.checked)}
          />
          {label}
        </label>
      ))}
    </Card>
  );
}

function PreferencesPanel() {
  const [exportTool, setExportTool] = useState("cursor");
  const [digestOptIn, setDigestOptIn] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  useEffect(() => {
    apiFetch("/api/me/preferences")
      .then((r) => r.json())
      .then((d: { preferences?: { exportTool?: string; digestOptIn?: boolean } }) => {
        if (d.preferences) {
          setExportTool(d.preferences.exportTool ?? "cursor");
          setDigestOptIn(!!d.preferences.digestOptIn);
        }
      })
      .catch(() => {})
      .finally(() => setLoading(false));
  }, []);

  async function save() {
    setSaving(true);
    setNotice(null);
    try {
      const res = await apiFetch("/api/me/preferences", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ exportTool, digestOptIn }),
      });
      if (!res.ok) throw new Error("Could not save preferences.");
      setNotice({ kind: "ok", text: "Preferences saved." });
    } catch (err) {
      setNotice({ kind: "error", text: err instanceof Error ? err.message : "Could not save preferences." });
    } finally {
      setSaving(false);
    }
  }

  if (loading) return <LoadingState label="Loading preferences..." />;

  return (
    <Card className="flex flex-col gap-3">
      <h2 className="font-serif text-xl font-medium">Workflow preferences</h2>
      {notice && <Notice notice={notice} />}
      <label className="flex max-w-md flex-col gap-1.5">
        <span className="label-caps text-muted-foreground">Default export tool</span>
        <select value={exportTool} onChange={(e) => setExportTool(e.target.value)} className="input-paper min-h-[40px]">
          <option value="cursor">Cursor</option>
          <option value="claude">Claude Code</option>
          <option value="opencode">OpenCode</option>
          <option value="windsurf">Windsurf</option>
          <option value="vscode">VS Code</option>
          <option value="copilot">GitHub Copilot</option>
          <option value="bolt">Bolt</option>
          <option value="lovable">Lovable</option>
          <option value="v0">v0</option>
        </select>
        <span className="text-xs text-muted-foreground">Used as the initial target tool on Export pages. You can still switch tools per export.</span>
      </label>
      <label className="flex items-center gap-2 text-sm text-foreground">
        <input type="checkbox" checked={digestOptIn} onChange={(e) => setDigestOptIn(e.target.checked)} />
        Email me when new Engine ideas arrive (opt-in)
      </label>
      <div>
        <button type="button" onClick={() => void save()} disabled={saving} className="btn-primary min-h-[40px]">
          {saving ? "Saving..." : "Save preferences"}
        </button>
      </div>
    </Card>
  );
}

function DataPanel() {
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  async function download() {
    setBusy(true);
    setNotice(null);
    try {
      const res = await apiFetch("/api/me/export");
      if (!res.ok) throw new Error("Could not export your data.");
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "ideas-app-export.json";
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      setNotice("Download started.");
    } catch (err) {
      setNotice(err instanceof Error ? err.message : "Could not export your data.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <Card className="flex flex-col gap-3">
      <h2 className="font-serif text-xl font-medium">Data &amp; privacy</h2>
      <p className="text-sm text-muted-foreground">
        Download your profile, projects, ideas, docs, and Engine items as JSON. Account deletion is under Security.
      </p>
      {notice && <p role="status" className="text-sm text-muted-foreground">{notice}</p>}
      <div className="flex flex-wrap gap-2">
        <button type="button" onClick={() => void download()} disabled={busy} className="btn-primary min-h-[40px]">
          {busy ? "Preparing..." : "Download my data"}
        </button>
        <Link href="/privacy" className="btn-secondary inline-flex min-h-[40px] items-center">Privacy policy</Link>
      </div>
    </Card>
  );
}

export default function PersonalSettings({ tab }: { tab: string }) {
  if (tab === "profile") return <ProfilePanel />;
  if (tab === "security") return <SecurityPanel />;
  if (tab === "ai") return <AiPanel />;
  if (tab === "integrations") return <IntegrationsPanel />;
  if (tab === "preferences")
    return (
      <div className="flex flex-col gap-5">
        <InterfacePanel />
        <PreferencesPanel />
      </div>
    );
  if (tab === "data") return <DataPanel />;
  return <ProfilePanel />;
}
