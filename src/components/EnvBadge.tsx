"use client";

import { useEffect, useState } from "react";

/**
 * Environment chip: shows which host/environment this tab is talking to
 * ("production · thetool.megahent.cv", "preview · …vercel.app", "local · …").
 * Non-production hosts get an amber warning tone so nobody mistakes a preview
 * or a local dev server (often sharing a database) for the live app.
 */
export default function EnvBadge() {
  const [host, setHost] = useState("");
  useEffect(() => {
    setHost(window.location.hostname);
  }, []);
  if (!host) return null;
  const env = /^(localhost|127\.0\.0\.1|0\.0\.0\.0)$/.test(host) || host.endsWith(".local")
    ? "local"
    : host === "thetool.megahent.cv"
      ? "production"
      : host.endsWith(".vercel.app")
        ? "preview"
        : "custom host";
  const prod = env === "production";
  return (
    <span
      className={`ml-auto inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 font-mono text-[11px] ${
        prod
          ? "border-border bg-background text-muted-foreground"
          : "border-score-medium/40 bg-score-medium/10 text-score-medium"
      }`}
      title="The environment and host this tab is connected to"
    >
      <span
        className={`h-1.5 w-1.5 rounded-full ${prod ? "bg-score-high" : "bg-score-medium"}`}
        aria-hidden="true"
      />
      {env}
      <span className="text-muted-foreground">· {host}</span>
    </span>
  );
}
