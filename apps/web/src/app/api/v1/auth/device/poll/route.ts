import { pollDeviceFlow } from "@/lib/auth";
import { fail, json, limited, preflight, readJsonBody } from "@/lib/http";
import type { NextRequest } from "next/server";

export const dynamic = "force-dynamic";
export const OPTIONS = preflight;

export async function POST(req: NextRequest) {
  const over = limited(req, "auth-device-poll", 60, 60_000);
  if (over) return over;
  const body = await readJsonBody(req, 4096);
  if (!body.ok) return body.response;
  const deviceCode = String((body.value as { deviceCode?: unknown })?.deviceCode ?? "");
  if (!deviceCode) return fail(400, "validation_error", "Send {deviceCode}.");

  const res = await pollDeviceFlow(deviceCode);
  if (res.status === "pending") return json({ status: "pending", slowDown: res.slowDown }, 202);
  if (res.status === "error") return fail(400, "device_flow_failed", res.reason);
  return json({ status: "ok", handle: res.handle, token: res.token }, 201);
}
