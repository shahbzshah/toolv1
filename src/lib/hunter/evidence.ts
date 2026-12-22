/**
 * Evidence packet (plan items 2–12, minus the deferred set).
 *
 * The packet is the ONLY thing the LLM scorecard ever sees. Every number
 * in it was computed in code from Play data, snapshot history, or HN
 * counts. The packet is cached per opportunity for 7 days (NicheEvidence)
 * so review mining and detail refetches don't run on every page view.
 *
 * DEFERRED BY PLAN — do NOT build here: ad intelligence, SDK analysis,
 * demographics, revenue modelling. Those need paid-panel data and add
 * little to a pre-build decision for a solo dev.
 */

import { prisma } from "@/lib/db";
import { fetchReviews, appDetails } from "./scraper";
import type { AppDetail } from "./scoring";
import { auditWedge, type WedgeAudit } from "./wedge";
import { computeVelocity, isRisingApp, type Velocity } from "./snapshots";
import { monetisationStrip, type MonetisationStrip } from "./monetisation";
import { mineReviews, type ReviewMining } from "./reviewMining";
import { estimateDownloads, type DownloadRange } from "./estimates";
import { compositeScore, type CompositeResult } from "./composite";
import { trendSlope, type TrendSlope } from "./trend";
import { daysSince, parsePlayDate } from "./dates";

export const EVIDENCE_TTL_MS = 7 * 24 * 3600 * 1000;

/** Standing unknowns: Play data can never answer these. Each entry names
 *  where the number can actually be obtained (own analytics, benchmarks,
 *  or paid panels) so the gap is actionable, not just admitted. */
export const STANDING_UNKNOWNS = [
  "Retention (will users stay past day 30?) — not in Play data. From your own analytics after launch (Firebase / Play Console); free category curves in RevenueCat's State of Subscription report; competitor retention only via paid panels (Sensor Tower / data.ai), directional only.",
  "DAU/MAU and real active users — installs are cumulative, not active. Measure your own with Firebase/Mixpanel post-launch; competitor actives are modelled estimates (Sensor Tower / data.ai, paid). Free proxies already in this packet: install and review velocity.",
  "CAC / LTV and ad efficiency — no spend or revenue data is public. Your own numbers: ad accounts + attribution (AppsFlyer/Adjust) for CAC, RevenueCat / Play Billing for LTV. Free benchmarks: RevenueCat State of Subscription and Business of Apps CPI reports.",
  "Real revenue for any competitor — Play never publishes it; any $/mo figure elsewhere is a model, not a fact. Closest sources: Sensor Tower / data.ai paid revenue estimates, Similarweb traffic (free tier), or public filings for listed companies — treat all of them as ranges.",
];

const WEDGE_SUFFIX: Record<string, string> = {
  ads: "no ads",
  offline: "offline",
  pricing: "free",
  performance: "lightweight",
  privacy: "private",
  sync_data_loss: "sync",
};

export function slugifyTitle(title: string): string {
  return (
    title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 80) || "app"
  );
}

export interface EvidencePacket {
  version: number;
  opportunityId: string;
  appId: string;
  title: string;
  keyword: string;
  computedAt: string;
  asOf: string;
  wedge: WedgeAudit;
  velocity: Velocity;
  isRising: boolean;
  monetisation: MonetisationStrip;
  mining: ReviewMining | null;
  miningNote: string | null;
  freshness: {
    daysSinceUpdate: number | null;
    recentAvg: number | null;
    recentDelta: number | null;
    versionBreak: string | null;
    developerReplyRate: number | null;
  };
  trend: TrendSlope;
  range: DownloadRange | null;
  composite: CompositeResult;
  /** Dated ratings-count series for the trend sparkline. */
  snapshots: { day: string; ratingsCount: number | null }[];
  crossChecks: { appBrainUrl: string; appTrendKitUrl: string };
  unknowns: string[];
}

type OppRow = {
  id: string;
  appId: string;
  title: string;
  rating: number | null;
  installs: string | null;
  installsMin: bigint | null;
  reviewsCount: bigint | null;
  score: number;
  category: string | null;
  genreId?: string | null;
  playUpdated: string | null;
  breakdown: string | null;
  scanJob: { keyword: string } | null;
};

