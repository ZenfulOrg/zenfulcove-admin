import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { appendLogs } from "@/lib/activity-log";
import { createJob, parseHostBuddyPayload, saveWebhookSample } from "@/lib/maintenance";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// HostBuddy action-item webhook (Settings > Notifications Settings > Add
// Recipient > Webhook, filtered to the Maintenance category). The URL carries a
// secret token because HostBuddy can't add custom headers:
//   https://stay.zenfulcove.com/api/maintenance/hostbuddy?token=<MAINTENANCE_WEBHOOK_TOKEN>
function tokenOk(request) {
  const expected = String(process.env.MAINTENANCE_WEBHOOK_TOKEN || "");
  const given = new URL(request.url).searchParams.get("token") || request.headers.get("x-webhook-token") || "";
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return expected.length >= 16 && a.length === b.length && timingSafeEqual(a, b);
}

async function readBody(request) {
  const type = request.headers.get("content-type") || "";
  if (type.includes("application/json")) return request.json().catch(() => ({}));
  if (type.includes("form")) {
    const form = await request.formData();
    return Object.fromEntries([...form.entries()].map(([k, v]) => [k, String(v)]));
  }
  const text = await request.text();
  try {
    return JSON.parse(text);
  } catch {
    return { text };
  }
}

export async function GET(request) {
  // Lets HostBuddy (or a person) check the URL is reachable.
  if (!tokenOk(request)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  return NextResponse.json({ ok: true });
}

export async function POST(request) {
  if (!tokenOk(request)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const payload = await readBody(request);
  await saveWebhookSample(payload, { source: "hostbuddy" }).catch(() => {});

  const parsed = parseHostBuddyPayload(payload);
  // The HostBuddy recipient should already be filtered to Maintenance; this is
  // a second guard in case it isn't.
  if (parsed.category && !/maint|repair|broken/i.test(parsed.category)) {
    return NextResponse.json({ ok: true, skipped: `category ${parsed.category}` });
  }

  try {
    const { job, duplicate } = await createJob({
      source: "hostbuddy",
      property: parsed.property,
      summary: parsed.summary,
      guestFirstName: parsed.guestFirstName,
      reservationId: parsed.reservationId,
      urgent: parsed.urgent,
      dedupeKey: parsed.externalId ? `hostbuddy:${parsed.externalId}` : "",
    });
    if (duplicate) return NextResponse.json({ ok: true, duplicate: true });
    await appendLogs([
      {
        timestamp: new Date().toISOString(),
        automation: "Maintenance Dispatch",
        property: job.property || "unknown",
        action: `Job #${job.id} from HostBuddy`,
        status: job.status,
        urgent: job.urgent,
      },
    ]).catch(() => {});
    return NextResponse.json({ ok: true, jobId: job.id, status: job.status });
  } catch (err) {
    console.error("[maintenance] hostbuddy webhook failed:", err);
    return NextResponse.json({ ok: false, error: err?.message || "failed" }, { status: 500 });
  }
}
