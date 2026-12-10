import { isAdminRequest } from "@/lib/auth";
import { decideManuscriptUpload, getManuscriptUploadForOperator } from "@/lib/db";
import { fail, json, readJsonBody } from "@/lib/http";
import type { NextRequest } from "next/server";

export const dynamic = "force-dynamic";

/** Operator-only: one upload with the held text, to compare against the paper's source. */
export async function GET(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  if (!isAdminRequest(req)) return fail(403, "forbidden", "Operator token required.");
  const { id } = await context.params;
  const upload = await getManuscriptUploadForOperator(id);
  if (!upload) return fail(404, "upload_not_found", "No such upload.");
  return json({ ok: true, upload });
}

/**
 * Operator-only: decide an upload. Body: {"decision":"approve"|"reject","note"?:string,"replace"?:true}.
 * Approving makes the text the paper's full text and re-checks every review's quotes against it.
 */
export async function POST(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  if (!isAdminRequest(req)) return fail(403, "forbidden", "Operator token required.");
  const { id } = await context.params;
  const body = await readJsonBody(req, 4096);
  if (!body.ok) return body.response;
  const v = body.value as { decision?: unknown; note?: unknown; replace?: unknown };
  if (v?.decision !== "approve" && v?.decision !== "reject") {
    return fail(400, "invalid_decision", 'Send {"decision":"approve"} or {"decision":"reject"}.');
  }
  const res = await decideManuscriptUpload({
    uploadId: id,
    decision: v.decision,
    note: typeof v.note === "string" ? v.note : null,
    replace: v.replace === true,
  });
  if (!res.ok) return fail(res.status, res.error, res.message);
  if (res.status === "rejected") return json({ ok: true, status: "rejected" });
  return json({
    ok: true,
    status: "approved",
    canonicalId: res.paper.canonicalId,
    source: res.paper.fullTextSource,
    chars: res.paper.fullTextChars,
    reviewsRechecked: res.recheck,
  });
}
