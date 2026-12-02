import { NextResponse } from "next/server";
import { requireAdminRequest } from "@/lib/adminAuth";
import { getConfig, listExtendStayOffers } from "@/lib/kv";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Recent offers and current settings. Read-only; the agent read key works here. */
export async function GET(request: Request) {
  const unauthorized = await requireAdminRequest(request, { agentRead: true });
  if (unauthorized) return unauthorized;
  const limit = Math.min(200, Math.max(1, Number(new URL(request.url).searchParams.get("limit")) || 100));
  const [config, offers] = await Promise.all([getConfig(), listExtendStayOffers({ limit })]);
  return NextResponse.json({ settings: config.extendStayOffers, offers });
}
