"use client";

import { useCallback, useEffect, useState } from "react";
import { apiFetch, readJson } from "@/lib/api";
import { timeAgo } from "@/lib/hunter/ui";
import { Card, LoadingState, MetricChip } from "@/components/ui";
import ConfirmDialog from "@/components/ConfirmDialog";

type Overview = {
  ok: boolean;
  totals: {
    users: number;
    projects: number;
    ideas: number;
    scansToday: number;
    aiCallsToday: number;
    tokensToday: number;
    failedScans24h: number;
  };
  users: Array<{
    id: string;
    email: string;
    name: string | null;
    isAdmin: boolean;
    emailVerified: boolean;
    emailVerifiedAt: string | null;
    createdAt: string;
    projects: number;
    scans: number;
    aiCallsToday: number;
    byok: boolean;
  }>;
  recentProjects: Array<{ id: string; name: string; status: string; updatedAt: string; ownerEmail: string | null }>;
  recentFailures: Array<{ id: string; keyword: string; error: string | null; createdAt: string; ownerEmail: string | null }>;
  analytics?: {
    funnel: Array<{ name: string; count: number }>;
    bySource: Array<{ sourceKey: string; inserted: number; analyzed: number; saved: number; sent: number }>;
  };
};

function OverviewPanel({ data, reload }: { data: Overview | null; reload: () => Promise<void> }) {
  if (!data) return <LoadingState label="Loading admin overview..." />;
  const t = data.totals;
  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <Card><MetricChip label="Users" value={t.users} hint="Accounts on the platform" /></Card>
        <Card><MetricChip label="Projects" value={t.projects} hint={`${t.ideas.toLocaleString()} ideas total`} /></Card>
        <Card><MetricChip label="Scans today" value={t.scansToday} hint={`${t.failedScans24h} failed in 24h`} /></Card>
        <Card><MetricChip label="AI calls today" value={t.aiCallsToday} hint={`${t.tokensToday.toLocaleString()} tokens today`} /></Card>
      </div>
      {data.analytics && (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <Card>
            <h2 className="mb-3 font-serif text-lg font-medium">Funnel events</h2>
            {data.analytics.funnel.length === 0 ? (
              <p className="text-sm text-muted-foreground">No events recorded yet.</p>
            ) : (
              <ul className="space-y-1.5 text-sm">
                {data.analytics.funnel.map((f) => (
                  <li key={f.name} className="flex justify-between gap-3">
                    <span className="font-mono text-xs text-muted-foreground">{f.name}</span>
                    <span className="font-mono text-foreground">{f.count}</span>
                  </li>
                ))}
              </ul>
            )}
          </Card>
          <Card>
            <h2 className="mb-3 font-serif text-lg font-medium">Conversion by source</h2>
            {data.analytics.bySource.length === 0 ? (
              <p className="text-sm text-muted-foreground">No source events yet.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead><tr className="border-b border-border text-left font-mono text-[11px] text-muted-foreground"><th className="py-1">Source</th><th>Inserted</th><th>Analyzed</th><th>Saved</th><th>Sent</th></tr></thead>
                  <tbody>
                    {data.analytics.bySource.map((s) => (
                      <tr key={s.sourceKey} className="border-b border-border last:border-0"><td className="py-1.5">{s.sourceKey}</td><td>{s.inserted}</td><td>{s.analyzed}</td><td>{s.saved}</td><td>{s.sent}</td></tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        </div>
      )}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Card>
          <h2 className="mb-3 font-serif text-lg font-medium">Recent scan failures</h2>
          {data.recentFailures.length === 0 ? <p className="text-sm text-muted-foreground">No failed scans. Clean so far.</p> : (
            <ul className="space-y-2">
              {data.recentFailures.map((s) => (
                <li key={s.id} className="rounded-md border border-border bg-background px-3 py-2.5">
                  <p className="truncate text-sm font-medium">{s.keyword}</p>
                  <p className="truncate text-xs text-muted-foreground">{s.ownerEmail ?? "no owner"}, {timeAgo(s.createdAt)}</p>
                  {s.error && <p className="mt-1 truncate font-mono text-[11px] text-score-low">{s.error}</p>}
                </li>
              ))}
            </ul>
          )}
        </Card>
        <Card>
          <h2 className="mb-3 font-serif text-lg font-medium">Quick actions</h2>
          <p className="mb-3 text-sm text-muted-foreground">User, project, and system settings are in the Admin tabs on the left.</p>
          <button type="button" onClick={() => void reload()} className="btn-secondary">Refresh overview</button>
        </Card>
      </div>
    </div>
  );
}

function UsersPanel({
  data,
  reload,
  setError,
}: {
  data: Overview | null;
  reload: () => Promise<void>;
  setError: (s: string) => void;
}) {
  const [query, setQuery] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [confirmDeleteUser, setConfirmDeleteUser] = useState<Overview["users"][number] | null>(null);
  const [resetEmail, setResetEmail] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [resetStatus, setResetStatus] = useState("");
  const [resetting, setResetting] = useState(false);

  if (!data) return <LoadingState label="Loading users..." />;
  const users = data.users.filter((u) => {
    const q = query.trim().toLowerCase();
    return !q || u.email.toLowerCase().includes(q) || (u.name ?? "").toLowerCase().includes(q);
  });

  async function toggleAdmin(u: Overview["users"][number]) {
    setBusyId(u.id);
    try {
      const res = await apiFetch(`/api/admin/users/${u.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ isAdmin: !u.isAdmin }),
      });
      const json = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(json.error || "Could not update this user.");
      await reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not update this user.");
    } finally {
      setBusyId(null);
    }
  }

  async function markVerified(u: Overview["users"][number]) {
    setBusyId(u.id);
    try {
      const res = await apiFetch(`/api/admin/users/${u.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ markVerified: true }),
      });
      const json = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(json.error || "Could not mark this user verified.");
      await reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not mark this user verified.");
    } finally {
      setBusyId(null);
    }
  }

  async function deleteUser(u: Overview["users"][number]) {
    setConfirmDeleteUser(null);
    setBusyId(u.id);
    try {
      const res = await apiFetch(`/api/admin/users/${u.id}`, { method: "DELETE" });
      const json = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(json.error || "Could not delete this user.");
      await reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not delete this user.");
    } finally {
      setBusyId(null);
    }
  }

  async function resetPassword() {
    if (!resetEmail || newPassword.length < 10) {
      setResetStatus("Select a user and enter a password (min 10 characters).");
      return;
    }
    setResetting(true);
    setResetStatus("");
    try {
      const res = await apiFetch("/api/admin/reset-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: resetEmail, newPassword }),
      });
      const d = (await res.json().catch(() => ({}))) as { ok?: boolean; email?: string; error?: string };
      if (d.ok) {
        setResetStatus(`Password reset for ${d.email}.`);
        setNewPassword("");
      } else {
        setResetStatus(d.error || "Reset failed.");
      }
    } catch {
      setResetStatus("Reset failed - try again.");
    } finally {
      setResetting(false);
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <Card className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-serif text-lg font-medium">Users</h2>
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search email or name..." className="input-paper min-h-[38px] max-w-xs" />
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[760px] border-collapse text-sm">
            <thead>
              <tr className="border-b border-border text-left font-mono text-[11px] text-muted-foreground">
                <th className="px-2 py-2">Email</th><th>Verified</th><th>Joined</th><th>Projects</th><th>AI today</th><th>Provider</th><th>Role</th><th><span className="sr-only">Actions</span></th>
              </tr>
            </thead>
            <tbody>
              {users.map((u) => (
                <tr key={u.id} className="border-b border-border last:border-0">
                  <td className="px-2 py-2.5"><span className="font-medium">{u.email}</span>{u.name && <span className="block text-xs text-muted-foreground">{u.name}</span>}</td>
                  <td>{u.emailVerified ? <span className="pill bg-score-high/10 text-score-high">Verified</span> : <span className="pill bg-score-medium/10 text-score-medium">Unverified</span>}</td>
                  <td className="whitespace-nowrap text-muted-foreground">{timeAgo(u.createdAt)}</td>
                  <td>{u.projects}</td><td>{u.aiCallsToday}</td>
                  <td>{u.byok ? <span className="pill bg-primary/10 text-primary">OWN KEY</span> : <span className="text-xs text-muted-foreground">Shared</span>}</td>
                  <td>{u.isAdmin ? <span className="pill bg-score-medium/10 text-score-medium">ADMIN</span> : <span className="text-xs text-muted-foreground">User</span>}</td>
                  <td className="whitespace-nowrap">
                    {!u.emailVerified && (
                      <button type="button" onClick={() => void markVerified(u)} disabled={busyId === u.id} className="btn-secondary !px-2.5 !py-1 !text-xs mr-1">Mark verified</button>
                    )}
                    <button type="button" onClick={() => void toggleAdmin(u)} disabled={busyId === u.id} className="btn-ghost !px-2.5 !py-1 !text-xs">{u.isAdmin ? "Remove admin" : "Make admin"}</button>
                    <button type="button" onClick={() => setConfirmDeleteUser(u)} disabled={busyId === u.id} className="btn-danger !px-2.5 !py-1 !text-xs ml-1">Delete</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {users.length === 0 && <p className="py-4 text-sm text-muted-foreground">No users match.</p>}
        </div>
      </Card>

      <Card className="flex flex-col gap-3">
        <h2 className="font-serif text-lg font-medium">Reset user password</h2>
        <p className="text-sm text-muted-foreground">Admin only. No email needed if someone is locked out.</p>
        <form
          className="flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            void resetPassword();
          }}
        >
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <select value={resetEmail} onChange={(e) => setResetEmail(e.target.value)} className="input-paper min-h-[40px]" aria-label="Select user">
              <option value="">Select user...</option>
              {data.users.map((u) => <option key={u.id} value={u.email}>{u.email}{u.isAdmin ? " (admin)" : ""}</option>)}
            </select>
            <input
              type="password"
              name="new-password"
              autoComplete="new-password"
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              placeholder="New password (min 10 chars)"
              aria-label="New password"
              className="input-paper min-h-[40px]"
            />
          </div>
          <div className="flex items-center gap-3">
            <button type="submit" disabled={resetting} className="btn-primary min-h-[40px]">{resetting ? "Resetting..." : "Reset password"}</button>
            {resetStatus && <span className="text-sm text-muted-foreground" role="status">{resetStatus}</span>}
          </div>
        </form>
      </Card>

      {confirmDeleteUser && (
        <ConfirmDialog
          title="Delete this user?"
          message={`"${confirmDeleteUser.email}" and all their owned projects and data will be permanently deleted. This cannot be undone.`}
          confirmLabel="Delete user"
          onCancel={() => setConfirmDeleteUser(null)}
          onConfirm={() => void deleteUser(confirmDeleteUser)}
        />
      )}
    </div>
  );
}

function MaintenancePanel({ data, reload, setError }: { data: Overview | null; reload: () => Promise<void>; setError: (s: string) => void }) {
  const [confirmDeleteProject, setConfirmDeleteProject] = useState<Overview["recentProjects"][number] | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  if (!data) return <LoadingState label="Loading projects..." />;
  async function deleteProject(p: Overview["recentProjects"][number]) {
    setConfirmDeleteProject(null);
    setBusyId(p.id);
    try {
      const res = await apiFetch(`/api/admin/projects/${p.id}`, { method: "DELETE" });
      const json = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(json.error || "Could not delete this project.");
      await reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not delete this project.");
    } finally {
      setBusyId(null);
    }
  }
  return (
    <Card>
      <h2 className="mb-1 font-serif text-lg font-medium">Recent projects</h2>
      <p className="mb-3 text-sm text-muted-foreground">Remove a project for its owner. This cannot be undone.</p>
      {data.recentProjects.length === 0 ? <p className="text-sm text-muted-foreground">No projects yet.</p> : (
        <ul className="space-y-2">
          {data.recentProjects.map((p) => (
            <li key={p.id} className="flex items-center gap-3 rounded-md border border-border bg-background px-3 py-2.5">
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium">{p.name}</span>
                <span className="block text-xs text-muted-foreground">{p.status}, {p.ownerEmail ?? "no owner"}, {timeAgo(p.updatedAt)}</span>
              </span>
              <button type="button" onClick={() => setConfirmDeleteProject(p)} disabled={busyId === p.id} className="btn-danger !px-2.5 !py-1 !text-xs shrink-0">Delete</button>
            </li>
          ))}
        </ul>
      )}
      {confirmDeleteProject && (
        <ConfirmDialog
          title="Delete this project?"
          message={`"${confirmDeleteProject.name}" will be permanently deleted for its owner. This cannot be undone.`}
          confirmLabel="Delete project"
          onCancel={() => setConfirmDeleteProject(null)}
          onConfirm={() => void deleteProject(confirmDeleteProject)}
        />
      )}
    </Card>
  );
}

type SettingStatus = {
  key: string;
  label: string;
  hint: string;
  secret: boolean;
  multiline: boolean;
  configured: boolean;
  fromEnv: boolean;
  /** Saved in the DB but undecryptable here (AUTH_SECRET mismatch). */
  unreadable?: boolean;
  updatedAt: string | null;
  /** "on" | "off" for toggle-style settings; null for everything else. */
  value: string | null;
};

const SETTING_GROUPS: { id: string; label: string; keys: string[] }[] = [
  {
    id: "ai",
    label: "AI",
    keys: [
      "MEGAHAI_API_KEY",
      "AI_SHARED_KEY_MODE",
      "MEGAHAI_MODEL",
      "OPENAI_COMPAT_BASE_URL",
      "OPENAI_COMPAT_API_KEY",
      "OPENAI_COMPAT_MODEL",
      "OPENAI_COMPAT_MODELS",
      "VISION_MODEL",
    ],
  },
  { id: "email", label: "Email", keys: ["RESEND_API_KEY", "RESEND_FROM"] },
  { id: "github", label: "GitHub", keys: ["GITHUB_OAUTH_CLIENT_ID", "GITHUB_OAUTH_SECRET"] },
  { id: "cron", label: "Cron", keys: ["CRON_PUBLIC_KEY"] },
  { id: "stitch", label: "Stitch", keys: ["STITCH_API_KEY"] },
  { id: "design", label: "Design pilot", keys: ["DESIGN_PILOT_MODE"] },
  { id: "trends", label: "Google Trends", keys: ["GOOGLE_TRENDS_ENABLED", "GOOGLE_TRENDS_GEOS"] },
];

function SystemVaultPanel() {
  const [settings, setSettings] = useState<SettingStatus[]>([]);
  const [values, setValues] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [saving, setSaving] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [deleteKey, setDeleteKey] = useState<string | null>(null);
  const [trends, setTrends] = useState<{
    enabled: boolean;
    geos: string[];
    paused: boolean;
    pausedUntil: string | null;
    reason: string | null;
    lastStatus: number | null;
    failStreak: number;
    cached: Array<{ geo: string; at: string; items: number; fresh: boolean }>;
  } | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await apiFetch("/api/settings");
      const data = (await res.json().catch(() => ({}))) as { settings?: SettingStatus[]; error?: string };
      if (!res.ok) {
        setLoadError(data.error || "Could not load settings.");
        setSettings([]);
      } else {
        setLoadError("");
        setSettings(data.settings ?? []);
      }
    } catch {
      setLoadError("Could not load settings.");
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  // Google Trends source status (on/off, geos, paused, last fetch per geo).
  useEffect(() => {
    apiFetch("/api/admin/trends", undefined, { redirectOn401: false })
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { trends?: typeof trends } | null) => setTrends(d?.trends ?? null))
      .catch(() => setTrends(null));
  }, []);

  async function save(key: string, explicit?: string) {
    setSaving(key);
    setNotice(null);
    try {
      const res = await apiFetch("/api/settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ key, value: explicit ?? values[key] ?? "" }),
      });
      const data = (await res.json().catch(() => ({}))) as { settings?: SettingStatus[]; error?: string };
      if (!res.ok) throw new Error(data.error || "Save failed.");
      setSettings(data.settings ?? []);
      setValues((v) => ({ ...v, [key]: "" }));
      setNotice({
        kind: "ok",
        text:
          key === "AI_SHARED_KEY_MODE"
            ? `Shared AI key is now ${(explicit ?? "") === "on" ? "ON" : "OFF"}.`
            : `${key} saved.`,
      });
    } catch (err) {
      setNotice({ kind: "error", text: err instanceof Error ? err.message : "Save failed." });
    } finally {
      setSaving(null);
    }
  }

  if (loading) return <LoadingState label="Loading system vault..." />;
  if (loadError) return <p role="alert" className="rounded-md border border-score-low/30 bg-score-low/10 px-4 py-3 text-sm text-score-low">{loadError}</p>;

  return (
    <div className="flex flex-col gap-4">
      <Card className="flex flex-col gap-2">
        <h2 className="font-serif text-xl font-medium">System vault</h2>
        <p className="text-sm text-muted-foreground">
          App-level API keys and secrets. Values are AES-256-GCM encrypted and never shown back. A saved value overrides the env var; remove it to fall back.
        </p>
        {notice && <p role={notice.kind === "error" ? "alert" : "status"} className={`text-sm ${notice.kind === "error" ? "text-score-low" : "text-score-high"}`}>{notice.text}</p>}
      </Card>
      {trends && (
        <Card className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="label-caps text-muted-foreground">Google Trends source · status</h3>
            <span className={`pill ${!trends.enabled ? "bg-muted text-muted-foreground" : trends.paused ? "bg-score-medium/15 text-score-medium" : "bg-score-high/15 text-score-high"}`}>
              {!trends.enabled ? "Off (kill switch)" : trends.paused ? "Paused" : "On"}
            </span>
          </div>
          <p className="text-sm text-muted-foreground">
            Geos: <span className="font-mono text-foreground">{trends.geos.join(", ") || "KE, US"}</span>
            {" · "}HTTP: <span className="font-mono text-foreground">{trends.lastStatus ?? "—"}</span>
            {trends.paused && trends.pausedUntil ? (
              <>
                {" · "}resumes <span className="font-mono text-foreground">{new Date(trends.pausedUntil).toLocaleString()}</span>
                {trends.reason ? ` (${trends.reason})` : ""}
              </>
            ) : null}
          </p>
          <ul className="flex flex-col gap-0.5">
            {trends.cached.map((c) => (
              <li key={c.geo} className="font-mono text-[11px] text-muted-foreground">
                {c.geo} · {c.at ? `last fetch ${new Date(c.at).toLocaleTimeString()} · ${c.items} item(s)${c.fresh ? "" : " (stale)"}` : "not fetched yet"}
              </li>
            ))}
          </ul>
          <p className="text-[11px] text-muted-foreground">
            On a 429/403 the source pauses itself for 24h and resumes automatically — the crawler, Refine and Hunter keep working on the other sources.
          </p>
        </Card>
      )}
      {SETTING_GROUPS.map((g) => {
        const rows = settings.filter((s) => g.keys.includes(s.key));
        if (rows.length === 0) return null;
        return (
          <Card key={g.id} className="flex flex-col gap-4">
            <h3 className="label-caps text-muted-foreground">{g.label}</h3>
            {rows.map((s) => {
              if (s.key === "AI_SHARED_KEY_MODE") {
                const on = s.value === "on";
                const sharedKeyReady =
                  !!settings.find((x) => x.key === "MEGAHAI_API_KEY")?.configured ||
                  !!settings.find((x) => x.key === "OPENAI_COMPAT_API_KEY")?.configured;
                return (
                  <div key={s.key} className="rounded-md border border-border bg-background p-3">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div>
                        <p className="font-medium text-foreground">{s.label}</p>
                        <p className="font-mono text-[11px] text-muted-foreground">{s.key}</p>
                      </div>
                      <span className={`pill ${on ? "bg-score-high/15 text-score-high" : "bg-score-medium/15 text-score-medium"}`}>{on ? "On" : "Off"}</span>
                    </div>
                    <p className="mt-1 text-sm text-muted-foreground">{s.hint}</p>
                    <div className="mt-2 flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        role="switch"
                        aria-checked={on}
                        aria-label="Shared AI key"
                        disabled={saving === s.key}
                        onClick={() => {
                          if (!on && !sharedKeyReady) {
                            setNotice({ kind: "error", text: "Save the MegahAI API Key or an OpenAI-compatible endpoint key first, then turn the shared AI key on." });
                            return;
                          }
                          void save(s.key, on ? "off" : "on");
                        }}
                        className={`inline-flex min-h-[40px] items-center gap-2 rounded-full border px-3 py-1.5 text-sm font-medium transition-colors ${
                          on
                            ? "border-primary bg-primary text-primary-foreground hover:bg-primary-hover"
                            : "border-border bg-background text-muted-foreground hover:text-foreground"
                        }`}
                      >
                        <span aria-hidden className="material-symbols text-[20px] leading-none">{on ? "toggle_on" : "toggle_off"}</span>
                        {saving === s.key ? "Saving..." : on ? "Shared key ON — click to turn off" : "Shared key OFF — click to turn on"}
                      </button>
                      {!sharedKeyReady && !on && (
                        <span className="text-xs text-muted-foreground">Save the MegahAI API Key or an OpenAI-compatible endpoint key above first.</span>
                      )}
                    </div>
                  </div>
                );
              }
              return (
                <div key={s.key} className="rounded-md border border-border bg-background p-3">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <p className="font-medium text-foreground">{s.label}</p>
                    <p className="font-mono text-[11px] text-muted-foreground">{s.key}</p>
                  </div>
                  <span className={`pill ${s.unreadable ? "bg-score-low/15 text-score-low" : s.fromEnv || s.configured ? "bg-score-high/15 text-score-high" : "bg-score-medium/15 text-score-medium"}`}>{s.unreadable ? "Unreadable" : s.fromEnv ? "From env" : s.configured ? "Set" : "Not set"}</span>
                </div>
                <p className="mt-1 text-sm text-muted-foreground">{s.hint}</p>
                {s.unreadable && (
                  <p className="mt-1 text-xs text-score-low">
                    Saved in the database, but this deployment cannot decrypt it — its AUTH_SECRET differs from the one that saved it (common when two deployments share one database). Enter the value again here, or align AUTH_SECRET and redeploy.
                  </p>
                )}
                <form
                  className="mt-2 flex flex-wrap gap-2"
                  onSubmit={(e) => {
                    e.preventDefault();
                    if ((values[s.key] ?? "").trim() && saving !== s.key) void save(s.key);
                  }}
                >
                  {s.multiline ? (
                    <textarea value={values[s.key] ?? ""} onChange={(e) => setValues((v) => ({ ...v, [s.key]: e.target.value }))} rows={3} placeholder={s.configured ? "Enter new value" : `Enter ${s.label.toLowerCase()}`} className="input-paper min-w-[240px] flex-1 font-mono text-xs" />
                  ) : (
                    <input type={s.secret ? "password" : "text"} name={s.key.toLowerCase()} autoComplete="off" value={values[s.key] ?? ""} onChange={(e) => setValues((v) => ({ ...v, [s.key]: e.target.value }))} placeholder={s.configured ? "Enter new value" : `Enter ${s.label.toLowerCase()}`} className="input-paper min-w-[240px] flex-1 font-mono text-xs" />
                  )}
                  <button type="submit" disabled={saving === s.key || !(values[s.key] ?? "").trim()} className="btn-secondary">{saving === s.key ? "Saving..." : s.configured ? "Replace" : "Save"}</button>
                  {s.configured && <button type="button" onClick={() => setDeleteKey(s.key)} disabled={saving === s.key} className="btn-ghost text-score-low">Remove</button>}
                </form>
                </div>
              );
            })}
          </Card>
        );
      })}
      {deleteKey && (
        <ConfirmDialog
          title={`Remove ${settings.find((s) => s.key === deleteKey)?.label ?? deleteKey}?`}
          message="The app will fall back to the environment variable."
          confirmLabel="Remove key"
          onConfirm={() => { const k = deleteKey; setDeleteKey(null); setValues((v) => ({ ...v, [k]: "" })); void save(k, ""); }}
          onCancel={() => setDeleteKey(null)}
        />
      )}
    </div>
  );
}

