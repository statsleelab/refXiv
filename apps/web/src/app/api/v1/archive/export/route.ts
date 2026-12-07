import { runArchiveBatchCommit } from "@/lib/db";
import { sqliteStore } from "@/lib/db/sqlite";
import { isAdminRequest } from "@/lib/auth";
import { NextResponse, type NextRequest } from "next/server";

export const dynamic = "force-dynamic";

export async function GET() {
  const [batches, reviews] = await Promise.all([
    sqliteStore.getArchiveBatches(),
    sqliteStore.getAllReviews(),
  ]);
  const unbatched = reviews.filter(
    (r) => !r.githubArchiveCommit && r.admissionStatus === "admitted" && r.authStatus === "verified"
  );
  return NextResponse.json(
    {
      archiveBatches: batches,
      pendingForNextBatch: unbatched.length,
      previewFiles: unbatched.slice(0, 10).map((r) => ({
        path: `reviews/${r.createdAt.slice(0, 4)}/${r.createdAt.slice(5, 7)}/${r.receiptPayload.paperCanonicalId.replace(/[^a-zA-Z0-9._-]/g, "_")}/${r.id}.json`,
        coAuthorTrailer: `Co-authored-by: ${r.authorName || r.authorHandle} <${r.authorHandle}@users.noreply.github.com>`,
        contentSha256: r.receiptPayload.contentSha256,
      })),
    },
    { headers: { "access-control-allow-origin": "*" } }
  );
}

/** Sealing a batch changes ledger state, so it is operator-only (Authorization: Bearer $REFXIV_ADMIN_TOKEN). */
export async function POST(req: NextRequest) {
  if (!isAdminRequest(req)) {
    return NextResponse.json({ error: "forbidden", message: "Operator token required." }, { status: 403 });
  }
  const batch = await runArchiveBatchCommit();
  if (!batch) {
    return NextResponse.json({
      ok: true,
      message: "All admitted reviews are already committed to the batched archive ledger.",
      batch: null,
    });
  }
  return NextResponse.json({ ok: true, batch }, { status: 201 });
}
