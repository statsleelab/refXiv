(() => {
  const API_ORIGIN = "https://refxiv.org";

  function detectCanonicalId() {
    const href = window.location.href;
    const arxivMatch = href.match(/arxiv\.org\/abs\/(\d{4}\.\d{4,5})/i);
    if (arxivMatch) return `arxiv:${arxivMatch[1]}`;

    const rxivMatch = href.match(/(biorxiv|medrxiv)\.org\/content\/(10\.\d{4,9}\/[^v?#\s]+)/i);
    if (rxivMatch) return `${rxivMatch[1].toLowerCase()}:${rxivMatch[2].replace(/v\d+$/, "")}`;

    return null;
  }

  async function mountOverlay() {
    const canonicalId = detectCanonicalId();
    if (!canonicalId || document.getElementById("refxiv-overlay-bar")) return;

    const bar = document.createElement("div");
    bar.id = "refxiv-overlay-bar";
    bar.innerHTML = `<span><strong>RefXiv</strong> · Checking ${canonicalId}...</span>`;
    document.body.prepend(bar);

    try {
      const res = await fetch(`${API_ORIGIN}/api/v1/papers/${canonicalId}`);
      if (!res.ok) {
        const mirrorPath = canonicalId.startsWith("arxiv:")
          ? `/abs/${canonicalId.slice(6)}`
          : `/doi/${canonicalId.split(":").slice(1).join(":")}`;
        bar.innerHTML = `
          <span><strong>RefXiv</strong> · Not yet indexed (${canonicalId})</span>
          <a href="${API_ORIGIN}${mirrorPath}" target="_blank" rel="noopener">Queue &amp; Audit Citations →</a>
        `;
        return;
      }

      const data = await res.json();
      const sc = data.scorecard || {};
      const ch = data.paper?.citationHealth || {};
      // Scores come from counted reviews only (verified identity + quotes checked against the full text).
      const counted = Number(sc.countedReviewsCount || 0);
      const score =
        sc.calibratedOverall != null && counted > 0
          ? `${Number(sc.calibratedOverall).toFixed(1)}/10 from ${counted} counted review${counted === 1 ? "" : "s"}`
          : "no counted reviews yet";
      const cov = sc.coveragePercent != null ? `${Number(sc.coveragePercent)}%` : "0%";
      const flags = Number(ch.phantom_suspect || 0) + Number(ch.retracted || 0);

      bar.innerHTML = `
        <div class="refxiv-left">
          <strong>RefXiv</strong>
          <span class="refxiv-pill">Reviews: ${score}</span>
          <span class="refxiv-pill">Coverage: ${cov}</span>
          <span class="refxiv-pill ${flags > 0 ? "flag" : "ok"}">
            ${flags > 0 ? `${flags} reference(s) need a look` : `${Number(ch.verified || 0)}/${Number(ch.total || 0)} references resolved`}
          </span>
        </div>
        <a href="${API_ORIGIN}/paper/${canonicalId}" target="_blank" rel="noopener">Open Full RefXiv Audit →</a>
      `;
    } catch {
      bar.remove();
    }
  }

  mountOverlay();
})();
