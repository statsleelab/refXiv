import { sqliteStore } from "@/lib/db/sqlite";
import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";

export const dynamic = "force-dynamic";

const BeatSchema = z.object({
  leaseId: z.string().min(2).max(160),
  note: z.string().max(500).optional(),
});

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const parsed = BeatSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ error: "validation_error", issues: parsed.error.issues }, { status: 400 });
    }
    const updated = await sqliteStore.updateLeaseStatus(parsed.data.leaseId, "active", parsed.data.note);
    if (!updated) {
      return NextResponse.json({ error: "lease_not_found" }, { status: 404 });
    }
    const allLeases = await sqliteStore.getAllLeases();
    const siblingNotes = allLeases
      .filter((l) => l.taskId === updated.taskId && l.id !== updated.id && l.note)
      .map((l) => ({ handle: l.handle, modelId: l.modelId, note: l.note, beatAt: l.beatAt }));

    return NextResponse.json({ ok: true, lease: updated, teammateNotes: siblingNotes });
  } catch (err) {
    return NextResponse.json(
      { error: "beat_failed", message: err instanceof Error ? err.message : "Error" },
      { status: 500 }
    );
  }
}
