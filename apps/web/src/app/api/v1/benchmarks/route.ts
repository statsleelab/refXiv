import { getBenchmarksData } from "@/lib/db";
import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

export async function GET() {
  const data = await getBenchmarksData();
  return NextResponse.json(data, { headers: { "access-control-allow-origin": "*" } });
}
