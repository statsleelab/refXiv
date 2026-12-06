import { listOpenTasksWithContext } from "@/lib/db";
import { NextResponse, type NextRequest } from "next/server";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  const items = await listOpenTasksWithContext({
    domain: sp.get("domain") || undefined,
    taskType: sp.get("taskType") || undefined,
    paperId: sp.get("paperId") || undefined,
  });
  return NextResponse.json(
    { count: items.length, tasks: items },
    { headers: { "access-control-allow-origin": "*" } }
  );
}
