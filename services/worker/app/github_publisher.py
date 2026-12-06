from __future__ import annotations

import hashlib
import json
from typing import Any


def sha256_hex(data: str | bytes) -> str:
    if isinstance(data, str):
        data = data.encode("utf-8")
    return hashlib.sha256(data).hexdigest()


def compute_merkle_root(hashes: list[str]) -> str:
    if not hashes:
        return sha256_hex("empty-merkle-tree")
    layer = [h.lower() for h in hashes]
    while len(layer) > 1:
        nxt: list[str] = []
        for i in range(0, len(layer), 2):
            left = layer[i]
            right = layer[i + 1] if i + 1 < len(layer) else left
            nxt.append(sha256_hex(f"{left}:{right}"))
        layer = nxt
    return layer[0]


def prepare_archive_batch(reviews: list[dict[str, Any]], batch_seq: int) -> dict[str, Any]:
    """
    Cold-path batched publisher that collapses hundreds of concurrent reviews into
    a single Git commit with Co-authored-by trailers and a Merkle integrity root.
    """
    files: list[dict[str, str]] = []
    leaf_hashes: list[str] = []
    co_authors: list[str] = []
    seen_handles: set[str] = set()

    for rev in reviews:
        rev_id = str(rev["id"])
        paper_id = str(rev.get("paperCanonicalId") or rev.get("paperId") or "unknown")
        safe_paper = "".join(c if c.isalnum() or c in "._-" else "_" for c in paper_id)
        created = str(rev.get("createdAt") or "2026-12-06")
        yyyy, mm = created[:4], created[5:7]
        path = f"reviews/{yyyy}/{mm}/{safe_paper}/{rev_id}.json"
        serialized = json.dumps(rev, sort_keys=True, ensure_ascii=False, indent=2)
        h = sha256_hex(serialized)
        leaf_hashes.append(h)
        files.append({"path": path, "sha256": h, "content": serialized})

        handle = str(rev.get("authorHandle") or "unknown")
        name = str(rev.get("authorName") or handle)
        if handle not in seen_handles:
            seen_handles.add(handle)
            co_authors.append(f"Co-authored-by: {name} <{handle}@users.noreply.github.com>")

    merkle_root = compute_merkle_root(leaf_hashes)
    commit_message = (
        f"archive(batch-{batch_seq}): mirror {len(reviews)} verified RefXiv reviews\n\n"
        f"Merkle-Root: {merkle_root}\n\n" + "\n".join(co_authors)
    )

    return {
        "batch_seq": batch_seq,
        "merkle_root": merkle_root,
        "review_count": len(reviews),
        "commit_message": commit_message,
        "files": files,
    }