function DiagnosticsPanel() {
  const [to, setTo] = useState("");
  const [status, setStatus] = useState("");
  const [sending, setSending] = useState(false);
  const [usage, setUsage] = useState<{ used: number; quota: number } | null>(null);
  const [settings, setSettings] = useState<SettingStatus[]>([]);

  useEffect(() => {
    apiFetch("/api/usage").then((r) => r.json()).then((d: { used?: number; quota?: number }) => {
      if (typeof d.used === "number" && typeof d.quota === "number") setUsage({ used: d.used, quota: d.quota });
    }).catch(() => {});
    apiFetch("/api/settings").then((r) => r.json()).then((d: { settings?: SettingStatus[] }) => setSettings(d.settings ?? [])).catch(() => {});
  }, []);

  async function send() {
    if (!to.trim()) { setStatus("Enter an email address."); return; }
    setSending(true);
    setStatus("");
    try {
      const res = await apiFetch("/api/admin/test-email", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ to: to.trim() }),
      });
      const d = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      setStatus(d.ok ? "Test email sent - check the inbox (and spam)." : `Failed: ${d.error || "unknown error"}`);
    } catch {
      setStatus("Failed - try again.");
    } finally {
      setSending(false);
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <Card className="flex flex-col gap-3">
        <h2 className="font-serif text-xl font-medium">Test email delivery</h2>
        <p className="text-sm text-muted-foreground">Verify your Resend setup. The default sender only delivers to your Resend account email; use a verified domain for others.</p>
        <div className="flex flex-wrap gap-2">
          <input type="email" autoComplete="email" value={to} onChange={(e) => setTo(e.target.value)} placeholder="you@example.com" className="input-paper min-h-[40px] max-w-sm flex-1" />
          <button type="button" onClick={() => void send()} disabled={sending} className="btn-primary min-h-[40px]">{sending ? "Sending..." : "Send test"}</button>
        </div>
        {status && <p className="text-sm text-muted-foreground" role="status">{status}</p>}
      </Card>
      <Card className="flex flex-col gap-2">
        <h2 className="font-serif text-xl font-medium">Configured status</h2>
        {usage && <p className="text-sm text-muted-foreground">AI usage (24h): <span className="font-mono text-foreground">{usage.used} / {usage.quota}</span></p>}
        <ul className="space-y-1 text-sm">
          {settings.map((s) => (
            <li key={s.key} className="flex justify-between gap-3 border-b border-border py-1 last:border-0">
              <span className="font-mono text-xs text-muted-foreground">{s.key}</span>
              <span className={s.unreadable ? "text-score-low" : s.configured ? "text-score-high" : "text-score-medium"}>{s.unreadable ? "Unreadable — AUTH_SECRET mismatch?" : s.fromEnv ? "From env" : s.configured ? "Configured" : "Not set"}</span>
            </li>
          ))}
        </ul>
      </Card>
    </div>
  );
}

