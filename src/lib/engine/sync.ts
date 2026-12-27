import { prisma } from "@/lib/db";
import { getGitHubConnection } from "@/lib/github-connection";
import { fetchSourceItems } from "./adapters.ts";
import { autoAnalyzeTopNewDetailed } from "./analyze.ts";
import { decryptEngineConfig, ensureEngineConfigs } from "./config.ts";
import { getUserPreferences } from "@/lib/user-preferences";
import { trackEvent } from "@/lib/analytics";
import { normalizeEngineItem } from "./normalize.ts";
import {
  buildIdeaBrief,
  isAppWebIdeaSignal,
} from "./idea.ts";
import { computeSignalScore } from "./score.ts";
import { mergeTrendMetrics, parseTrendHistory } from "./trends-parse.ts";
import { reapStaleEngineRuns } from "./reaper.ts";
import {
  ENGINE_SOURCE_MAP,
  isEngineSourceKey,
  type EngineSourceKey,
} from "./sources.ts";

export type EngineRunSummary = {
  id: string;
  sourceKey: string;
  label: string;
  status: string;
  found: number;
  inserted: number;
  updated: number;
  analyzed: number;
  error: string | null;
};

export type EngineSyncResult = {
  ok: boolean;
  sources: EngineRunSummary[];
  analyzed: number;
  analysisCap: number;
  skippedAnalysisReason: "cap" | "unverified" | "quota" | "error" | null;
};

