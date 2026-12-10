"use client"; // Error boundaries must be Client Components

import Link from "next/link";
import { useEffect } from "react";

export default function PageError({ error, retry }: { error: unknown; retry: () => void }) {
  useEffect(() => {
    console.error(error);
  }, [error]);

  // In production a server error arrives with a digest that matches the server log line.
  const digest =
    error instanceof Error && "digest" in error && typeof error.digest === "string" ? error.digest : null;

  return (
    <main className="stack-md" role="alert" style={{ maxWidth: "640px", margin: "48px auto", textAlign: "center" }}>
      <span className="eyebrow">SOMETHING WENT WRONG</span>
      <h1 className="font-serif" style={{ fontSize: "30px" }}>
        This page could not be loaded
      </h1>
      <p className="secondary" style={{ margin: 0 }}>
        The problem is on our side, not with anything you did. Trying again usually works; if it keeps
        happening, the reference below helps us find it.
      </p>
      {digest && (
        <p className="font-mono muted" style={{ margin: 0, fontSize: "12px" }}>
          Reference: {digest}
        </p>
      )}
      <div style={{ display: "flex", gap: "10px", justifyContent: "center", flexWrap: "wrap" }}>
        <button type="button" className="btn btn-primary" onClick={() => retry()}>
          Try again
        </button>
        <Link href="/" className="btn btn-ghost">
          Home
        </Link>
      </div>
    </main>
  );
}
