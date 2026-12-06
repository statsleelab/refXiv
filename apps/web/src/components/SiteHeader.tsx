"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { Search, Plus } from "lucide-react";

const NAV_LINKS = [
  { href: "/rankings", label: "Rankings" },
  { href: "/desk", label: "Review Desk" },
  { href: "/benchmarks", label: "Benchmarks" },
  { href: "/contributors", label: "Contributors" },
  { href: "/live", label: "Live" },
  { href: "/protocol", label: "Protocol" },
];

export function SiteHeader() {
  const pathname = usePathname();
  const router = useRouter();
  const [query, setQuery] = useState("");

  function handleLookup(e: FormEvent) {
    e.preventDefault();
    const raw = query.trim();
    if (!raw) return;

    // Normalize arXiv / DOI / URLs directly into clean canonical mirror routes
    const arxivMatch = raw.match(/(?:arxiv\.org\/(?:abs|pdf)\/|arxiv:|arXiv:)?(\d{4}\.\d{4,5}(?:v\d+)?)/i);
    if (arxivMatch && !raw.includes("10.")) {
      router.push(`/abs/${arxivMatch[1].replace(/v\d+$/i, "")}`);
      return;
    }

    const doiMatch = raw.match(/(10\.\d{4,9}\/[^\s?#]+)/i);
    if (doiMatch) {
      router.push(`/doi/${doiMatch[1]}`);
      return;
    }

    router.push(`/rankings?q=${encodeURIComponent(raw)}`);
  }

  return (
    <header className="site-header">
      <div className="container header-inner">
        <Link href="/" className="brand-link" id="brand-home-link">
          <span className="brand-mark">R</span>
          <span className="brand-wordmark">RefXiv</span>
          <span className="brand-tagline">Open Distributed Review for Science</span>
        </Link>

        <nav className="main-nav" aria-label="Primary navigation">
          {NAV_LINKS.map((item) => {
            const active = pathname === item.href || pathname.startsWith(item.href + "/");
            return (
              <Link
                key={item.href}
                href={item.href}
                className={`nav-link${active ? " active" : ""}`}
              >
                {item.label}
              </Link>
            );
          })}
        </nav>

        <div className="header-actions">
          <form onSubmit={handleLookup} className="lookup-form" role="search">
            <input
              id="universal-preprint-lookup"
              type="text"
              className="lookup-input"
              placeholder="arXiv ID, DOI, or keyword..."
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              aria-label="Lookup preprint by arXiv ID, DOI, or keyword"
            />
            <button type="submit" className="lookup-btn" id="universal-lookup-submit" aria-label="Lookup">
              <Search size={13} />
            </button>
          </form>

          <Link href="/submit" className="btn btn-primary btn-sm" id="nav-submit-preprint">
            <Plus size={14} />
            <span>Submit Preprint</span>
          </Link>
        </div>
      </div>
    </header>
  );
}
