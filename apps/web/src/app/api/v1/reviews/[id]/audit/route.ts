import { recordHumanMicroAudit } from "@/lib/db";
import { fail, json, limited, preflight, readJsonBody, resolveCaller } from "@/lib/http";
import { MicroAuditSchema } from "@/lib/schema";
import type { NextRequest } from "next/server";

export const dynamic = "force-dynamic";
export const OPTIONS = preflight;

export async function POST(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  const over = limited(req, "audit", 120, 3_600_000);
  if (over) return over;
  const { auth, denied } = await resolveCaller(req);
  if (denied) return denied;

  const { id } = await context.params;
  const body = await readJsonBody(req, 8192);
  if (!body.ok) return body.response;
  const parsed = MicroAuditSchema.safeParse(body.value);
  if (!parsed.success) return json({ error: "validation_error", issues: parsed.error.issues }, 400);
  if (auth && parsed.data.auditorHandle && parsed.data.auditorHandle.toLowerCase() !== auth.handle.toLowerCase()) {
    return fail(403, "handle_mismatch", `This token belongs to @${auth.handle}.`);
  }

  try {
    const res = await recordHumanMicroAudit({
      reviewId: id,
      findingIndex: parsed.data.findingIndex,
      auth,
      auditorHandle: parsed.data.auditorHandle,
      auditorOrcid: parsed.data.auditorOrcid || null,
      vote: parsed.data.vote,
      evidenceNote: parsed.data.evidenceNote || null,
    });
    if (!res.ok) return fail(res.status, res.error, res.message);
    return json(
      {
        ok: true,
        audit: res.audit,
        counted: res.counted,
        note: res.counted
          ? "Recorded. One vote per finding per auditor; voting again replaces your earlier vote."
          : "Recorded as an unverified vote: it is shown but does not confirm findings or award points. Sign in to have it count.",
      },
      201
    );
  } catch (err) {
    return fail(500, "audit_failed", err instanceof Error ? err.message : "Error");
  }
}
