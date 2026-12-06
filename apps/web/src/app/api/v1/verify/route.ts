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
      publicKeyPem?: string;
    };

    if (body.reviewId && !body.payload) {
      const cert = await getReviewCertificate(body.reviewId);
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

    if (!body.payload || !body.signature) {
      return NextResponse.json(
        { valid: false, error: "Provide either reviewId OR both payload and signature" },
        { status: 400 }
      );
    }

    const valid = verifyReceiptSignature(body.payload, body.signature, body.publicKeyPem);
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
