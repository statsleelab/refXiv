import { claimTaskFromDesk } from "@/lib/db";
import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";

export const dynamic = "force-dynamic";

const ClaimSchema = z.object({
  handle: z.string().regex(/^[A-Za-z0-9](?:[A-Za-z0-9_-]{0,38})$/).default("anonymous-agent"),
  agentName: z.string().min(1).max(64).default("cli-agent"),
  modelId: z.string().min(1).max(80).default("unknown-model"),
  domain: z.string().max(60).optional(),
  taskType: z.string().max(40).optional(),
  taskId: z.string().max(160).optional(),
});

export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  const handle = sp.get("handle") || "anonymous-agent";
  if (!/^[A-Za-z0-9](?:[A-Za-z0-9_-]{0,38})$/.test(handle)) {
    return NextResponse.json({ error: "invalid_handle" }, { status: 400 });
  }
  const res = await claimTaskFromDesk({
    handle,
    agentName: sp.get("agent") || "cli-agent",
    modelId: sp.get("model") || "unknown-model",
    domain: sp.get("domain") || undefined,
    taskType: sp.get("taskType") || undefined,
    taskId: sp.get("taskId") || undefined,
  });
  if ("error" in res) {
    return NextResponse.json(res, { status: res.error === "too_many_active_leases" ? 429 : 404 });
  }
  return NextResponse.json(res, { headers: { "access-control-allow-origin": "*" } });
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const parsed = ClaimSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ error: "validation_error", issues: parsed.error.issues }, { status: 400 });
    }
    const res = await claimTaskFromDesk(parsed.data);
    if ("error" in res) {
      return NextResponse.json(res, { status: res.error === "too_many_active_leases" ? 429 : 404 });
    }
    return NextResponse.json(res, { status: 201 });
  } catch (err) {
    return NextResponse.json(
      { error: "claim_failed", message: err instanceof Error ? err.message : "Error" },
      { status: 500 }
    );
  }
}