export async function syncUserEngine(
  userId: string,
  opts: { sourceKeys?: string[]; now?: Date } = {}
): Promise<EngineSyncResult> {
  // Stale-run guard: a run left "running" by a dead request (client abort,
  // killed function) is failed BEFORE new runs are created, so no row can sit
  // in "running" forever. The row is kept for the audit trail.
  await reapStaleEngineRuns({ userId, now: opts.now });
  const configs = await ensureEngineConfigs(userId);
  const requested = Array.isArray(opts.sourceKeys)
    ? opts.sourceKeys.filter(isEngineSourceKey)
    : null;
  const selected = configs.filter(
    (c) =>
      c.enabled &&
      isEngineSourceKey(c.sourceKey) &&
      (!requested || requested.length === 0 || requested.includes(c.sourceKey))
  );
  const githubConn = await getGitHubConnection(userId).catch(() => null);
  const prefs = await getUserPreferences(userId);
  const feedbackItems = await prisma.engineItem
    .findMany({
      where: {
        userId,
        status: { in: ["saved", "dismissed"] },
        tags: { not: null },
        updatedAt: { gte: new Date(Date.now() - 60 * 24 * 60 * 60 * 1000) },
      },
      orderBy: { updatedAt: "desc" },
      take: 200,
      select: { tags: true, status: true },
    })
    .catch(() => []);
  const tagWeights = new Map<string, number>();
  for (const row of feedbackItems) {
    let tags: unknown = [];
    try {
      tags = JSON.parse(row.tags ?? "[]");
    } catch {
      tags = [];
    }
    if (!Array.isArray(tags)) continue;
    const delta = row.status === "saved" ? 1 : -1;
    for (const raw of tags) {
      const tag = String(raw).trim().toLowerCase();
      if (!tag) continue;
      tagWeights.set(tag, Math.max(-3, Math.min(3, (tagWeights.get(tag) ?? 0) + delta)));
    }
  }
  const runs: EngineRunSummary[] = [];
  let totalAnalyzed = 0;
  let analysisBudget = prefs.engineAnalyzePerRun;
  let skippedAnalysisReason: EngineSyncResult["skippedAnalysisReason"] = null;
  const includeTopics = prefs.engineTopics;
  const excludeTopics = prefs.engineExclude;
  const matchesTopics = (text: string): boolean => {
    const hay = text.toLowerCase();
    if (excludeTopics.some((kw) => hay.includes(kw))) return false;
    if (includeTopics.length === 0) return true;
    return includeTopics.some((kw) => hay.includes(kw));
  };

  for (const cfg of selected) {
    const sourceKey = cfg.sourceKey as EngineSourceKey;
    const meta = ENGINE_SOURCE_MAP[sourceKey];
    const now = opts.now ?? new Date();
    const run = await prisma.engineSourceRun.create({
      data: { userId, sourceKey, status: "running" },
      select: { id: true },
    });

    try {
      const stored = await decryptEngineConfig(cfg.configEnc);
      const fetched = await fetchSourceItems(sourceKey, {
        userId,
        token: stored.token ?? null,
        githubToken: githubConn?.token ?? stored.token ?? null,
        now,
      });

      // Normalize + dedupe within this batch.
      const batch = new Map<string, ReturnType<typeof normalizeEngineItem>>();
      for (const raw of fetched) {
        if (!raw?.title || !raw?.url) continue;
        const normalized = normalizeEngineItem({ ...raw, sourceKey });
        if (!normalized.canonicalHash || !normalized.url) continue;
        // Strict app / web-app idea filter — drops generic news/essays.
        if (!isAppWebIdeaSignal(normalized)) continue;
        const brief = buildIdeaBrief(normalized);
        normalized.platformHint = brief.platform;
        normalized.tags = [...new Set([...(normalized.tags ?? []), ...brief.tags])].slice(0, 10);
        if (!matchesTopics([normalized.title, normalized.summary ?? "", ...(normalized.tags ?? [])].join(" "))) {
          continue;
        }
        if (!batch.has(normalized.canonicalHash)) batch.set(normalized.canonicalHash, normalized);
      }
      const items = [...batch.values()].slice(0, 30);
      const hashes = items.map((i) => i.canonicalHash);
      const existing = hashes.length
        ? await prisma.engineItem.findMany({
            where: { userId, canonicalHash: { in: hashes } },
            // Google Trends needs the stored history to derive the day-over-day
            // growth label (same query across days = one idea, history appended).
            select: { canonicalHash: true, metrics: sourceKey === "google-trends" },
          })
        : [];
      const existingSet = new Set(existing.map((e) => e.canonicalHash));
      const prevTrendMetrics = new Map<string, string | null>();
      if (sourceKey === "google-trends") {
        for (const row of existing as Array<{ canonicalHash: string; metrics?: string | null }>) {
          prevTrendMetrics.set(row.canonicalHash, row.metrics ?? null);
        }
      }
      let inserted = 0;
      let updated = 0;

      for (const rawItem of items) {
        let item = rawItem;
        if (sourceKey === "google-trends") {
          // Merge today's traffic buckets with the stored history BEFORE
          // scoring, so the growth label (and its boost) is the real jump.
          const prevRaw = prevTrendMetrics.get(rawItem.canonicalHash) ?? null;
          let prevObj: Record<string, unknown> | null = null;
          if (prevRaw) {
            try {
              prevObj = JSON.parse(prevRaw) as Record<string, unknown>;
            } catch {
              prevObj = null;
            }
          }
          const candidates = parseTrendHistory(rawItem.metrics?.history).map((p) => ({
            geo: p.g,
            traffic: p.t,
            trafficLabel: String(rawItem.metrics?.trafficLabel ?? ""),
            date: p.d,
          }));
          // `weak` (news-spike fallback) must survive the history merge.
          const merged = mergeTrendMetrics(prevObj, candidates);
          merged.weak = Number(rawItem.metrics?.weak ?? 0) === 1 ? 1 : 0;
          item = { ...rawItem, metrics: merged };
        }
        const baseScore = computeSignalScore(item, now.getTime());
        const tagsForScore = (item.tags ?? []).map((t) => t.toLowerCase());
        const affinity = tagsForScore.length
          ? tagsForScore.reduce((sum, t) => sum + (tagWeights.get(t) ?? 0), 0) / tagsForScore.length
          : 0;
        const score = Math.max(0, Math.min(100, baseScore + affinity * 4));
        const brief = buildIdeaBrief(item);
        const values = {
          sourceKey,
          externalId: item.externalId ?? null,
          type: item.type ?? "signal",
          title: item.title,
          url: item.url,
          summary: item.summary ?? null,
          author: item.author ?? null,
          publishedAt: item.publishedAt ?? null,
          tags: JSON.stringify(item.tags ?? []),
          metrics: JSON.stringify(item.metrics ?? {}),
          platformHint: brief.platform,
          signalScore: score,
          ideaBrief: JSON.stringify(brief),
          fetchedAt: now,
        };
        await prisma.engineItem.upsert({
          where: { userId_canonicalHash: { userId, canonicalHash: item.canonicalHash } },
          create: { userId, canonicalHash: item.canonicalHash, ...values },
          update: values,
        });
        if (existingSet.has(item.canonicalHash)) updated++;
        else {
          inserted++;
          existingSet.add(item.canonicalHash);
        }
      }

      let analyzed = 0;
      if (cfg.autoAnalyze && cfg.topN > 0 && !skippedAnalysisReason) {
        if (analysisBudget <= 0) {
          skippedAnalysisReason = "cap";
        } else {
          const outcome = await autoAnalyzeTopNewDetailed(
            userId,
            sourceKey,
            Math.min(cfg.topN, analysisBudget)
          );
          analyzed = outcome.analyzed;
          totalAnalyzed += analyzed;
          analysisBudget = Math.max(0, analysisBudget - analyzed);
          if (outcome.stoppedReason) skippedAnalysisReason = outcome.stoppedReason;
        }
      }

      await recordSourceHealth(sourceKey, "ok", null);
      await trackEvent({
        userId,
        name: "engine_sync_completed",
        sourceKey,
        props: { found: fetched.length, inserted, updated, analyzed },
      });

      await prisma.engineSourceRun.update({
        where: { id: run.id },
        data: {
          status: "ok",
          found: fetched.length,
          inserted,
          updated,
          analyzed,
          finishedAt: new Date(),
        },
      });
      await prisma.engineSourceConfig
        .update({ where: { id: cfg.id }, data: { lastSyncedAt: new Date() } })
        .catch(() => {});
      runs.push({
        id: run.id,
        sourceKey,
        label: meta.label,
        status: "ok",
        found: fetched.length,
        inserted,
        updated,
        analyzed,
        error: null,
      });
    } catch (err) {
      const message =
        err instanceof Error ? err.message.slice(0, 300) : "Source fetch failed.";
      await prisma.engineSourceRun.update({
        where: { id: run.id },
        data: { status: "error", error: message, finishedAt: new Date() },
      });
      await prisma.engineSourceConfig
        .update({ where: { id: cfg.id }, data: { lastSyncedAt: new Date() } })
        .catch(() => {});
      await recordSourceHealth(sourceKey, "error", message);
      await trackEvent({
        userId,
        name: "engine_sync_failed",
        sourceKey,
        props: { error: message.slice(0, 120) },
      });
      runs.push({
        id: run.id,
        sourceKey,
        label: meta.label,
        status: "error",
        found: 0,
        inserted: 0,
        updated: 0,
        analyzed: 0,
        error: message,
      });
    }
  }

  return {
    ok: true,
    sources: runs,
    analyzed: totalAnalyzed,
    analysisCap: prefs.engineAnalyzePerRun,
    skippedAnalysisReason,
  };
}

async function recordSourceHealth(
  sourceKey: string,
  status: "ok" | "error",
  error: string | null
): Promise<void> {
  const codeMatch = error?.match(/\b(4\d\d|5\d\d)\b/);
  const httpStatus = status === "ok" ? 200 : codeMatch ? Number(codeMatch[1]) : null;
  try {
    await prisma.engineSourceHealth.upsert({
      where: { sourceKey },
      create: { sourceKey, status, httpStatus, lastError: error?.slice(0, 200) ?? null },
      update: {
        status,
        httpStatus,
        lastError: error?.slice(0, 200) ?? null,
        checkedAt: new Date(),
      },
    });
  } catch {
    // health is advisory; never fail a sync over it
  }
}
