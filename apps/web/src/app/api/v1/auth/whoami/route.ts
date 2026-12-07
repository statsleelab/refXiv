import { authenticateRequest, isAuthRequired, isDeviceFlowConfigured } from "@/lib/auth";
import { json, preflight } from "@/lib/http";
import type { NextRequest } from "next/server";

export const dynamic = "force-dynamic";
export const OPTIONS = preflight;

export async function GET(req: NextRequest) {
  const auth = await authenticateRequest(req);
  return json({
    authenticated: Boolean(auth),
    handle: auth?.handle ?? null,
    method: auth?.method ?? null,
    authRequired: isAuthRequired(),
    githubDeviceFlow: isDeviceFlowConfigured(),
  });
}
