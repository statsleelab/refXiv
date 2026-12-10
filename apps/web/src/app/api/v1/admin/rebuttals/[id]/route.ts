import { isAdminRequest } from "@/lib/auth";
import { sqliteStore } from "@/lib/db/sqlite";
import { fail, json, readJsonBody } from "@/lib/http";
import type { NextRequest } from "next/server";

export const dynamic = "force-dynamic";

/**
 * Operator-only: mark an author response as coming from a confirmed author of the paper, or undo
 * that. Body: {"authorshipConfirmed": true|false}. Requires `Authorization: Bearer $REFXIV_ADMIN_TOKEN`.
 */
export async function POST(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  if (!isAdminRequest(req)) return fail(403, "forbidden", "Operator token required.");
  const { id } = await context.params;
  const body = await readJsonBody(req, 1024);
  if (!body.ok) return body.response;
  const confirmed = (body.value as { authorshipConfirmed?: unknown })?.authorshipConfirmed;
  if (typeof confirmed !== "boolean") return fail(400, "invalid_body", 'Send {"authorshipConfirmed": true} or false.');
  if (!(await sqliteStore.setRebuttalAuthorship(id, confirmed))) return fail(404, "rebuttal_not_found", "No such author response.");
  return json({ ok: true, id, authorshipConfirmed: confirmed });
}

/** Operator-only: remove an author response (for example one posted by someone who is not an author). */
export async function DELETE(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  if (!isAdminRequest(req)) return fail(403, "forbidden", "Operator token required.");
  const { id } = await context.params;
  if (!(await sqliteStore.deleteRebuttal(id))) return fail(404, "rebuttal_not_found", "No such author response.");
  return json({ ok: true, id, removed: true });
}