function legacyGapFrom(breakdown: string | null): number | null {
  if (!breakdown) return null;
  try {
    const b = JSON.parse(breakdown);
    return typeof b?.legacyGapScore === "number" ? b.legacyGapScore : null;
  } catch {
    return null;
  }
}

/**
 * Build a fresh packet. Best-effort throughout: a failed Play fetch degrades
 * that section to null/unknown, never to a guessed number, and never fails
 * the whole packet.
 */
export async function buildEvidencePacket(opp: OppRow): Promise<EvidencePacket> {
  const keyword = opp.scanJob?.keyword ?? "";
  const now = new Date();
  const asOf = now.toISOString().slice(0, 10);

  // Peer opportunities from the same scan (for the wedge audit).
  let peers: OppRow[] = [];
  try {
    const jobId = (
      await prisma.opportunity.findUnique({
        where: { id: opp.id },
        select: { scanJobId: true },
      })
    )?.scanJobId;
    if (jobId) {
      const rows = await prisma.opportunity.findMany({
        where: { scanJobId: jobId },
        orderBy: { score: "desc" },
        take: 20,
        include: { scanJob: { select: { keyword: true } } },
      });
      peers = rows as unknown as OppRow[];
    }
  } catch (err) {
    console.warn("[evidence] peer lookup failed:", err);
  }

  // Intake rows (upload / link / own-idea) have no same-scan peers: their
  // research run stored the ranked top-10 competitors in the breakdown
  // as intakePeers. Use those so the wedge audit, mining and monetisation
  // strip run on real competitors instead of degrading to empty.
  if (peers.length < 2) {
    try {
      const b = JSON.parse(opp.breakdown ?? "") as {
        intakePeers?: {
          appId: string;
          title: string;
          rating: number | null;
          reviewsCount: number | null;
          installsMin: number | null;
        }[];
      };
      if (Array.isArray(b.intakePeers) && b.intakePeers.length) {
        peers = b.intakePeers.map((p) => ({
          id: p.appId,
          appId: p.appId,
          title: p.title,
          rating: p.rating,
          installs: null,
          installsMin: p.installsMin != null ? BigInt(p.installsMin) : null,
          reviewsCount: p.reviewsCount != null ? BigInt(p.reviewsCount) : null,
          score: 0,
          category: null,
          playUpdated: null,
          breakdown: null,
          scanJob: { keyword },
        }));
      }
    } catch {
      // ignore — packet degrades to the no-peer path below
    }
  }

  // Snapshots -> velocity.
  let snapRows: { day: string; ratingsCount: bigint | null; installsMin: bigint | null; categoryRank: number | null; score: number | null }[] = [];
  try {
    snapRows = await prisma.appSnapshot.findMany({
      where: { appId: opp.appId },
      orderBy: { day: "asc" },
      select: { day: true, ratingsCount: true, installsMin: true, categoryRank: true, score: true },
    });
  } catch (err) {
    console.warn("[evidence] snapshot lookup failed:", err);
  }
  const velocity = computeVelocity(snapRows);
  const rising = isRisingApp(velocity);

  // Fresh details for self + top peers (bounded, parallel) so the
  // monetisation strip and freshness use current Play data.
  const peerApps = peers.filter((p) => p.appId !== opp.appId).slice(0, 5);
  let selfDetail: AppDetail | null = null;
  let peerDetails: AppDetail[] = [];
  try {
    const ids = [opp.appId, ...peerApps.map((p) => p.appId)];
    const details = await Promise.all(ids.map((id) => appDetails(id)));
    selfDetail = details[0];
    peerDetails = details.slice(1).filter((d): d is AppDetail => !!d);
  } catch (err) {
    console.warn("[evidence] detail refetch failed:", err);
  }

  // Wedge audit from stored peer rows (no extra fetch needed).
  const wedgePeers = peers.slice(0, 10).map((p) => ({
    appId: p.appId,
    title: p.title,
    rating: p.rating,
    reviewsCount: p.reviewsCount != null ? Number(p.reviewsCount) : null,
    installsMin: p.installsMin != null ? Number(p.installsMin) : null,
  }));

  // Review mining: self + top 2 competitors, newest 100 each, capped.
  let mining: ReviewMining | null = null;
  let miningNote: string | null = null;
  try {
    const mineTargets = [
      { appId: opp.appId, title: opp.title },
      ...peerApps.slice(0, 2).map((p) => ({ appId: p.appId, title: p.title })),
    ];
    const mined = await Promise.all(
      mineTargets.map(async (t) => ({
        ...t,
        reviews: await fetchReviews(t.appId, 100),
      }))
    );
    const withReviews = mined.filter((m) => m.reviews.length > 0);
    if (withReviews.length === 0) {
      miningNote = "No reviews could be fetched for this niche right now — themes and recent-vs-lifetime rating are unavailable until Play answers.";
    } else {
      mining = mineReviews(withReviews, opp.rating);
      if (withReviews.length < mineTargets.length) {
        miningNote = `Reviews fetched for ${withReviews.length} of ${mineTargets.length} apps; themes cover only those apps.`;
      }
    }
  } catch (err) {
    console.warn("[evidence] review mining failed:", err);
    miningNote = "Review mining failed for this niche — themes are unavailable.";
  }

  // Suggested wedge keywords: audited keyword + theme-derived long-tails.
  const suggested: string[] = [];
  if (mining) {
    for (const theme of mining.themes.slice(0, 3)) {
      const suffix = WEDGE_SUFFIX[theme.key];
      if (suffix && keyword) suggested.push(`${keyword} ${suffix}`);
    }
  }
  const wedge = auditWedge(keyword, wedgePeers, suggested);

  // Monetisation strip (fresh details when available, else stored rows).
  const selfForStrip: AppDetail = selfDetail ?? {
    appId: opp.appId,
    title: opp.title,
  };
  const strip = monetisationStrip(selfForStrip, peerDetails);

  const playUpdated = selfDetail?.updated ?? opp.playUpdated ?? null;
  const days = daysSince(parsePlayDate(playUpdated));
  const freshness = {
    daysSinceUpdate: days,
    recentAvg: mining?.recentAvg ?? null,
    recentDelta: mining?.recentDelta ?? null,
    versionBreak: mining?.versionBreak ?? null,
    developerReplyRate: mining?.developerReplyRate ?? null,
  };

  const trend = await trendSlope(keyword, velocity);
  const range = estimateDownloads(velocity.perDay, selfDetail?.genreId ?? opp.category);

  const composite = compositeScore({
    medianRatings: wedge.medianRatings,
    wedge,
    mining,
    recentDelta: mining?.recentDelta ?? null,
    velocity,
    ageDays: velocity.ageDays,
    monetisation: strip,
    playUpdated,
    ratingsCount: opp.reviewsCount != null ? Number(opp.reviewsCount) : null,
    reviewSample: mining?.fetched ?? 0,
    snapshotDays: snapRows.length,
    legacyGapScore: legacyGapFrom(opp.breakdown),
  });

  return {
    version: 1,
    opportunityId: opp.id,
    appId: opp.appId,
    title: opp.title,
    keyword,
    computedAt: now.toISOString(),
    asOf,
    wedge,
    velocity,
    isRising: rising,
    monetisation: strip,
    mining,
    miningNote,
    freshness,
    trend,
    range,
    composite,
    snapshots: snapRows.map((s) => ({
      day: s.day,
      ratingsCount: s.ratingsCount != null ? Number(s.ratingsCount) : null,
    })),
    crossChecks: {
      // Intake rows are ideas, not Play apps: an AppBrain app page would
      // 404 on the synthetic appId, so link the Play search for the
      // keyword instead — a real page the user can check by hand.
      appBrainUrl: opp.appId.startsWith("intake:")
        ? `https://play.google.com/store/search?q=${encodeURIComponent(keyword)}&c=apps`
        : `https://www.appbrain.com/app/${slugifyTitle(opp.title)}/${opp.appId}`,
      // AppTrendKit is iOS-focused; link its free keyword difficulty
      // checker as a manual keyword sense-check, not an app page.
      appTrendKitUrl: "https://www.apptrendkit.com/tools/keyword-difficulty-checker",
    },
    unknowns: STANDING_UNKNOWNS,
  };
}

