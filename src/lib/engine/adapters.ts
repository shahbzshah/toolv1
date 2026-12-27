import { parseFeed, parseScrapeLinks, safeFetchText } from "./fetch.ts";
import { inferPlatform, normalizeEngineItem, stripHtml, truncateText } from "./normalize.ts";
import type { EngineItemInput, EngineSourceKey } from "./sources.ts";

export type AdapterContext = {
  userId: string;
  token?: string | null;
  githubToken?: string | null;
  now?: Date;
};

const DAY = 86_400_000;

function parseDate(value: unknown): Date | null {
  if (typeof value !== "string" && typeof value !== "number") return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

async function rssItems(
  sourceKey: EngineSourceKey,
  feedUrl: string,
  allowedHosts: string[],
  type: string,
  limit = 25
): Promise<EngineItemInput[]> {
  const { text } = await safeFetchText(feedUrl, { allowedHosts });
  return parseFeed(text)
    .slice(0, limit)
    .map((item) =>
      normalizeEngineItem({
        sourceKey,
        externalId: item.externalId,
        type,
        title: item.title,
        url: item.link,
        summary: item.summary,
        author: item.author,
        publishedAt: item.publishedAt,
        tags: ["news"],
      })
    );
}

async function hackerNews(ctx: AdapterContext): Promise<EngineItemInput[]> {
  const now = ctx.now ?? new Date();
  const since = Math.floor((now.getTime() - 7 * DAY) / 1000);
  const url =
    "https://hn.algolia.com/api/v1/search?tags=show_hn" +
    `&hitsPerPage=20&numericFilters=${encodeURIComponent(`created_at_i>${since}`)}`;
  const { text } = await safeFetchText(url, { allowedHosts: ["hn.algolia.com"] });
  const data = JSON.parse(text) as {
    hits?: Array<{
      objectID?: string;
      title?: string;
      url?: string | null;
      story_text?: string | null;
      author?: string;
      points?: number;
      num_comments?: number;
      created_at?: string;
    }>;
  };
  return (data.hits ?? []).slice(0, 20).map((hit) =>
    normalizeEngineItem({
      sourceKey: "hackernews",
      externalId: hit.objectID ?? null,
      type: "community",
      title: String(hit.title ?? ""),
      url: hit.url || `https://news.ycombinator.com/item?id=${hit.objectID ?? ""}`,
      summary: hit.story_text ? truncateText(stripHtml(hit.story_text), 600) : null,
      author: hit.author ?? null,
      publishedAt: parseDate(hit.created_at),
      tags: ["hackernews", "show hn"],
      metrics: {
        points: Number(hit.points ?? 0),
        comments: Number(hit.num_comments ?? 0),
      },
    })
  );
}

async function github(ctx: AdapterContext): Promise<EngineItemInput[]> {
  const now = ctx.now ?? new Date();
  const since = new Date(now.getTime() - 14 * DAY).toISOString().slice(0, 10);
  const q = `created:>${since} stars:>10`;
  const url = `https://api.github.com/search/repositories?q=${encodeURIComponent(
    q
  )}&sort=stars&order=desc&per_page=20`;
  const token = ctx.githubToken || ctx.token || null;
  const { text } = await safeFetchText(url, {
    allowedHosts: ["api.github.com"],
    headers: {
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
  });
  const data = JSON.parse(text) as {
    items?: Array<{
      id?: number;
      full_name?: string;
      html_url?: string;
      description?: string | null;
      language?: string | null;
      topics?: string[];
      stargazers_count?: number;
      forks_count?: number;
      open_issues_count?: number;
      created_at?: string;
      owner?: { login?: string };
    }>;
  };
  return (data.items ?? []).slice(0, 20).map((repo) =>
    normalizeEngineItem({
      sourceKey: "github",
      externalId: repo.id != null ? String(repo.id) : repo.full_name ?? null,
      type: "repo",
      title: String(repo.full_name ?? repo.html_url ?? "GitHub repository"),
      url: String(repo.html_url ?? ""),
      summary: repo.description ?? null,
      author: repo.owner?.login ?? null,
      publishedAt: parseDate(repo.created_at),
      tags: ["github", ...(repo.language ? [repo.language] : []), ...(repo.topics ?? [])],
      metrics: {
        stars: Number(repo.stargazers_count ?? 0),
        forks: Number(repo.forks_count ?? 0),
        issues: Number(repo.open_issues_count ?? 0),
      },
    })
  );
}

async function appStore(): Promise<EngineItemInput[]> {
  const urls = [
    "https://rss.marketingtools.apple.com/api/v2/us/apps/new-apps/25/apps.json",
    "https://rss.marketingtools.apple.com/api/v2/us/apps/top-free/25/apps.json",
  ];
  const out: EngineItemInput[] = [];
  for (const url of urls) {
    try {
      const { text } = await safeFetchText(url, {
        allowedHosts: ["marketingtools.apple.com"],
      });
      const data = JSON.parse(text) as {
        feed?: {
          results?: Array<{
            id?: string;
            name?: string;
            artistName?: string;
            url?: string;
            releaseDate?: string;
            genres?: Array<{ name?: string }>;
          }>;
        };
      };
      for (const app of data.feed?.results ?? []) {
        const genres = (app.genres ?? []).map((g) => g.name ?? "").filter(Boolean);
        out.push(
          normalizeEngineItem({
            sourceKey: "appstore",
            externalId: app.id ?? null,
            type: "store",
            title: String(app.name ?? ""),
            url: String(app.url ?? ""),
            summary: [app.artistName, genres.join(", ")].filter(Boolean).join(" — ") || null,
            author: app.artistName ?? null,
            publishedAt: parseDate(app.releaseDate),
            tags: ["app store", ...genres],
            platformHint: "mobile",
          })
        );
      }
    } catch {
      /* one Apple feed failing should not drop the other */
    }
  }
  return out.slice(0, 30);
}

async function productHunt(ctx: AdapterContext): Promise<EngineItemInput[]> {
  if (!ctx.token) {
    throw new Error(
      "Product Hunt API token is required — add it in Engine source settings."
    );
  }
  const query = `query EnginePosts {
    posts(order: RANKING, first: 20) {
      edges {
        node {
          id
          name
          tagline
          description
          url
          website
          votesCount
          commentsCount
          createdAt
          topics { edges { node { name } } }
        }
      }
    }
  }`;
  const { text } = await safeFetchText("https://api.producthunt.com/v2/api/graphql", {
    allowedHosts: ["api.producthunt.com"],
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${ctx.token}`,
    },
    body: JSON.stringify({ query }),
  });
  const data = JSON.parse(text) as {
    data?: {
      posts?: {
        edges?: Array<{
          node?: {
            id?: string;
            name?: string;
            tagline?: string;
            description?: string | null;
            url?: string;
            website?: string;
            votesCount?: number;
            commentsCount?: number;
            createdAt?: string;
            topics?: { edges?: Array<{ node?: { name?: string } }> };
          };
        }>;
      };
    };
    errors?: Array<{ message?: string }>;
  };
  if (data.errors?.length) {
    throw new Error(data.errors[0]?.message || "Product Hunt API error.");
  }
  return (data.data?.posts?.edges ?? [])
    .map((edge) => edge.node)
    .filter((n): n is NonNullable<typeof n> => !!n)
    .slice(0, 20)
    .map((post) => {
      const topics = (post.topics?.edges ?? [])
        .map((e) => e.node?.name ?? "")
        .filter(Boolean);
      return normalizeEngineItem({
        sourceKey: "producthunt",
        externalId: post.id ?? null,
        type: "product",
        title: String(post.name ?? ""),
        url: String(post.url || post.website || ""),
        summary: post.tagline || post.description || null,
        publishedAt: parseDate(post.createdAt),
        tags: ["product hunt", ...topics],
        metrics: {
          votes: Number(post.votesCount ?? 0),
          comments: Number(post.commentsCount ?? 0),
        },
        platformHint: inferPlatform(`${post.name ?? ""} ${post.tagline ?? ""} ${topics.join(" ")}`),
      });
    });
}

const BROWSER_HEADERS = {
  Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
  "Accept-Language": "en-US,en;q=0.9",
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36",
};

async function scrapeLinkPages(
  sourceKey: EngineSourceKey,
  pageUrls: string[],
  allowedHosts: string[],
  includePath: RegExp,
  tags: string[],
  type: string
): Promise<EngineItemInput[]> {
  let lastError: unknown = null;
  for (const pageUrl of pageUrls) {
    try {
      const { text, finalUrl } = await safeFetchText(pageUrl, {
        allowedHosts,
        timeoutMs: 12_000,
        maxBytes: 800_000,
        headers: BROWSER_HEADERS,
      });
      const links = parseScrapeLinks(text, finalUrl, includePath, 20);
      if (links.length > 0) {
        return links.map((link) =>
          normalizeEngineItem({
            sourceKey,
            type,
            title: link.title,
            url: link.url,
            tags,
          })
        );
      }
    } catch (err) {
      lastError = err;
    }
  }
  if (lastError instanceof Error) throw lastError;
  throw new Error("No public items found on the page (layout changed or blocked).");
}

async function googlePlay(): Promise<EngineItemInput[]> {
  const { searchApps } = await import("@/lib/hunter/scraper");
  const queries = ["new app", "ai app", "productivity app"];
  const seen = new Set<string>();
  const out: EngineItemInput[] = [];
  for (const query of queries) {
    const apps = await searchApps(query, 10);
    for (const app of apps) {
      const appId = String(app?.appId ?? "").trim();
      if (!appId || seen.has(appId)) continue;
      seen.add(appId);
      out.push(
        normalizeEngineItem({
          sourceKey: "googleplay",
          externalId: appId,
          type: "store",
          title: String(app?.title ?? appId),
          url: String(app?.url || `https://play.google.com/store/apps/details?id=${appId}`),
          summary: app?.summary || app?.description || null,
          author: app?.developer ?? null,
          tags: ["google play", query],
          metrics: {
            rating: typeof app?.score === "number" ? app.score : null,
            reviews: typeof app?.reviews === "number" ? app.reviews : null,
          },
          platformHint: "mobile",
        })
      );
    }
  }
  if (out.length === 0) {
    throw new Error("Google Play search returned no apps.");
  }
  return out.slice(0, 25);
}

