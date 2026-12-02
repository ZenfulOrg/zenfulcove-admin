import { NextResponse } from "next/server";
import { requireAdminRequest } from "@/lib/adminAuth";
import { getConfig } from "@/lib/kv";
import { simulateExtendStayOffers, todayCentralIso } from "@/lib/extend-stay-runner";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * What the offers WOULD be for website guests arriving on `date` (default
 * today). Saves nothing and sends nothing; the agent read key works here.
 */
export async function GET(request: Request) {
  const unauthorized = await requireAdminRequest(request, { agentRead: true });
  if (unauthorized) return unauthorized;
  const date = new URL(request.url).searchParams.get("date") || todayCentralIso();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return NextResponse.json({ error: "date must be YYYY-MM-DD" }, { status: 400 });
  }
  const config = await getConfig();
  try {
    const results = await simulateExtendStayOffers(config.extendStayOffers, date);
    return NextResponse.json({ date, results });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : String(err) }, { status: 500 });
  }
}