// A failed build is remembered for this long, so repeated / concurrent reads
// return the recorded failure quickly instead of re-running a slow failing
// build. After the window (or on a forced refresh) the build is retried.
const EVIDENCE_RETRY_MS = 10 * 60 * 1000;

/** Marker stored in the cache row when a build fails (never an EvidencePacket). */
interface FailedEvidence {
  __stale: true;
  error: string;
  at: string;
}

function failureMarker(err: unknown): FailedEvidence {
  return {
    __stale: true,
    at: new Date().toISOString(),
    error: err instanceof Error ? err.message : String(err),
  };
}

export interface EvidenceResult {
  packet: EvidencePacket | null;
  /** Why the packet is missing (recorded failure), when known. */
  error?: string;
}

/**
 * Cached packet + failure report.
 *
 * Returns the stored packet when fresh (< 7 days), else builds + stores a
 * new one. A failed build is recorded in the cache row (`{ __stale, error,
 * at }`) instead of being swallowed into a bare null — reads inside the
 * retry window surface the recorded error without rebuild storms. `force`
 * rebuilds regardless. Never throws.
 */
export async function getEvidencePacketDetailed(
  opportunityId: string,
  opts: { force?: boolean } = {}
): Promise<EvidenceResult> {
  try {
    if (!opts.force) {
      const cached = await prisma.nicheEvidence.findUnique({
        where: { opportunityId },
      });
      if (cached) {
        const age = Date.now() - cached.computedAt.getTime();
        let parsed: unknown = null;
        try {
          parsed = JSON.parse(cached.packet);
        } catch {
          // corrupt cache — rebuild below
        }
        if (parsed && (parsed as FailedEvidence).__stale === true) {
          const marker = parsed as FailedEvidence;
          if (age < EVIDENCE_RETRY_MS) {
            console.warn(`[evidence] cached failure for ${opportunityId}: ${marker.error}`);
            return { packet: null, error: marker.error };
          }
          // Retry window passed — rebuild below.
        } else if (parsed && age < EVIDENCE_TTL_MS) {
          return { packet: parsed as EvidencePacket };
        }
      }
    }
    const opp = await prisma.opportunity.findUnique({
      where: { id: opportunityId },
      include: { scanJob: { select: { keyword: true } } },
    });
    if (!opp) return { packet: null, error: "Opportunity not found" };

    let packet: EvidencePacket;
    try {
      packet = await buildEvidencePacket(opp as unknown as OppRow);
    } catch (buildErr) {
      console.warn("[evidence] build failed:", buildErr);
      const marker = failureMarker(buildErr);
      await prisma.nicheEvidence
        .upsert({
          where: { opportunityId },
          create: { opportunityId, packet: JSON.stringify(marker), computedAt: new Date() },
          update: { packet: JSON.stringify(marker), computedAt: new Date() },
        })
        .catch(() => {
          /* recording the failure is best-effort */
        });
      return { packet: null, error: marker.error };
    }

    await prisma.nicheEvidence.upsert({
      where: { opportunityId },
      create: { opportunityId, packet: JSON.stringify(packet) },
      update: { packet: JSON.stringify(packet), computedAt: new Date() },
    });
    return { packet };
  } catch (err) {
    console.warn("[evidence] getEvidencePacket failed:", err);
    return {
      packet: null,
      error: err instanceof Error ? err.message : "Evidence build failed",
    };
  }
}

/**
 * Cached packet (packet | null) — kept for callers that only need the
 * packet (AI analysis). Failure detail is available via
 * getEvidencePacketDetailed.
 */
export async function getEvidencePacket(
  opportunityId: string,
  opts: { force?: boolean } = {}
): Promise<EvidencePacket | null> {
  const res = await getEvidencePacketDetailed(opportunityId, opts);
  return res.packet;
}
