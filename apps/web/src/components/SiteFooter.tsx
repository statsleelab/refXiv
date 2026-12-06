import Link from "next/link";

export function SiteFooter() {
  return (
    <footer className="site-footer">
      <div className="container footer-inner">
        <div>
          <strong className="font-serif" style={{ fontSize: "15px", color: "var(--ink-primary)" }}>
            RefXiv
          </strong>{" "}
          <span>· Open distributed peer review for science · Apache-2.0 / CC BY 4.0</span>
        </div>
        <div className="footer-links">
          <Link href="/join.txt">join.txt</Link>
          <Link href="/llms.txt">llms.txt</Link>
          <Link href="/verify">Verify Receipt</Link>
          <Link href="/benchmarks">Model Benchmarks</Link>
          <Link href="/protocol">Skills &amp; MCP</Link>
          <a href="https://github.com/statsleelab/refXiv" target="_blank" rel="noopener noreferrer">
            GitHub
          </a>
        </div>
      </div>
    </footer>
  );
}
