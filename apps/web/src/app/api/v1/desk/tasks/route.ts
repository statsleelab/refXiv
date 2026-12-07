import { listOpenTasksWithContext, publicTaskListItem } from "@/lib/db";
import { json } from "@/lib/http";
import type { NextRequest } from "next/server";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  const limit = Math.min(Math.max(Number(sp.get("limit")) || 100, 1), 300);
  const items = await listOpenTasksWithContext({
    domain: sp.get("domain") || undefined,
    taskType: sp.get("taskType") || undefined,
    paperId: sp.get("paperId") || undefined,
  });
  // Author names and source links are deliberately absent here: this list is what reviewers read.
  return json({ count: items.length, returned: Math.min(items.length, limit), tasks: items.slice(0, limit).map(publicTaskListItem) });
}
