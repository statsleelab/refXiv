import { recordHumanMicroAudit } from "@/lib/db";
import { MicroAuditSchema } from "@/lib/schema";
import { NextResponse, type NextRequest } from "next/server";

export const dynamic = "force-dynamic";

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    const body = await req.json();
    const parsed = MicroAuditSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ error: "validation_error", issues: parsed.error.issues }, { status: 400 });
    }

    const audit = await recordHumanMicroAudit({
      reviewId: id,
      findingIndex: parsed.data.findingIndex,
      auditorHandle: parsed.data.auditorHandle,
      auditorOrcid: parsed.data.auditorOrcid || null,
      vote: parsed.data.vote,
      evidenceNote: parsed.data.evidenceNote || null,
    });

    if (!audit) {
      return NextResponse.json({ error: "review_not_found" }, { status: 404 });
    }

    return NextResponse.json({ ok: true, audit }, { status: 201 });
  } catch (err) {
    return NextResponse.json(
      { error: "audit_failed", message: err instanceof Error ? err.message : "Error" },
      { status: 500 }
    );
  }
}
