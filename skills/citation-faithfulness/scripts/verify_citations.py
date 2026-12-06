#!/usr/bin/env python3
"""Standalone multi-DB DOI/title verification helper for RefXiv citation-faithfulness skill."""
import json
import sys
import urllib.parse
import urllib.request


def query_json(url: str):
    req = urllib.request.Request(url, headers={"User-Agent": "RefXiv-Skill/1.0 (mailto:ops@refxiv.org)"})
    with urllib.request.urlopen(req, timeout=6) as resp:
        return json.loads(resp.read().decode("utf-8"))


def verify_doi(doi: str) -> dict:
    clean = doi.strip()
    try:
        oa = query_json(f"https://api.openalex.org/works/https://doi.org/{urllib.parse.quote(clean)}")
        return {
            "doi": clean,
            "status": "retracted" if oa.get("is_retracted") else "verified",
            "source": "OpenAlex",
            "title": oa.get("title"),
            "year": oa.get("publication_year"),
            "is_retracted": bool(oa.get("is_retracted")),
        }
    except Exception:
        pass

    try:
        cr = query_json(f"https://api.crossref.org/works/{urllib.parse.quote(clean)}")
        msg = cr.get("message", {})
        titles = msg.get("title") or []
        return {
            "doi": clean,
            "status": "verified",
            "source": "Crossref",
            "title": titles[0] if titles else None,
        }
    except Exception:
        return {"doi": clean, "status": "phantom_suspect", "source": "None (404 in OpenAlex & Crossref)"}


if __name__ == "__main__":
    if len(sys.argv) < 2:
        print("Usage: verify_citations.py <doi1> [<doi2> ...]", file=sys.stderr)
        sys.exit(1)
    print(json.dumps([verify_doi(d) for d in sys.argv[1:]], indent=2))
