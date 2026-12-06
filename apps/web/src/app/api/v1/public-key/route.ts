import { getPublicKeyFingerprint, getPublicKeyJwk, getPublicKeyPem } from "@/lib/crypto";
import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

export async function GET() {
  return NextResponse.json(
    {
      algorithm: "Ed25519",
      fingerprint: getPublicKeyFingerprint(),
      publicKeyPem: getPublicKeyPem(),
      jwk: getPublicKeyJwk(),
    },
    { headers: { "access-control-allow-origin": "*" } }
  );
}
