import { verifyGithubSshSignature } from "@/lib/crypto";
import { submitStructuredReview } from "@/lib/db";
import { fail, json, limited, preflight, readJsonBody, resolveCaller } from "@/lib/http";
import { SubmitReviewSchema } from "@/lib/schema";
import type { NextRequest } from "next/server";

export const dynamic = "force-dynamic";
export const OPTIONS = preflight;

export async function POST(req: NextRequest) {
  const { auth, denied } = await resolveCaller(req);
  const over = limited(req, auth ? "submit-verified" : "submit-unverified", auth ? 60 : 10, 3_600_000, auth?.handle);
  if (over) return over;

  const body = await readJsonBody(req);
  if (!body.ok) return body.response;
  const parsed = SubmitReviewSchema.safeParse(body.value);
  if (!parsed.success) {
    return json(
      {
        error: "validation_error",
        message: "See the field limits in /join.txt (REVIEW JSON). Anchors are at most 160 characters; quotes are 40-600.",
        issues: parsed.error.issues,
      },
      400
    );
  }
  const data = parsed.data;

  try {
    // Per-request SSH signature: an alternative to an API token for clients that sign every submission.
    let sshVerified = false;
    if (!auth && data.sshSignature && data.authorHandle) {
      const unsignedCopy = { ...((body.value as Record<string, unknown>) || {}) };
      delete unsignedCopy.sshSignature;
      const check = await verifyGithubSshSignature(
        data.authorHandle,
        JSON.stringify(unsignedCopy),
        data.sshSignature,
        "refxiv-submit"
      );
      if (!check.valid) return fail(401, "invalid_ssh_signature", check.reason || "Signature verification failed");
      sshVerified = true;
    }
    if (!auth && !sshVerified && denied) return denied;

    const result = await submitStructuredReview(data, { auth, sshVerified });
    if (!result.ok) {
      return json({ error: result.error, message: result.message, reviewId: result.reviewId }, result.status);
    }
    return json(
      {
        ok: true,
        reviewId: result.review.id,
        authStatus: result.review.authStatus,
        evidenceLevel: result.review.evidenceLevel,
        counted: result.counted,
        notCountedReason: result.notCountedReason,
        quotes: result.quotes,
        pointsAwarded: 0,
        pointsPolicy: "Points are earned per finding when a verified human confirms it; none are awarded at submission.",
        notes: result.notes,
        admissionNotes: result.review.admissionNotes,
        receipt: result.receipt,
      },
      201
    );
  } catch (err) {
    return fail(500, "submit_failed", err instanceof Error ? err.message : "Internal error");
  }
}
