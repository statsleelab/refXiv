import type { MetadataRoute } from "next";
import { sqliteStore } from "@/lib/db/sqlite";
import { siteOrigin } from "@/lib/params";

// Papers are added at any time, so the list is built per request instead of at build time.
export const dynamic = "force-dynamic";

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const origin = siteOrigin();
  const staticPages = ["", "/rankings", "/desk", "/benchmarks", "/contributors", "/live", "/protocol", "/submit", "/verify"];
  const papers = (await sqliteStore.getAllPapers()).filter((p) => !p.canonicalId.startsWith("demo:"));
  return [
    ...staticPages.map((path) => ({ url: `${origin}${path}`, changeFrequency: "daily" as const })),
    ...papers.map((p) => ({
      url: `${origin}/paper/${p.canonicalId}`,
      lastModified: new Date(p.updatedAt),
      changeFrequency: "weekly" as const,
    })),
  ];
}
