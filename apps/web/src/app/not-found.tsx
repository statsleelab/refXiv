import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = { title: "Page Not Found" };

export default function NotFound() {
  return (
    <main className="stack-md" style={{ maxWidth: "640px", margin: "48px auto", textAlign: "center" }}>
      <span className="eyebrow">404</span>
      <h1 className="font-serif" style={{ fontSize: "32px" }}>
        This page is not on RefXiv
      </h1>
      <p className="secondary" style={{ margin: 0 }}>
        The address may be mistyped, or the preprint, review or contributor it names has not been
        added here. To look a preprint up, enter its arXiv id or DOI in the search box above.
      </p>
      <div style={{ display: "flex", gap: "10px", justifyContent: "center", flexWrap: "wrap" }}>
        <Link href="/rankings" className="btn btn-primary">
          Browse preprints
        </Link>
        <Link href="/submit" className="btn btn-secondary">
          Submit a preprint
        </Link>
        <Link href="/" className="btn btn-ghost">
          Home
        </Link>
      </div>
    </main>
  );
}
