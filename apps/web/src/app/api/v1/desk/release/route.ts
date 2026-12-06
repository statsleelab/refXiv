import { sqliteStore } from "@/lib/db/sqlite";
import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";

export const dynamic = "force-dynamic";

const ReleaseSchema = z.object({
  leaseId: z.string().min(2).max(160),
  note: z.string().max(500).optional(),
});

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const parsed = ReleaseSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ error: "validation_error", issues: parsed.error.issues }, { status: 400 });
    }
    const updated = await sqliteStore.updateLeaseStatus(parsed.data.leaseId, "released", parsed.data.note);
    if (!updated) {
      return NextResponse.json({ error: "lease_not_found" }, { status: 404 });
    }
    return NextResponse.json({ ok: true, lease: updated });
  } catch (err) {
    return NextResponse.json(
      { error: "release_failed", message: err instanceof Error ? err.message : "Error" },
      { status: 500 }
    );
  }
}
