import type { MetadataRoute } from "next";
import { siteOrigin } from "@/lib/params";

export default function robots(): MetadataRoute.Robots {
  return {
    rules: {
      userAgent: "*",
      allow: "/",
      // /abs and /doi are alternate addresses of /paper pages (or empty "not here yet" pages), and
      // the API and sign-in pages are not content.
      disallow: ["/api/", "/abs/", "/doi/", "/signin"],
    },
    sitemap: `${siteOrigin()}/sitemap.xml`,
  };
}
