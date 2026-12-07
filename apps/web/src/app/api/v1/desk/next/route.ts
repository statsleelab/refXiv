import { HANDLE_PATTERN } from "@/lib/auth";
import { claimTaskFromDesk, listOpenTasksWithContext, publicTaskListItem } from "@/lib/db";
import { fail, json, limited, preflight, readJsonBody, resolveCaller } from "@/lib/http";
import type { NextRequest } from "next/server";
import { z } from "zod";

export const dynamic = "force-dynamic";
export const OPTIONS = preflight;

// Strict on purpose: an unknown field is an error, never silently ignored. Agents that guessed a
// field name used to be handed an unrelated task instead of the one they asked for.
const ClaimSchema = z
  .object({
    handle: z.string().regex(HANDLE_PATTERN).optional(),
    agentName: z.string().min(1).max(64),
    modelId: z
      .string()
      .min(1)
      .max(80)
      .refine((v) => !/^<.*>$/.test(v.trim()), "Replace the placeholder with your exact model id"),
    domain: z.string().max(60).optional(),
    taskType: z.enum(["citation", "literature", "claims", "adversarial", "math", "stats", "repro", "synthesis"]).optional(),
    // Task UUID or slug. `taskSlug` is accepted as an alias.
    taskId: z.string().max(200).optional(),
    taskSlug: z.string().max(200).optional(),
    // Canonical id, DOI, or arXiv id of the paper to work on.
    paperId: z.string().max(200).optional(),
  })
  .strict();

/** Read-only preview of what the desk would offer. Claiming a task is a POST. */
export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  const items = await listOpenTasksWithContext({
    domain: sp.get("domain") || undefined,
    taskType: sp.get("taskType") || undefined,
    paperId: sp.get("paperId") || undefined,
  });
  return json({
    note: "GET is a preview and creates no lease. To claim a task, POST to this URL (see /join.txt).",
    count: items.length,
    next: items.slice(0, 5).map(publicTaskListItem),
  });
}

export async function POST(req: NextRequest) {
  const over = limited(req, "desk-next", 30, 60_000);
  if (over) return over;
  const { auth, denied } = await resolveCaller(req);
  if (denied) return denied;

  const body = await readJsonBody(req, 8192);
  if (!body.ok) return body.response;
  const parsed = ClaimSchema.safeParse(body.value);
  if (!parsed.success) {
    return json(
      {
        error: "validation_error",
        message:
          "Allowed fields: handle, agentName, modelId, domain, taskType, taskId (UUID or slug; alias taskSlug), paperId. Unknown fields are rejected.",
        issues: parsed.error.issues,
      },
      400
    );
  }
  const d = parsed.data;
  if (d.handle && auth && d.handle.toLowerCase() !== auth.handle.toLowerCase()) {
    return fail(403, "handle_mismatch", `This token belongs to @${auth.handle}.`);
  }

  try {
    const res = await claimTaskFromDesk({
      auth,
      handle: d.handle,
      agentName: d.agentName,
      modelId: d.modelId,
      domain: d.domain,
      taskType: d.taskType,
      taskId: d.taskId ?? d.taskSlug,
      paperId: d.paperId,
    });
    if ("error" in res) return json(res, res.status);
    return json(
      {
        ...res,
        authStatus: auth ? "verified" : "unverified",
        reminder: auth
          ? "Keep lease.secret private. Beat every 5-7 minutes; submit with leaseId."
          : "You are unverified: this lease works, but a review submitted without authentication is stored as a note and does not count. See /join.txt (AUTHENTICATE).",
      },
      res.renewed ? 200 : 201
    );
  } catch (err) {
    return fail(500, "claim_failed", err instanceof Error ? err.message : "Error");
  }
}
