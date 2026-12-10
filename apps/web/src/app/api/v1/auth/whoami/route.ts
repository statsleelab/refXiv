import {
  authenticateRequest,
  isAuthRequired,
  isDeviceFlowConfigured,
  isGithubWebConfigured,
  isOrcidConfigured,
} from "@/lib/auth";
import { sqliteStore } from "@/lib/db/sqlite";
import { json, preflight } from "@/lib/http";
import type { NextRequest } from "next/server";

export const dynamic = "force-dynamic";
export const OPTIONS = preflight;

export async function GET(req: NextRequest) {
  const auth = await authenticateRequest(req);
  const user = auth ? await sqliteStore.getUserByHandle(auth.handle) : null;
  return json(
    {
      authenticated: Boolean(auth),
      handle: auth?.handle ?? null,
      method: auth?.method ?? null,
      expiresAt: auth?.expiresAt ?? null,
      orcidId: user?.orcidId ?? null,
      authRequired: isAuthRequired(),
      githubWebSignIn: isGithubWebConfigured(),
      githubDeviceFlow: isDeviceFlowConfigured(),
      orcidLinking: isOrcidConfigured(),
    },
    200,
    { "cache-control": "no-store" }
  );
}
