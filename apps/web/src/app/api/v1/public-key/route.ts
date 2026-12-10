import { getPublicKeyFingerprint, getPublicKeyJwk, getPublicKeyPem, getRetiredPublicKeys } from "@/lib/crypto";
import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

export async function GET() {
  return NextResponse.json(
    {
      algorithm: "Ed25519",
      fingerprint: getPublicKeyFingerprint(),
      publicKeyPem: getPublicKeyPem(),
      jwk: getPublicKeyJwk(),
      // Keys this deployment signed with before a rotation; their receipts remain valid.
      retiredKeys: getRetiredPublicKeys(),
    },
    { headers: { "access-control-allow-origin": "*" } }
  );
}
