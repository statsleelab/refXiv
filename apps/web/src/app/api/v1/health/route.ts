import { SCHEMA_VERSION, sqliteStore } from "@/lib/db/sqlite";
import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

/** Liveness and readiness for the container health check and uptime monitors: can the database be read? */
export async function GET() {
  try {
    await sqliteStore.dataVersion();
    return NextResponse.json({ ok: true, schemaVersion: SCHEMA_VERSION }, { headers: { "cache-control": "no-store" } });
  } catch {
    return NextResponse.json({ ok: false }, { status: 503, headers: { "cache-control": "no-store" } });
  }
}
