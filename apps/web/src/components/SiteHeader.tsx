"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { Search, Plus } from "lucide-react";
import { useSessionHandle } from "@/lib/clientAuth";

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
  const handle = useSessionHandle();

  function handleLookup(e: FormEvent) {
    e.preventDefault();
    const raw = query.trim();
    if (!raw) return;

    // Normalize arXiv / DOI / URLs directly into clean canonical mirror routes
    // A DOI needs its slash, so October arXiv ids such as 2510.01234 are not mistaken for one.
    const doiMatch = raw.match(/(10\.\d{4,9}\/[^\s?#]+)/i);
    const isArxivUrl = /arxiv\.org\/(abs|pdf|html)\//i.test(raw) || /^arxiv:/i.test(raw);
    if (doiMatch && !isArxivUrl && !/^10\.48550\/arxiv\./i.test(doiMatch[1])) {
      router.push(`/doi/${doiMatch[1].replace(/v\d+(\.full(\.pdf)?)?$/i, "")}`);
      return;
    }

    const arxivMatch = raw.match(/(\d{4}\.\d{4,5})(?:v\d+)?/);
    if (arxivMatch) {
      router.push(`/abs/${arxivMatch[1]}`);
      return;
    }

    router.push(`/rankings?q=${encodeURIComponent(raw)}`);
  }

  return (
    <header className="site-header">
      <div className="container header-inner">
        <Link href="/" className="brand-link" id="brand-home-link">
          <span className="brand-mark">R</span>
          <span className="brand-text">
            <span className="brand-wordmark">RefXiv</span>
            <span className="brand-tagline">Open Distributed Review for Science</span>
          </span>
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

          <Link href="/signin" className="nav-link" id="nav-signin" style={{ whiteSpace: "nowrap" }}>
            {handle ? `@${handle}` : "Sign in"}
          </Link>

          <Link href="/submit" className="btn btn-primary btn-sm" id="nav-submit-preprint">
            <Plus size={14} />
            <span>Submit Preprint</span>
          </Link>
        </div>
      </div>
    </header>
  );
}
