import { isAdminRequest } from "@/lib/auth";
import { getArchiveBatchFiles, recordArchiveMirror, runArchiveBatchCommit } from "@/lib/db";
import { sqliteStore } from "@/lib/db/sqlite";
import { fail, json } from "@/lib/http";
import type { NextRequest } from "next/server";

export const dynamic = "force-dynamic";

/**
 * Public: the sealed batches and how many reviews wait for the next one.
 * `?batch=<n>` (operator only) returns that batch's files, for pushing to the public mirror.
 */
export async function GET(req: NextRequest) {
  const wanted = req.nextUrl.searchParams.get("batch");
  if (wanted !== null) {
    if (!isAdminRequest(req)) return fail(403, "forbidden", "Operator token required.");
    const res = await getArchiveBatchFiles(Number(wanted));
    if (!res) return fail(404, "batch_not_found", "No such batch.");
    return json({ ok: true, ...res });
  }
  const [batches, reviews] = await Promise.all([sqliteStore.getArchiveBatches(), sqliteStore.getAllReviews()]);
  const unbatched = reviews.filter((r) => !r.githubArchiveCommit && r.admissionStatus === "admitted" && r.authStatus === "verified");
  return json(
    {
      archiveBatches: batches,
      pendingForNextBatch: unbatched.length,
      unmirroredBatches: batches.filter((b) => !b.commitSha).map((b) => b.batchSeq),
    },
    200,
    { "access-control-allow-origin": "*" }
  );
}

/**
 * Operator only (Authorization: Bearer $REFXIV_ADMIN_TOKEN).
 *   {}                                         seal the waiting reviews into a new batch; returns its files
 *   {"batchSeq":n,"commitSha":"…","repo":"owner/name"}   record that batch n was pushed in that commit
 */
export async function POST(req: NextRequest) {
  if (!isAdminRequest(req)) return fail(403, "forbidden", "Operator token required.");
  let body: { batchSeq?: unknown; commitSha?: unknown; repo?: unknown } = {};
  try {
    const text = await req.text();
    if (text.trim()) body = JSON.parse(text);
  } catch {
    return fail(400, "invalid_json", "The request body is not valid JSON.");
  }

  if (body.batchSeq !== undefined || body.commitSha !== undefined) {
    const res = await recordArchiveMirror({
      batchSeq: Number(body.batchSeq),
      commitSha: String(body.commitSha ?? "").toLowerCase(),
      repo: String(body.repo ?? ""),
    });
    if (!res.ok) return fail(res.status, res.error, res.message);
    return json({ ok: true, batch: res.batch });
  }

  const batch = await runArchiveBatchCommit();
  if (!batch) return json({ ok: true, message: "No reviews are waiting to be sealed.", batch: null });
  const withFiles = await getArchiveBatchFiles(batch.batchSeq);
  return json({ ok: true, batch, files: withFiles?.files ?? [] }, 201);
}
