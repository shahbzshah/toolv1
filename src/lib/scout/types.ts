/**
 * Shared shapes for the Scout feature (the crawler chat blended into The-Tool).
 * Client-safe: no node imports here.
 */

/** One numbered web source from the research pipeline (client-safe shape). */
export type SourceRef = { id: number; title: string; url: string; domain: string };

/** One researcher agent's live state in the research team (client-safe shape). */
export type ResearchAgent = {
  id: string;
  label: string;
  state: "queued" | "searching" | "reading" | "analysing" | "done" | "failed";
  note?: string;
  findings?: number;
  round?: number;
};

/** One agent on the idea-review panel (client-safe shape; same states as ResearchAgent). */
export type IdeaReviewAgent = {
  id: string;
  label: string;
  state: "queued" | "searching" | "reading" | "analysing" | "done" | "failed";
  note?: string;
  /** Claims this specialist returned (shown as "N claims" when done). */
  findings?: number;
};

export type IdeaReviewClaim = { text: string; sources: number[] };

export type IdeaReviewFeature = {
  action: "add" | "cut" | "keep";
  feature: string;
  why: string;
  sources: number[];
};

export type IdeaReviewVerdict = "go" | "caution" | "stop";

export type IdeaReviewAgentResult = {
  id: string;
  label: string;
  lens: string;
  verdict: IdeaReviewVerdict;
  summary: string;
  claims: IdeaReviewClaim[];
  features: IdeaReviewFeature[];
  questions: string[];
};

export type IdeaReviewDisagreement = {
  topic: string;
  sides: { agent: string; view: string }[];
};

/** One founder answer to one of the panel's open questions (Phase 3). */
export type IdeaReviewAnswer = { question: string; answer: string };

/** Full result of one panel run (stored on OpportunityReview/EngineReview.content). */
export type IdeaReview = {
  generatedAt: string;
  headline: string;
  verdict: IdeaReviewVerdict;
  agents: IdeaReviewAgentResult[];
  featurePlan: IdeaReviewFeature[];
  disagreements: IdeaReviewDisagreement[];
  questions: string[];
  sources: SourceRef[];
  /** 1-based plan revision: 1 = first panel run, 2+ = re-planned after answers. */
  revision?: number;
  /** Lead-written 2-3 sentence product pitch (what it is, who, why, how it earns). */
  pitch?: string;
  /** Founder answers folded into this revision (all of them, cumulative). */
  answers?: IdeaReviewAnswer[];
  /** What the lead changed in this revision because of the answers. */
  changes?: string[];
  /** Specialists that didn't answer this run (partial panel) — shown in the UI. */
  missed?: { label: string; reason: string }[];
};

export type DigestReason = { key: string; value: number; reason: string };

export type DigestEntry = {
  rank: number;
  title: string;
  total: number;
  scores: { pain: number; money: number; build: number; kenya: number };
  buildSize: string;
  sourceLabel: string;
  url: string;
  stats: string;
  summary: string[];
  reasons: DigestReason[];
  why: string;
  family: string;
};

export type DigestMeta = {
  day: string;
  run: string;
  candidates: number;
  unseen: number;
  shown: number;
  sourcesHit: string;
  subreddits: string;
  threshold: string;
  skipped: string;
};

export type ParsedDigest = { meta: DigestMeta; entries: DigestEntry[] };

export type DigestFile = { file: string; meta: DigestMeta; entries: DigestEntry[] };

export type DigestFileInfo = { file: string; day: string; run: string; shown: number; candidates: number };

export type PoolItem = DigestEntry & { id: string; digest: string; run: string; day: string };

/** The compact idea shape a room reply carries (kept in message meta). */
export type ShortlistItem = Pick<
  DigestEntry,
  "url" | "title" | "total" | "buildSize" | "scores" | "sourceLabel" | "stats" | "why" | "summary"
>;

export type CrawlerDef = {
  key: string;
  label: string;
  url: string;
  runKey: string | null;
  sub?: string;
  family: string;
};

export type CrawlerTop = { title: string; total: number; url: string; buildSize: string };

export type CrawlerCard = {
  key: string;
  label: string;
  url: string;
  family: string;
  rawCount: number;
  ideaCount: number;
  top: CrawlerTop[];
};

/** Side-channel stored on assistant ScoutMessage.meta. */
export type ChatMeta = {
  engine?: string;
  model?: string;
  shortlist?: ShortlistItem[];
  ready?: boolean;
  chosenUrl?: string | null;
  chips?: string[];
  applied?: string[];
  prd?: boolean;
  projectId?: string;
  ideaId?: string;
  title?: string;
  refineUrl?: string;
  docsUrl?: string;
};

export type ScoutRole = "user" | "assistant";

export type ScoutMessageDto = {
  id: string;
  role: string;
  content: string;
  meta: ChatMeta | null;
  createdAt: string;
};

export type ScoutRoomDto = {
  id: string;
  scope: string;
  scopeLabel: string;
  title: string;
  model: string | null;
  poolCount: number;
  createdAt: string;
  updatedAt: string;
};

export type ScoutRoomWithMessages = {
  room: ScoutRoomDto;
  messages: ScoutMessageDto[];
};

export type ScoutRoomListItem = {
  id: string;
  scope: string;
  scopeLabel: string;
  title: string;
  updatedAt: string;
  lastMessage: string;
};
