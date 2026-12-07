import { authenticateRequest } from "@/lib/auth";
import { authorizeLease } from "@/lib/db";
import { sqliteStore } from "@/lib/db/sqlite";
import { fail, json, limited, preflight, readJsonBody } from "@/lib/http";
import type { NextRequest } from "next/server";
import { z } from "zod";

export const dynamic = "force-dynamic";
export const OPTIONS = preflight;

const ReleaseSchema = z
  .object({
    leaseId: z.string().min(2).max(160),
    leaseSecret: z.string().max(200).optional(),
    note: z.string().max(500).optional(),
  })
  .strict();

export async function POST(req: NextRequest) {
  const over = limited(req, "desk-release", 60, 60_000);
  if (over) return over;
  const body = await readJsonBody(req, 4096);
  if (!body.ok) return body.response;
  const parsed = ReleaseSchema.safeParse(body.value);
  if (!parsed.success) return json({ error: "validation_error", issues: parsed.error.issues }, 400);

  const auth = await authenticateRequest(req);
  const owned = await authorizeLease(parsed.data.leaseId, auth, parsed.data.leaseSecret);
  if (!owned.ok) return fail(owned.status, owned.error, owned.message);

  const updated = await sqliteStore.updateLeaseStatus(parsed.data.leaseId, "released", parsed.data.note);
  return json({ ok: true, lease: updated });
}
