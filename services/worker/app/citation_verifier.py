from __future__ import annotations

import os
import urllib.parse
from dataclasses import dataclass
from typing import Any

import httpx


@dataclass
class CitationInput:
    ref_index: int
    raw_text: str
    doi: str | None = None
    title: str | None = None
    author: str | None = None
    year: int | None = None


@dataclass
class CitationResult:
    ref_index: int
    raw_text: str
    status: str  # verified | metadata_mismatch | retracted | phantom_suspect
    matched_work_id: str | None
    matched_url: str | None
    evidence: dict[str, Any]


async def verify_citations_multi_db(
    refs: list[CitationInput],
    client: httpx.AsyncClient | None = None,
) -> tuple[list[CitationResult], dict[str, int]]:
    mailto = os.getenv("OPENALEX_MAILTO", "ops@refxiv.org")
    s2_key = os.getenv("SEMANTIC_SCHOLAR_API_KEY", "")
    owns_client = client is None
    if client is None:
        client = httpx.AsyncClient(timeout=6.0)

    results: list[CitationResult] = []
    try:
        for ref in refs:
            status = "phantom_suspect"
            matched_id: str | None = None
            matched_url: str | None = None
            evidence: dict[str, Any] = {"databases_checked": ["OpenAlex", "Crossref", "SemanticScholar"]}

            # 1. Exact DOI resolution via OpenAlex (captures is_retracted!) + Crossref fallback
            if ref.doi:
                clean_doi = ref.doi.strip()
                oa_url = f"https://api.openalex.org/works/https://doi.org/{urllib.parse.quote(clean_doi)}?mailto={mailto}"
                try:
                    r = await client.get(oa_url)
                    if r.status_code == 200:
                        w = r.json()
                        is_ret = bool(w.get("is_retracted"))
                        status = "retracted" if is_ret else "verified"
                        matched_id = w.get("id")
                        matched_url = f"https://doi.org/{clean_doi}"
                        evidence["matched_title"] = w.get("title")
                        evidence["is_retracted"] = is_ret
                        evidence["source"] = "OpenAlex"
                    else:
                        cr_url = f"https://api.crossref.org/works/{urllib.parse.quote(clean_doi)}"
                        cr = await client.get(cr_url)
                        if cr.status_code == 200:
                            msg = cr.json().get("message", {})
                            status = "verified"
                            matched_id = clean_doi
                            matched_url = f"https://doi.org/{clean_doi}"
                            titles = msg.get("title") or []
                            evidence["matched_title"] = titles[0] if titles else None
                            evidence["source"] = "Crossref"
                except Exception as exc:
                    evidence["error"] = str(exc)

            # 2. Title fallback search via OpenAlex + Semantic Scholar when no DOI or DOI missed
            if status == "phantom_suspect" and ref.title and len(ref.title.strip()) >= 8:
                try:
                    q = urllib.parse.quote(ref.title.strip()[:160])
                    oa_search = await client.get(
                        f"https://api.openalex.org/works?search={q}&per-page=1&mailto={mailto}"
                    )
                    if oa_search.status_code == 200:
                        hits = oa_search.json().get("results") or []
                        if hits:
                            h = hits[0]
                            found_title = str(h.get("title") or "").lower()
                            target_words = {w for w in ref.title.lower().split() if len(w) > 3}
                            overlap = sum(1 for w in target_words if w in found_title)
                            if len(target_words) == 0 or overlap / max(len(target_words), 1) >= 0.5:
                                is_ret = bool(h.get("is_retracted"))
                                status = "retracted" if is_ret else ("metadata_mismatch" if ref.doi else "verified")
                                matched_id = h.get("id")
                                matched_url = h.get("doi") or h.get("id")
                                evidence["matched_title"] = h.get("title")
                                evidence["source"] = "OpenAlex Title Match"
                except Exception:
                    pass

                if status == "phantom_suspect":
                    try:
                        headers = {"x-api-key": s2_key} if s2_key else {}
                        s2_res = await client.get(
                            f"https://api.semanticscholar.org/graph/v1/paper/search?query={urllib.parse.quote(ref.title[:160])}&limit=1&fields=title,year,externalIds,url",
                            headers=headers,
                        )
                        if s2_res.status_code == 200:
                            s2_hits = s2_res.json().get("data") or []
                            if s2_hits:
                                hit = s2_hits[0]
                                status = "metadata_mismatch" if ref.doi else "verified"
                                matched_id = hit.get("paperId")
                                matched_url = hit.get("url")
                                evidence["matched_title"] = hit.get("title")
                                evidence["source"] = "Semantic Scholar"
                    except Exception:
                        pass

            results.append(
                CitationResult(
                    ref_index=ref.ref_index,
                    raw_text=ref.raw_text,
                    status=status,
                    matched_work_id=matched_id,
                    matched_url=matched_url,
                    evidence=evidence,
                )
            )
    finally:
        if owns_client:
            await client.aclose()

    summary = {
        "total": len(results),
        "verified": sum(1 for r in results if r.status == "verified"),
        "metadata_mismatch": sum(1 for r in results if r.status == "metadata_mismatch"),
        "retracted": sum(1 for r in results if r.status == "retracted"),
        "phantom_suspect": sum(1 for r in results if r.status == "phantom_suspect"),
    }
    return results, summary
