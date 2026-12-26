"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { apiFetch } from "@/lib/api";
import BuildProgressCard from "@/components/BuildProgressCard";
import { usePageTitle } from "@/lib/usePageTitle";

type P = { id: string; name: string; repoFullName?: string | null; repoUrl?: string | null };

export default function BuildProgressPage() {
  usePageTitle("Build Progress");
  const [projects, setProjects] = useState<P[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    (async () => {
      try {
        const res = await apiFetch("/api/projects?limit=100");
        if (!res.ok) throw new Error("Could not load projects.");
        const data = await res.json();
        const list: P[] = Array.isArray(data) ? data : data.projects ?? [];
        setProjects(list.filter((p) => p.repoFullName && p.repoUrl));
      } catch (e) { setError(e instanceof Error ? e.message : "Could not load."); }
    })();
  }, []);
  return (
    <main className="mx-auto w-full max-w-4xl px-4 py-8">
      <h1 className="text-2xl font-bold">Build Progress</h1>
      <p className="mt-1 text-sm text-muted-foreground">Live from GitHub: TASKS checkboxes, latest REPORTS, last commit. Progress moves when your builder pushes.</p>
      {error && <p className="mt-6 text-sm text-red-400">{error}</p>}
      {projects === null && !error && <p className="mt-6 text-sm text-muted-foreground">Loading…</p>}
      {projects !== null && projects.length === 0 && (
        <p className="mt-6 text-sm text-muted-foreground">No repo linked yet. Export a project to GitHub first — <Link className="underline" href="/projects">Projects</Link></p>
      )}
      <div className="mt-6 flex flex-col gap-6">
        {projects?.map((p) => (
          <section key={p.id}>
            <h2 className="mb-2 text-lg font-semibold">{p.name}</h2>
            <BuildProgressCard projectId={p.id} repoFullName={p.repoFullName!} repoUrl={p.repoUrl!} />
          </section>
        ))}
      </div>
    </main>
  );
}
