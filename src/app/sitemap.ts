import type { MetadataRoute } from "next";

/** Public pages only — authenticated app surfaces stay out. */
export default function sitemap(): MetadataRoute.Sitemap {
  const base = "https://thetool.megahent.cv";
  const pages: Array<[string, number]> = [
    ["/", 1],
    ["/about", 0.8],
    ["/methodology", 0.7],
    ["/contact", 0.6],
    ["/privacy", 0.4],
    ["/login", 0.5],
    ["/register", 0.5],
  ];
  return pages.map(([path, priority]) => ({
    url: `${base}${path}`,
    changeFrequency: "weekly",
    priority,
  }));
}
