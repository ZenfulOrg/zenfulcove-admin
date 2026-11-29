import { NextResponse } from "next/server";
import { isAgentReadRequest, requireAdminRequest } from "@/lib/adminAuth";
import {
  createJob,
  getMaintenanceConfig,
  listJobs,
  listWebhookSamples,
  setMaintenanceConfig,
  translateToSpanish,
  updateJobStatus,
} from "@/lib/maintenance";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function maskPhone(phone) {
  const p = String(phone || "");
  return p.length > 4 ? `${"•".repeat(Math.max(0, p.length - 4))}${p.slice(-4)}` : p;
}

function webhookUrl(request) {
  const token = process.env.MAINTENANCE_WEBHOOK_TOKEN || "";
  if (!token) return "";
  const host = request.headers.get("x-forwarded-host") || request.headers.get("host") || "stay.zenfulcove.com";
  return `https://${host}/api/maintenance/hostbuddy?token=${token}`;
}

// GET: settings, recent jobs and recent webhook payloads. The read-only agent
// key sees everything with phone numbers masked and no webhook URL.
export async function GET(request) {
  const unauthorized = await requireAdminRequest(request, { agentRead: true });
  if (unauthorized) return unauthorized;
  const agent = isAgentReadRequest(request);

  // ?translateTest=1 checks the Spanish translation without sending anything.
  if (new URL(request.url).searchParams.get("translateTest")) {
    const sample = "Guest says the A/C is blowing warm air at the Sky Castle.";
    const diag = {};
    const translated = await translateToSpanish(sample, diag);
    return NextResponse.json({ sample, translated, translatedOk: translated !== sample, diag });
  }

  const [config, jobs, samples] = await Promise.all([
    getMaintenanceConfig(),
    listJobs({ limit: 50 }),
    listWebhookSamples(),
  ]);

  const mask = (c) => ({ ...c, phone: agent ? maskPhone(c.phone) : c.phone });
  return NextResponse.json({
    config: { ...config, workers: config.workers.map(mask), notify: config.notify.map(mask) },
    jobs: jobs.map((j) => ({ ...j, workerPhone: agent ? maskPhone(j.workerPhone) : j.workerPhone })),
    samples: agent ? samples.map((s) => ({ at: s.at, keys: Object.keys(s.payload || {}) , payload: s.payload })) : samples,
    whatsappConfigured: Boolean(process.env.TWILIO_WHATSAPP_FROM),
    whatsappTemplateConfigured: Boolean(process.env.TWILIO_WA_MX_JOB_TEMPLATE_SID),
    webhookUrl: agent ? "" : webhookUrl(request),
  });
}

// POST { action: "saveConfig", config } | { action: "testJob", property, summary }
//      | { action: "setStatus", id, status: "done" | "cancelled" }
export async function POST(request) {
  const unauthorized = await requireAdminRequest(request);
  if (unauthorized) return unauthorized;

  const body = await request.json().catch(() => ({}));
  try {
    if (body.action === "saveConfig") {
      const config = await setMaintenanceConfig(body.config || {});
      return NextResponse.json({ ok: true, config });
    }
    if (body.action === "testJob") {
      const { job } = await createJob({
        source: "test",
        test: true,
        property: body.property || "Sky Castle",
        summary: body.summary || "TEST: Guest says the A/C is blowing warm air. This is only a test of the maintenance alerts.",
      });
      return NextResponse.json({ ok: true, job });
    }
    if (body.action === "createJob") {
      const { job } = await createJob({
        source: "manual",
        property: body.property,
        summary: body.summary,
        urgent: Boolean(body.urgent),
      });
      return NextResponse.json({ ok: true, job });
    }
    if (body.action === "setStatus") {
      const job = await updateJobStatus(body.id, body.status, body.note);
      return NextResponse.json({ ok: true, job });
    }
    return NextResponse.json({ error: "Unknown action." }, { status: 400 });
  } catch (err) {
    return NextResponse.json({ error: err?.message || "Failed." }, { status: 500 });
  }
}
