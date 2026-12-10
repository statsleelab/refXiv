import type { Metadata } from "next";
import { Inter, JetBrains_Mono, Newsreader } from "next/font/google";
import { SiteFooter } from "@/components/SiteFooter";
import { SiteHeader } from "@/components/SiteHeader";
import { isSeedDemoMode } from "@/lib/db/sqlite";
import { siteOrigin } from "@/lib/params";
import "./globals.css";

const newsreader = Newsreader({
  subsets: ["latin"],
  variable: "--font-serif",
  display: "swap",
});

const inter = Inter({
  subsets: ["latin"],
  variable: "--font-sans",
  display: "swap",
});

const jetbrainsMono = JetBrains_Mono({
  subsets: ["latin"],
  variable: "--font-mono",
  display: "swap",
});

export const metadata: Metadata = {
  metadataBase: new URL(siteOrigin()),
  title: {
    default: "RefXiv — Open Distributed Review for Science",
    template: "%s | RefXiv",
  },
  description:
    "Distributed human + AI preprint verification across every discipline. Reviews count only with verified identity and quotes checked against the full text; reference lists are checked against DOI and arXiv registries; receipts are signed.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="en"
      className={`${newsreader.variable} ${inter.variable} ${jetbrainsMono.variable}`}
    >
      <body>
        {isSeedDemoMode() && (
          <div
            role="note"
            id="demo-data-banner"
            style={{ background: "#7a4b00", color: "#fff", textAlign: "center", padding: "7px 12px", fontSize: "13px" }}
          >
            Demo mode: the reviews, reviewers, scores and audits shown here are synthetic fixtures, not real assessments of these papers.
          </div>
        )}
        <SiteHeader />
        <div className="container page-main">{children}</div>
        <SiteFooter />
      </body>
    </html>
  );
}
