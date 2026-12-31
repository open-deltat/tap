import type { MetadataRoute } from "next";
import { ownSite } from "@open-deltat/examples/lib/own-site";
import { SITE } from "@/lib/seo";

/** Not decided at build time: one build runs as delt.at and as other people's sites. */
export const dynamic = "force-dynamic";

export default function robots(): MetadataRoute.Robots {
  if (ownSite()) return { rules: { userAgent: "*", allow: "/", disallow: ["/calendar/", "/search", "/claim"] } };
  return {
    rules: [
      {
        userAgent: "*",
        allow: "/",
        // /b/ is every bookable a stranger published. Their titles are user text on our domain, so
        // they stay out of the index and out of the sitemap; the pages carry noindex too. /search
        // shows the same text, and every address on it is a question asked of the live calendars. /at/ is
        // both: other people's words, asked of their own servers.
        disallow: ["/embed/", "/embed-test", "/calendar/", "/b/", "/at/", "/search", "/claim"],
      },
    ],
    sitemap: `${SITE.url}/sitemap.xml`,
    host: SITE.url,
  };
}
