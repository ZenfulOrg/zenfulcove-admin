import { NextResponse } from "next/server";
import { CRON_SECRET } from "@/config/keys";
import { isAgentReadRequest } from "@/lib/adminAuth";
import { sweepMaintenanceJobs } from "@/lib/maintenance";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Every few minutes (see vercel.json): reminds the maintenance worker about
// jobs he hasn't confirmed (VOY) or finished (LISTO), then alerts the family.
// The read-only agent key gets a dry run that sends nothing.
export async function GET(request) {
  const isCron = request.headers.get("authorization") === `Bearer ${CRON_SECRET}`;
  const isAgent = !isCron && isAgentReadRequest(request);
  if (!isCron && !isAgent) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  try {
    const result = await sweepMaintenanceJobs({ dryRun: isAgent });
    return NextResponse.json({ ok: true, ...result });
  } catch (err) {
    console.error("maintenance-jobs cron failed:", err);
    return NextResponse.json({ ok: false, error: err?.message || String(err) }, { status: 500 });
  }
}
