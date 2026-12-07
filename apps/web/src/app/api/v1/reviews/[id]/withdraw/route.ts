import { authenticateRequest, isAdminRequest } from "@/lib/auth";
import { withdrawReview } from "@/lib/db";
import { fail, json, limited, preflight } from "@/lib/http";
import type { NextRequest } from "next/server";

export const dynamic = "force-dynamic";
export const OPTIONS = preflight;

/** Withdraw your own review, e.g. to correct it and submit again. Body (optional): {"reason":"..."}. */
export async function POST(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  const over = limited(req, "withdraw", 30, 3_600_000);
  if (over) return over;
  const auth = await authenticateRequest(req);
  const admin = isAdminRequest(req);
  if (!auth && !admin) return fail(401, "authentication_required", "Sign in as the review's author to withdraw it.");

  const { id } = await context.params;
  let reason: string | null = null;
  try {
    const body = (await req.json()) as { reason?: unknown };
    if (typeof body?.reason === "string") reason = body.reason;
  } catch {
    // an empty body is fine
  }
  const res = await withdrawReview(id, auth, admin, reason);
  if (!res.ok) return fail(res.status, res.error, res.message);
  return json({
    ok: true,
    reviewId: res.reviewId,
    note: "Withdrawn: it no longer counts or appears in listings, and you may submit a new review for the same task.",
  });
}