async function indieHackers(): Promise<EngineItemInput[]> {
  return scrapeLinkPages(
    "indiehackers",
    ["https://www.indiehackers.com/", "https://www.indiehackers.com/latest"],
    ["indiehackers.com"],
    /\/(post|posts|group)\//i,
    ["indie hackers", "startup"],
    "community"
  );
}

/**
 * Google Trends (BUILD-PLAN-CLINE-GOOGLE-TRENDS). Loaded lazily: the module
 * reads admin settings + the DB-backed circuit, which the pure adapter tests
 * must not pull in. Fails soft — any outage returns no items.
 */
async function googleTrends(ctx: AdapterContext): Promise<EngineItemInput[]> {
  const { fetchTrendsItems } = await import("./trends.ts");
  return fetchTrendsItems({ now: ctx.now, userId: ctx.userId });
}

async function angelList(): Promise<EngineItemInput[]> {
  return scrapeLinkPages(
    "angellist",
    ["https://angel.co/", "https://wellfound.com/"],
    ["angel.co", "wellfound.com"],
    /\/(company|companies|jobs?|startups?)\//i,
    ["angellist", "startup"],
    "startup"
  );
}

/** Fetch normalized items for one source. */
export async function fetchSourceItems(
  sourceKey: EngineSourceKey,
  ctx: AdapterContext
): Promise<EngineItemInput[]> {
  switch (sourceKey) {
    case "techcrunch":
      return rssItems("techcrunch", "https://techcrunch.com/feed/", ["techcrunch.com"], "news");
    case "theverge":
      return rssItems("theverge", "https://www.theverge.com/rss/index.xml", ["theverge.com"], "news");
    case "wired":
      return rssItems("wired", "https://www.wired.com/feed/rss", ["wired.com"], "news");
    case "gartner":
      return rssItems("gartner", "https://www.gartner.com/en/newsroom/rss", ["gartner.com"], "news");
    case "forrester":
      return rssItems("forrester", "https://www.forrester.com/blogs/feed/", ["forrester.com"], "news");
    case "hackernews":
      return hackerNews(ctx);
    case "github":
      return github(ctx);
    case "appstore":
      return appStore();
    case "producthunt":
      return productHunt(ctx);
    case "googleplay":
      return googlePlay();
    case "angellist":
      return angelList();
    case "indiehackers":
      return indieHackers();
    case "google-trends":
      return googleTrends(ctx);
    default:
      return [];
  }
}
