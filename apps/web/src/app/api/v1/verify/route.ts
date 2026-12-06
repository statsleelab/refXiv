import { getPublicKeyFingerprint, verifyReceiptSignature } from "@/lib/crypto";
import { getReviewCertificate } from "@/lib/db";
import { NextResponse, type NextRequest } from "next/server";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as {
      reviewId?: string;
      payload?: unknown;
      signature?: string;
      signatureEd25519?: string;
      receipt?: {
        reviewId?: string;
        payload?: unknown;
        signature?: string;
        signatureEd25519?: string;
      };
      publicKeyPem?: string;
    };

    const resolvedReviewId = body.reviewId || body.receipt?.reviewId;
    const resolvedPayload = body.payload ?? body.receipt?.payload;
    const resolvedSignature =
      body.signature ||
      body.signatureEd25519 ||
      body.receipt?.signature ||
      body.receipt?.signatureEd25519;

    if (resolvedReviewId && !resolvedPayload) {
      const cert = await getReviewCertificate(resolvedReviewId);
      if (!cert) {
        return NextResponse.json({ valid: false, error: "review_not_found" }, { status: 404 });
      }
      const valid = verifyReceiptSignature(cert.review.receiptPayload, cert.review.receiptSigEd25519);
      return NextResponse.json({
        valid,
        algorithm: "Ed25519",
        keyFingerprint: getPublicKeyFingerprint(),
        receiptId: cert.review.receiptId,
        reviewId: cert.review.id,
        paperCanonicalId: cert.paper?.canonicalId ?? cert.review.receiptPayload.paperCanonicalId,
        payload: cert.review.receiptPayload,
        signature: cert.review.receiptSigEd25519,
      });
    }

    if (!resolvedPayload || !resolvedSignature) {
      return NextResponse.json(
        { valid: false, error: "Provide either reviewId OR both payload and signature (or receipt)" },
        { status: 400 }
      );
    }

    const valid = verifyReceiptSignature(resolvedPayload, resolvedSignature, body.publicKeyPem);
    return NextResponse.json({
      valid,
      algorithm: "Ed25519",
      keyFingerprint: getPublicKeyFingerprint(),
    });
  } catch (err) {
    return NextResponse.json(
      { valid: false, error: err instanceof Error ? err.message : "Invalid input" },
      { status: 400 }
    );
  }
}
