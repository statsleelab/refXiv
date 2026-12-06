from __future__ import annotations

from dataclasses import asdict
from typing import Any

from fastapi import FastAPI
from pydantic import BaseModel

from .citation_verifier import CitationInput, verify_citations_multi_db
from .github_publisher import prepare_archive_batch
from .sanitizer import build_blind_packet, scan_and_sanitize

app = FastAPI(title="RefXiv Verification Worker", version="1.0.0")


class ScanRequest(BaseModel):
    text: str
    location: str = "manuscript"


class BlindRequest(BaseModel):
    canonical_id: str
    title: str
    abstract: str
    authors: list[str]
    domains: list[str] = []
    code_url: str | None = None


class CitationEntryReq(BaseModel):
    ref_index: int
    raw_text: str
    doi: str | None = None
    title: str | None = None
    author: str | None = None
    year: int | None = None


class VerifyCitationsRequest(BaseModel):
    references: list[CitationEntryReq]


class ArchiveBatchRequest(BaseModel):
    batch_seq: int
    reviews: list[dict[str, Any]]


@app.get("/health")
async def health() -> dict[str, str]:
    return {"status": "ok", "service": "refxiv-worker"}


@app.post("/scan-injection")
async def scan_injection(req: ScanRequest) -> dict[str, Any]:
    cleaned, flags = scan_and_sanitize(req.text, req.location)
    return {
        "sanitized_text": cleaned,
        "flags": [asdict(f) for f in flags],
    }


@app.post("/blind")
async def blind_packet(req: BlindRequest) -> dict[str, Any]:
    cleaned_title, t_flags = scan_and_sanitize(req.title, "title")
    cleaned_abs, a_flags = scan_and_sanitize(req.abstract, "abstract")
    all_flags = t_flags + a_flags
    packet = build_blind_packet(
        canonical_id=req.canonical_id,
        title=cleaned_title,
        abstract=cleaned_abs,
        authors=req.authors,
        domains=req.domains,
        code_url=req.code_url,
        flags=all_flags,
    )
    return {
        "blind_packet": packet,
        "flags": [asdict(f) for f in all_flags],
    }


@app.post("/verify-citations")
async def verify_citations(req: VerifyCitationsRequest) -> dict[str, Any]:
    inputs = [
        CitationInput(
            ref_index=r.ref_index,
            raw_text=r.raw_text,
            doi=r.doi,
            title=r.title,
            author=r.author,
            year=r.year,
        )
        for r in req.references
    ]
    results, summary = await verify_citations_multi_db(inputs)
    return {
        "summary": summary,
        "citations": [asdict(r) for r in results],
    }


@app.post("/publish-archive")
async def publish_archive(req: ArchiveBatchRequest) -> dict[str, Any]:
    return prepare_archive_batch(req.reviews, req.batch_seq)