export default function AdminSettings({ tab }: { tab: string }) {
  const [data, setData] = useState<Overview | null>(null);
  const [error, setError] = useState("");
  const [forbidden, setForbidden] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await apiFetch("/api/admin/overview");
      if (res.status === 401) return;
      if (res.status === 403) { setForbidden(true); return; }
      const json = (await res.json().catch(() => ({}))) as Overview;
      if (!res.ok) throw new Error("load failed");
      setData(json);
      setError("");
    } catch {
      setError("Could not load the admin overview. Check your connection and reload.");
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  if (forbidden) {
    return <p role="alert" className="rounded-md border border-score-low/30 bg-score-low/10 px-4 py-3 text-sm text-score-low">Admin access required.</p>;
  }
  if (error && !data) {
    return <p role="alert" className="rounded-md border border-score-low/30 bg-score-low/10 px-4 py-3 text-sm text-score-low">{error}</p>;
  }

  const reload = async () => { await load(); };
  return (
    <div className="flex flex-col gap-4">
      {error && <p role="alert" className="rounded-md border border-score-low/30 bg-score-low/10 px-4 py-3 text-sm text-score-low">{error}</p>}
      {tab === "admin-overview" && <OverviewPanel data={data} reload={reload} />}
      {tab === "admin-users" && <UsersPanel data={data} reload={reload} setError={setError} />}
      {tab === "admin-maintenance" && <MaintenancePanel data={data} reload={reload} setError={setError} />}
      {tab === "admin-system" && <SystemVaultPanel />}
      {tab === "admin-diagnostics" && <DiagnosticsPanel />}
    </div>
  );
}
