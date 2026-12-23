import type { MetadataRoute } from "next";

// Authenticated app surfaces are not useful to crawlers, and a 404 HTML page
// at /robots.txt is itself an audit failure. Keep it static and boring.
export default function robots(): MetadataRoute.Robots {
  return {
    rules: [
      {
        userAgent: "*",
        allow: ["/", "/login", "/register"],
        disallow: [
          "/api/",
          "/settings",
          "/scans",
          "/docs/",
          "/refine/",
          "/stitch/",
          "/projects/",
          "/hunter/",
          "/share/",
        ],
      },
    ],
    sitemap: "https://thetool.megahent.cv/sitemap.xml",
  };
}
