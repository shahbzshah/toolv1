import { redirect } from "next/navigation";

/** Crawlers folded into the one Ideas inbox — the sources are chips there. */
export default function CrawlersRedirect() {
  redirect("/ideas");
}
