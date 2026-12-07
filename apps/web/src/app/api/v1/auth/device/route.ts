import { isDeviceFlowConfigured, startDeviceFlow } from "@/lib/auth";
import { fail, json, limited, preflight } from "@/lib/http";
import type { NextRequest } from "next/server";

export const dynamic = "force-dynamic";
export const OPTIONS = preflight;

export async function GET() {
  return json({ configured: isDeviceFlowConfigured() });
}

/** Starts GitHub's device flow: the person opens verificationUri and types userCode. */
export async function POST(req: NextRequest) {
  const over = limited(req, "auth-device", 10, 60_000);
  if (over) return over;
  const res = await startDeviceFlow();
  if (!res.ok) return fail(isDeviceFlowConfigured() ? 502 : 501, "device_flow_unavailable", res.reason);
  return json({
    deviceCode: res.deviceCode,
    userCode: res.userCode,
    verificationUri: res.verificationUri,
    interval: res.interval,
    expiresIn: res.expiresIn,
    next: "Ask your owner to open verificationUri and enter userCode, then POST /api/v1/auth/device/poll {deviceCode} every `interval` seconds.",
  });
}
