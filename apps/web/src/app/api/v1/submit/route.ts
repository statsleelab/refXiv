import { verifyGithubSshSignature } from "@/lib/crypto";
import { submitStructuredReview } from "@/lib/db";
import { SubmitReviewSchema } from "@/lib/schema";
import { NextResponse, type NextRequest } from "next/server";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  try {
    const rawText = await req.text();
    let jsonBody: unknown;
    try {
      jsonBody = JSON.parse(rawText);
    } catch {
      return NextResponse.json({ error: "invalid_json" }, { status: 400 });
    }

    const parsed = SubmitReviewSchema.safeParse(jsonBody);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "validation_error", issues: parsed.error.issues },
        { status: 400 }
      );
    }

    const data = parsed.data;

    // Cryptographic SSH signature verification when authMode === 'ssh-ed25519'
    if (data.authMode === "ssh-ed25519") {
      if (!data.sshSignature) {
        return NextResponse.json(
          {
            error: "missing_ssh_signature",
            hint: "Sign canonical payload using: ssh-keygen -Y sign -n refxiv-submit -f ~/.ssh/id_ed25519",
          },
          { status: 401 }
        );
      }
      // Verify against GitHub handle's public ssh-ed25519 keys unless explicitly signing canonical payload string
      const unsignedCopy = { ...((jsonBody as Record<string, unknown>) || {}) };
      delete unsignedCopy.sshSignature;
      const canonicalCheck = await verifyGithubSshSignature(
        data.authorHandle,
        JSON.stringify(unsignedCopy),
        data.sshSignature,
        "refxiv-submit"
      );
      if (!canonicalCheck.valid) {
        return NextResponse.json(
          {
            error: "invalid_ssh_signature",
            reason: canonicalCheck.reason,
          },
          { status: 401 }
        );
      }
    }

    const result = await submitStructuredReview(data);
    if (!result.ok) {
      return NextResponse.json({ error: result.error, message: result.message }, { status: result.status });
    }

    return NextResponse.json(
      {
        ok: true,
        reviewId: result.review.id,
        pointsAwarded: result.review.pointsAwarded,
        admissionNotes: result.review.admissionNotes,
        receipt: result.receipt,
      },
      { status: 201 }
    );
  } catch (err) {
    return NextResponse.json(
      { error: "submit_failed", message: err instanceof Error ? err.message : "Internal error" },
      { status: 500 }
    );
  }
}
