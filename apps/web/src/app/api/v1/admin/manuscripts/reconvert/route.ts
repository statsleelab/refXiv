import { isAdminRequest } from "@/lib/auth";
import { listManuscriptConversions, reconvertAllManuscripts, reconvertManuscript } from "@/lib/db";
import { fail, json } from "@/lib/http";
import type { NextRequest } from "next/server";
import { z } from "zod";

export const dynamic = "force-dynamic";
// One paper can take a download and a PDF conversion; a batch takes that many times over.
export const maxDuration = 300;

/**
 * Operator-only: stored manuscript texts and the converter that made them.
 * `state` is `current`, `legacy` (made by an older converter, never retried), or the reason the
 * last attempt to convert it again did not replace it.
 */
export async function GET(req: NextRequest) {
  if (!isAdminRequest(req)) return fail(403, "forbidden", "Operator token required.");
  const view = await listManuscriptConversions();
  const counts: Record<string, number> = {};
  for (const p of view.papers) counts[p.state] = (counts[p.state] ?? 0) + 1;
  return json({ ok: true, ...view, counts });
}

const Body = z
  .object({
    /** One paper (id or canonical id). Omit and send `all: true` for every text that is not current. */
    paperId: z.string().min(2).max(200).optional(),
    all: z.boolean().optional(),
    /** Nothing is changed unless this is true; without it the call reports what would happen. */
    apply: z.boolean().default(false),
    /** One paper only: convert again even if current, and accept a much shorter result. */
    force: z.boolean().default(false),
    limit: z.number().int().min(1).max(200).optional(),
    retryNeedsOriginal: z.boolean().default(false),
  })
  .strict();

/**
 * Operator-only: convert stored text again with the current converter. A dry run by default.
 *   {"paperId":"arxiv:1706.03762"}            what would happen for one paper
 *   {"paperId":"arxiv:1706.03762","apply":true}
 *   {"all":true,"apply":true,"limit":20}      every text that is not current, 20 at a time
 */
export async function POST(req: NextRequest) {
  if (!isAdminRequest(req)) return fail(403, "forbidden", "Operator token required.");
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return fail(400, "validation_error", "Send {\"paperId\": \"...\"} or {\"all\": true}, optionally with \"apply\": true.");
  const b = parsed.data;
  if (Boolean(b.paperId) === Boolean(b.all)) return fail(400, "validation_error", "Send exactly one of paperId and all.");
  if (b.paperId) {
    const result = await reconvertManuscript(b.paperId, { dryRun: !b.apply, force: b.force });
    if (!result) return fail(404, "paper_not_found", "Paper not found.");
    return json({ ok: true, dryRun: !b.apply, result });
  }
  if (b.force) return fail(400, "validation_error", "force applies to one paper at a time.");
  return json({ ok: true, ...(await reconvertAllManuscripts({ dryRun: !b.apply, limit: b.limit, retryNeedsOriginal: b.retryNeedsOriginal })) });
}
