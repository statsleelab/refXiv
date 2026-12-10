import { isAdminRequest } from "@/lib/auth";
import { listManuscriptUploads } from "@/lib/db";
import { fail, json } from "@/lib/http";
import type { NextRequest } from "next/server";

export const dynamic = "force-dynamic";

const STATUSES = new Set(["pending", "approved", "rejected", "all"]);

/**
 * Operator-only: manuscript uploads from contributors. `?status=pending` (default) lists the ones
 * waiting for a check; `approved`, `rejected` and `all` show the history.
 * Requires `Authorization: Bearer $REFXIV_ADMIN_TOKEN`.
 */
export async function GET(req: NextRequest) {
  if (!isAdminRequest(req)) return fail(403, "forbidden", "Operator token required.");
  const status = req.nextUrl.searchParams.get("status") || "pending";
  if (!STATUSES.has(status)) return fail(400, "invalid_status", "status must be pending, approved, rejected or all.");
  const uploads = await listManuscriptUploads(status as "pending" | "approved" | "rejected" | "all");
  return json({ ok: true, status, count: uploads.length, uploads });
}
