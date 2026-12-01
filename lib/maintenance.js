// Maintenance dispatch: guest-reported issues (from HostBuddy's action-item
// webhook, or created by hand) become numbered jobs. The on-site maintenance
// worker gets a Spanish WhatsApp/SMS, confirms with VOY ("on my way") and LISTO
// ("done"), and the family is told at each step. A cron sweep sends reminders
// and escalates when nobody confirms.
import { Redis } from "@upstash/redis";
import { TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_FROM_NUMBER } from "@/config/keys";

const redis = new Redis({
  url: process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL,
  token: process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN,
});

const CONFIG_KEY = "zenfulcove:maintenance:config";
const JOB_KEY_PREFIX = "zenfulcove:maintenance:job:";
const JOB_INDEX_KEY = "zenfulcove:maintenance:jobs";
const JOB_SEQ_KEY = "zenfulcove:maintenance:seq";
const WEBHOOK_SAMPLES_KEY = "zenfulcove:maintenance:webhook-samples";
const DEDUPE_KEY_PREFIX = "zenfulcove:maintenance:dedupe:";
const TIME_ZONE = "America/Chicago";

export const DEFAULT_MAINTENANCE_CONFIG = {
  enabled: false,
  workers: [], // [{ name, phone, channel: "whatsapp" | "sms" }]
  notify: [], // [{ name, phone, channel: "whatsapp" | "sms" }]
  ackMinutes: 15,
  urgentAckMinutes: 5,
  doneHours: 4,
  notifyFamilyOnNew: true,
  translateToSpanish: true,
};

const URGENT_PATTERNS = [
  /\b(leak|leaking|flood|flooding|water everywhere|burst)\b/i,
  /\bno (water|power|electricity|hot water|heat|heating|a\/?c|air)\b/i,
  /\b(a\/?c|air ?condition\w*|heater|heat)\b.{0,30}\b(not|isn'?t|won'?t|doesn'?t|stopped|broken|out)\b/i,
  /\b(a\/?c|air ?condition\w*|air)\b.{0,30}\b(warm|hot|not cool\w*|isn'?t cool\w*|no cold)\b/i,
  /\b(heater|heat|heating)\b.{0,30}\b(cold|not warm\w*|isn'?t warm\w*)\b/i,
  /\b(too|very|really|so) (hot|cold) (inside|in the (unit|dome|room|cabin|house))\b/i,
  /\b(gas smell|smell(s)? (like )?gas|smoke|fire|sparks?)\b/i,
  /\b(locked out|can'?t get in|door (won'?t|will not) (open|lock)|lock (is )?broken)\b/i,
  /\b(toilet|sewage)\b.{0,30}\b(overflow\w*|backed up|clogged)\b/i,
  /\b(snake|scorpion|wasp nest|bees?)\b.{0,30}\b(in|inside)\b/i,
];

function clean(value) {
  return String(value ?? "").trim();
}

export function normalizePhoneLoose(value) {
  const raw = clean(value).replace(/^whatsapp:/i, "");
  const digits = raw.replace(/[^\d+]/g, "");
  if (!digits) return "";
  if (digits.startsWith("+")) return `+${digits.slice(1).replace(/\D/g, "")}`;
  const only = digits.replace(/\D/g, "");
  if (only.length === 10) return `+1${only}`;
  if (only.length === 11 && only.startsWith("1")) return `+${only}`;
  return `+${only}`;
}

function formatTime(ms) {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: TIME_ZONE,
    hour: "numeric",
    minute: "2-digit",
    month: "short",
    day: "numeric",
  }).format(new Date(ms));
}

// ---------------------------------------------------------------- config

function sanitizeContact(entry = {}) {
  const channel = clean(entry.channel).toLowerCase() === "whatsapp" ? "whatsapp" : "sms";
  return {
    name: clean(entry.name).slice(0, 60),
    phone: normalizePhoneLoose(entry.phone),
    channel,
  };
}

export function sanitizeMaintenanceConfig(input = {}) {
  const base = { ...DEFAULT_MAINTENANCE_CONFIG, ...(input || {}) };
  const num = (v, fallback, min, max) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
  };
  return {
    enabled: Boolean(base.enabled),
    workers: (Array.isArray(base.workers) ? base.workers : [])
      .map(sanitizeContact)
      .filter((c) => c.phone),
    notify: (Array.isArray(base.notify) ? base.notify : [])
      .map(sanitizeContact)
      .filter((c) => c.phone),
    ackMinutes: num(base.ackMinutes, 15, 2, 240),
    urgentAckMinutes: num(base.urgentAckMinutes, 5, 1, 120),
    doneHours: num(base.doneHours, 4, 0.5, 72),
    notifyFamilyOnNew: base.notifyFamilyOnNew !== false,
    translateToSpanish: base.translateToSpanish !== false,
  };
}

export async function getMaintenanceConfig() {
  const stored = await redis.get(CONFIG_KEY);
  return sanitizeMaintenanceConfig(stored || {});
}

export async function setMaintenanceConfig(input) {
  const next = sanitizeMaintenanceConfig(input);
  await redis.set(CONFIG_KEY, next);
  return next;
}

// ---------------------------------------------------------------- sending

function encodeBasicAuth(user, pass) {
  return Buffer.from(`${user}:${pass}`).toString("base64");
}

function whatsappFrom() {
  return clean(process.env.TWILIO_WHATSAPP_FROM);
}

// Sends to one contact on its preferred channel. WhatsApp is used only when a
// WhatsApp sender is configured (env TWILIO_WHATSAPP_FROM); otherwise it falls
// back to SMS so the job still reaches the person. A business-initiated
// WhatsApp message outside the 24-hour reply window needs an approved template:
// pass `template: { sid, variables }` and set TWILIO_WA_*_TEMPLATE_SID.
export async function sendToContact(contact, body, { template } = {}) {
  if (!TWILIO_ACCOUNT_SID || !TWILIO_AUTH_TOKEN) throw new Error("Twilio is not configured.");
  const waFrom = whatsappFrom();
  const useWhatsApp = contact.channel === "whatsapp" && Boolean(waFrom);
  const payload = new URLSearchParams();
  if (useWhatsApp) {
    payload.set("From", `whatsapp:${normalizePhoneLoose(waFrom)}`);
    payload.set("To", `whatsapp:${contact.phone}`);
    if (template?.sid) {
      payload.set("ContentSid", template.sid);
      payload.set("ContentVariables", JSON.stringify(template.variables || {}));
    } else {
      payload.set("Body", body);
    }
  } else {
    if (!TWILIO_FROM_NUMBER) throw new Error("No Twilio SMS sender configured.");
    payload.set("From", TWILIO_FROM_NUMBER);
    payload.set("To", contact.phone);
    payload.set("Body", body);
  }
  const res = await fetch(
    `https://api.twilio.com/2010-04-01/Accounts/${TWILIO_ACCOUNT_SID}/Messages.json`,
    {
      method: "POST",
      headers: {
        Authorization: `Basic ${encodeBasicAuth(TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN)}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: payload.toString(),
    }
  );
  const text = await res.text();
  if (!res.ok) throw new Error(`Twilio send failed (${res.status}): ${text.slice(0, 200)}`);
  const data = text ? JSON.parse(text) : {};
  return { sid: data.sid || "", channel: useWhatsApp ? "whatsapp" : "sms" };
}

async function sendSafe(contact, body, opts) {
  try {
    const result = await sendToContact(contact, body, opts);
    return { to: contact.name || contact.phone, ok: true, ...result };
  } catch (err) {
    console.error("[maintenance] send failed:", err?.message);
    return { to: contact.name || contact.phone, ok: false, error: err?.message?.slice(0, 200) };
  }
}

async function notifyFamily(config, body) {
  return Promise.all((config.notify || []).map((c) => sendSafe(c, body)));
}

export async function notifyMaintenanceFamily(body) {
  return notifyFamily(await getMaintenanceConfig(), body);
}

// ---------------------------------------------------------------- translation

// On Vercel Functions the OIDC token arrives as the x-vercel-oidc-token request
// header (process.env.VERCEL_OIDC_TOKEN only exists in builds/local dev).
async function vercelOidcToken() {
  if (process.env.VERCEL_OIDC_TOKEN) return process.env.VERCEL_OIDC_TOKEN;
  try {
    const { headers } = await import("next/headers");
    const h = await headers();
    return h.get("x-vercel-oidc-token") || "";
  } catch {
    return "";
  }
}

// Tried in order; the first that answers wins. The AI Gateway free tier
// blocks some models (403), so cheaper/free ones follow.
const TRANSLATE_MODELS = [
  "anthropic/claude-haiku-5.5",
  "openai/gpt-5-mini",
  "nvidia/nemotron-3.5-lightning-free",
];

// Translates the guest issue summary into short, plain Spanish for the
// maintenance worker through Vercel AI Gateway. Falls back to the original
// text if the gateway isn't reachable.
export async function translateToSpanish(text, diag = null) {
  const source = clean(text);
  if (!source) return "";
  const token = process.env.AI_GATEWAY_API_KEY || (await vercelOidcToken());
  if (diag) {
    diag.tokenSource = process.env.AI_GATEWAY_API_KEY
      ? "AI_GATEWAY_API_KEY"
      : process.env.VERCEL_OIDC_TOKEN
        ? "env VERCEL_OIDC_TOKEN"
        : token
          ? "request header"
          : "none";
  }
  if (!token) {
    console.warn("[maintenance] no AI Gateway credentials; sending untranslated text");
    return source;
  }
  const models = (process.env.MAINTENANCE_TRANSLATE_MODELS || TRANSLATE_MODELS.join(","))
    .split(",")
    .map((m) => m.trim())
    .filter(Boolean);
  const attempts = [];
  for (const model of models) {
    try {
      const res = await fetch("https://ai-gateway.vercel.sh/v1/chat/completions", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          model,
          // Reasoning models spend tokens thinking before answering; leave room.
          max_tokens: 2000,
          messages: [
            {
              role: "system",
              content:
                "Translate this maintenance issue for a Spanish-speaking maintenance worker at a glamping property. Output only the translation: short, plain Spanish (Mexico/Texas), keep unit names (Sky Castle, Fairy House, Bird House, Desert Rose, Doodle House) in English, no guest personal details beyond a first name, no extra commentary.",
            },
            { role: "user", content: source.slice(0, 1500) },
          ],
        }),
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) {
        attempts.push({ model, status: res.status, error: (await res.text()).slice(0, 160) });
        continue;
      }
      const data = await res.json();
      const out = clean(data?.choices?.[0]?.message?.content);
      if (out) {
        if (diag) {
          diag.model = model;
          diag.attempts = attempts;
        }
        return out;
      }
      attempts.push({ model, status: res.status, error: "empty response" });
    } catch (err) {
      attempts.push({ model, error: `exception: ${err?.name || ""} ${err?.message || err}`.slice(0, 160) });
    }
  }
  if (diag) diag.attempts = attempts;
  console.warn("[maintenance] translation failed on all models:", JSON.stringify(attempts).slice(0, 500));
  return source;
}

// ---------------------------------------------------------------- jobs

export function isUrgentText(text) {
  const t = clean(text);
  return URGENT_PATTERNS.some((re) => re.test(t));
}

async function saveJob(job) {
  await redis.set(`${JOB_KEY_PREFIX}${job.id}`, job);
  await redis.zadd(JOB_INDEX_KEY, { score: job.createdAt, member: String(job.id) });
  return job;
}

export async function getJob(id) {
  return (await redis.get(`${JOB_KEY_PREFIX}${clean(id)}`)) || null;
}

export async function listJobs({ limit = 50 } = {}) {
  const ids = await redis.zrange(JOB_INDEX_KEY, 0, Math.max(1, limit) - 1, { rev: true });
  const jobs = await Promise.all((ids || []).map((id) => getJob(id)));
  return jobs.filter(Boolean);
}

function workerNewJobMessage(job, worker) {
  return [
    `🔧 Trabajo #${job.id} – ${job.property || "Zenfulcove"}${job.urgent ? " ⚠️ URGENTE" : ""}`,
    job.summaryEs || job.summary,
    "",
    `Responde VOY si lo vas a atender y LISTO cuando termines.`,
    worker?.name ? `Gracias, ${worker.name}.` : "",
  ]
    .filter((line, i, arr) => !(line === "" && arr[i - 1] === ""))
    .join("\n")
    .trim();
}

function workerTemplate(job) {
  const sid = clean(process.env.TWILIO_WA_MX_JOB_TEMPLATE_SID);
  if (!sid) return undefined;
  return {
    sid,
    variables: {
      1: String(job.id),
      2: `${job.property || "Zenfulcove"}${job.urgent ? " ⚠️ URGENTE" : ""}`,
      3: (job.summaryEs || job.summary).slice(0, 900),
    },
  };
}

export async function createJob(input = {}, { dispatch = true } = {}) {
  const config = await getMaintenanceConfig();
  const summary = clean(input.summary).slice(0, 1500) || "Guest reported a maintenance issue.";
  const dedupe = clean(input.dedupeKey);
  if (dedupe) {
    const fresh = await redis.set(`${DEDUPE_KEY_PREFIX}${dedupe}`, "1", { nx: true, ex: 60 * 60 * 24 });
    if (!fresh) return { duplicate: true };
  }
  const id = await redis.incr(JOB_SEQ_KEY);
  const now = Date.now();
  // Planned work (a firewood delivery) is never an emergency, whatever its text says.
  const planned = input.kind === "firewood";
  const urgent = !planned && (Boolean(input.urgent) || isUrgentText(`${summary} ${clean(input.guestMessage)}`));
  const job = {
    id,
    kind: planned ? "firewood" : "repair",
    ackMinutes: Number(input.ackMinutes) > 0 ? Number(input.ackMinutes) : null,
    source: clean(input.source) || "manual",
    property: clean(input.property).slice(0, 120),
    summary,
    summaryEs: "",
    guestFirstName: clean(input.guestFirstName).split(/\s+/)[0]?.slice(0, 40) || "",
    reservationId: clean(input.reservationId).slice(0, 60),
    urgent,
    test: Boolean(input.test),
    status: "new",
    createdAt: now,
    sentAt: null,
    ackAt: null,
    doneAt: null,
    workerName: "",
    workerPhone: "",
    reminders: { ack: 0, done: 0 },
    escalated: { ack: false, done: false },
    events: [{ at: now, type: "created", note: urgent ? "urgent" : "" }],
  };

  if (!dispatch || !config.enabled || config.workers.length === 0) {
    job.events.push({
      at: now,
      type: "not-sent",
      note: !config.enabled ? "dispatch disabled" : "no maintenance worker configured",
    });
    await saveJob(job);
    return { job };
  }

  const worker = config.workers[0];
  job.workerName = worker.name;
  job.workerPhone = worker.phone;
  job.summaryEs =
    clean(input.summaryEs).slice(0, 1500) ||
    (config.translateToSpanish ? await translateToSpanish(summary) : summary);

  const sent = await sendSafe(worker, workerNewJobMessage(job, worker), { template: workerTemplate(job) });
  job.status = sent.ok ? "sent" : "send-failed";
  job.sentAt = sent.ok ? Date.now() : null;
  job.events.push({ at: Date.now(), type: sent.ok ? "sent" : "send-failed", note: sent.ok ? sent.channel : sent.error });

  if (config.notifyFamilyOnNew || !sent.ok) {
    const prefix = job.test ? "[TEST] " : "";
    const familyText = sent.ok
      ? `${prefix}${planned ? "🪵 Firewood delivery" : "🔧 New maintenance"} job #${job.id}${job.urgent ? " (URGENT)" : ""} – ${job.property || "Zenfulcove"}: ${summary.slice(0, 300)}\nSent to ${worker.name || "maintenance"}.`
      : `${prefix}⚠️ Maintenance job #${job.id} at ${job.property || "Zenfulcove"} could NOT be sent to ${worker.name || "maintenance"}: ${summary.slice(0, 300)}`;
    const results = await notifyFamily(config, familyText);
    job.events.push({ at: Date.now(), type: "family-notified", note: `${results.filter((r) => r.ok).length}/${results.length}` });
  }

  await saveJob(job);
  return { job };
}

// Parses a worker reply: "VOY", "listo", "Listo 12", "voy #7", "LISTO." etc.
export function parseWorkerReply(text) {
  const t = clean(text)
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "");
  const idMatch = t.match(/#?\s*(\d{1,6})\b/);
  const jobId = idMatch ? Number(idMatch[1]) : null;
  if (/^\W*(voy|ya voy|en camino|on my way|omw)\b/.test(t)) return { command: "ack", jobId };
  if (/^\W*(listo|lista|terminado|termine|ya quedo|done|fixed)\b/.test(t)) return { command: "done", jobId };
  return { command: null, jobId };
}

async function findWorkerJob(workerPhone, command, jobId) {
  if (jobId) {
    const job = await getJob(jobId);
    return job && job.workerPhone === workerPhone ? job : null;
  }
  const jobs = await listJobs({ limit: 30 });
  const open = jobs.filter((j) => j.workerPhone === workerPhone && ["sent", "ack"].includes(j.status));
  if (command === "ack") return open.find((j) => j.status === "sent") || open[0] || null;
  return open.find((j) => j.status === "ack") || open[0] || null;
}

// Called from the Twilio inbound webhook for every SMS/WhatsApp message.
// Returns { handled: true } when the sender is a configured maintenance worker.
export async function handleWorkerMessage({ from, body }) {
  const config = await getMaintenanceConfig();
  const phone = normalizePhoneLoose(from);
  const worker = config.workers.find((w) => w.phone === phone);
  if (!worker) return { handled: false };

  const { command, jobId } = parseWorkerReply(body);
  const now = Date.now();

  if (!command) {
    const open = (await listJobs({ limit: 30 })).filter(
      (j) => j.workerPhone === phone && ["sent", "ack"].includes(j.status)
    );
    if (open.length) {
      await sendSafe(
        worker,
        `Para el trabajo #${open[0].id} (${open[0].property || "Zenfulcove"}), responde VOY si lo vas a atender o LISTO cuando termines. Si tienes varios, agrega el número: LISTO ${open[0].id}.`
      );
      // Pass anything else along so the family sees it.
      await notifyFamily(config, `💬 ${worker.name || "Maintenance"} wrote about job #${open[0].id} (${open[0].property || "Zenfulcove"}): "${clean(body).slice(0, 300)}"`);
    }
    return { handled: true, command: null };
  }

  const job = await findWorkerJob(phone, command, jobId);
  if (!job) {
    await sendSafe(worker, jobId ? `No encontré el trabajo #${jobId}.` : "No tienes trabajos abiertos en este momento. ¡Gracias!");
    return { handled: true, command, job: null };
  }

  const prefix = job.test ? "[TEST] " : "";
  if (command === "ack") {
    if (!job.ackAt) {
      job.ackAt = now;
      job.status = "ack";
      job.events.push({ at: now, type: "ack" });
      await saveJob(job);
      await notifyFamily(config, `${prefix}👍 ${worker.name || "Maintenance"} is on it: job #${job.id} at ${job.property || "Zenfulcove"} (${formatTime(now)}).`);
    }
    await sendSafe(worker, `👍 Anotado, trabajo #${job.id} en ${job.property || "Zenfulcove"}. Responde LISTO cuando termines.`);
    return { handled: true, command, job };
  }

  if (job.status !== "done") {
    job.doneAt = now;
    if (!job.ackAt) job.ackAt = now;
    job.status = "done";
    job.events.push({ at: now, type: "done" });
    await saveJob(job);
    await notifyFamily(config, `${prefix}✅ Job #${job.id} at ${job.property || "Zenfulcove"} is done – ${worker.name || "Maintenance"} marked it ${job.kind === "firewood" ? "delivered" : "fixed"} at ${formatTime(now)}.`);
  }
  await sendSafe(worker, `✅ ¡Gracias! Trabajo #${job.id} en ${job.property || "Zenfulcove"} marcado como terminado.`);
  return { handled: true, command, job };
}

// Admin can mark a job done/cancelled from the dashboard.
export async function updateJobStatus(id, status, note = "") {
  const job = await getJob(id);
  if (!job) throw new Error("Job not found.");
  const now = Date.now();
  if (status === "done") {
    job.status = "done";
    job.doneAt = now;
  } else if (status === "cancelled") {
    job.status = "cancelled";
  } else {
    throw new Error("Unsupported status.");
  }
  job.events.push({ at: now, type: status, note: clean(note).slice(0, 200) || "admin" });
  await saveJob(job);
  return job;
}

// Cron: reminders and escalations. Safe to run every few minutes.
export async function sweepMaintenanceJobs({ dryRun = false } = {}) {
  const config = await getMaintenanceConfig();
  const now = Date.now();
  const jobs = await listJobs({ limit: 100 });
  const actions = [];

  for (const job of jobs) {
    if (!["sent", "ack"].includes(job.status)) continue;
    const worker = config.workers.find((w) => w.phone === job.workerPhone) || config.workers[0];
    const ackWindow = (job.ackMinutes || (job.urgent ? config.urgentAckMinutes : config.ackMinutes)) * 60 * 1000;
    const prefix = job.test ? "[TEST] " : "";
    let changed = false;

    if (job.status === "sent" && job.sentAt) {
      const waited = now - job.sentAt;
      if (waited >= ackWindow && job.reminders.ack === 0) {
        actions.push({ job: job.id, action: "remind-ack" });
        if (!dryRun && worker) {
          await sendSafe(worker, `⏰ Recordatorio: trabajo #${job.id} en ${job.property || "Zenfulcove"}${job.urgent ? " ⚠️ URGENTE" : ""}. ${job.summaryEs || job.summary}\nResponde VOY si lo vas a atender.`);
          job.reminders.ack = 1;
          job.events.push({ at: now, type: "reminder", note: "ack" });
          changed = true;
        }
      }
      if (waited >= ackWindow * 2 && !job.escalated.ack) {
        actions.push({ job: job.id, action: "escalate-ack" });
        if (!dryRun) {
          await notifyFamily(config, `${prefix}⚠️ ${worker?.name || "Maintenance"} hasn't confirmed job #${job.id} at ${job.property || "Zenfulcove"} after ${Math.round(waited / 60000)} min: ${job.summary.slice(0, 200)}. You may want to call.`);
          job.escalated.ack = true;
          job.events.push({ at: now, type: "escalated", note: "no ack" });
          changed = true;
        }
      }
    }

    if (job.status === "ack" && job.ackAt) {
      const doneWindow = config.doneHours * 60 * 60 * 1000;
      const working = now - job.ackAt;
      if (working >= doneWindow && job.reminders.done === 0) {
        actions.push({ job: job.id, action: "remind-done" });
        if (!dryRun && worker) {
          await sendSafe(worker, `⏰ ¿Ya terminaste el trabajo #${job.id} en ${job.property || "Zenfulcove"}? Responde LISTO cuando esté listo.`);
          job.reminders.done = 1;
          job.events.push({ at: now, type: "reminder", note: "done" });
          changed = true;
        }
      }
      if (working >= doneWindow * 1.5 && !job.escalated.done) {
        actions.push({ job: job.id, action: "escalate-done" });
        if (!dryRun) {
          await notifyFamily(config, `${prefix}⏰ Job #${job.id} at ${job.property || "Zenfulcove"} still isn't marked done ${Math.round(working / 3600000)}h after ${worker?.name || "maintenance"} said he was on it.`);
          job.escalated.done = true;
          job.events.push({ at: now, type: "escalated", note: "not done" });
          changed = true;
        }
      }
    }

    if (changed) await saveJob(job);
  }
  return { checked: jobs.length, actions, dryRun };
}

// ---------------------------------------------------------------- webhook

const PROPERTY_NAMES = ["Sky Castle", "Fairy House", "Bird House", "Desert Rose", "Doodle House"];

function flatten(value, prefix = "", out = {}) {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    for (const [k, v] of Object.entries(value)) flatten(v, prefix ? `${prefix}.${k}` : k, out);
  } else if (Array.isArray(value)) {
    value.slice(0, 10).forEach((v, i) => flatten(v, `${prefix}[${i}]`, out));
  } else if (value !== null && value !== undefined) {
    out[prefix] = String(value);
  }
  return out;
}

function pick(flat, patterns) {
  for (const re of patterns) {
    const key = Object.keys(flat).find((k) => re.test(k) && clean(flat[k]));
    if (key) return clean(flat[key]);
  }
  return "";
}

// HostBuddy's webhook payload shape isn't documented, so fields are found by
// name. Raw samples are kept (see saveWebhookSample) to tighten this later.
export function parseHostBuddyPayload(payload) {
  const flat = flatten(payload || {});
  const allText = Object.values(flat).join(" ");
  const propertyRaw = pick(flat, [/property.*name/i, /listing.*name/i, /^property$/i, /unit/i, /listing/i]);
  const property =
    PROPERTY_NAMES.find((n) => new RegExp(n, "i").test(propertyRaw)) ||
    PROPERTY_NAMES.find((n) => new RegExp(n, "i").test(allText)) ||
    propertyRaw.slice(0, 80);
  const summary =
    pick(flat, [/summary/i, /description/i, /action.?item.*(text|title|body)/i, /^title$/i, /title/i, /message/i, /text/i, /body/i]) ||
    allText.slice(0, 500);
  const category = pick(flat, [/category/i, /type/i]);
  const guestName = pick(flat, [/guest.*first/i, /guest.*name/i, /^name$/i]);
  const reservationId = pick(flat, [/reservation.*(id|code)/i, /booking.*(id|code)/i, /confirmation/i]);
  const id = pick(flat, [/action.?item.*id/i, /^id$/i, /\.id$/i]);
  const priority = pick(flat, [/priority/i, /urgen/i, /severity/i]);
  return {
    property,
    summary,
    category,
    guestFirstName: guestName,
    reservationId,
    externalId: id,
    urgent: /high|urgent|emergency|critical/i.test(priority),
  };
}

export async function saveWebhookSample(payload, meta = {}) {
  const entry = JSON.stringify({ at: Date.now(), meta, payload }).slice(0, 8000);
  await redis.lpush(WEBHOOK_SAMPLES_KEY, entry);
  await redis.ltrim(WEBHOOK_SAMPLES_KEY, 0, 19);
}

export async function listWebhookSamples() {
  const raw = await redis.lrange(WEBHOOK_SAMPLES_KEY, 0, 19);
  return (raw || []).map((r) => {
    if (typeof r !== "string") return r;
    try {
      return JSON.parse(r);
    } catch {
      return { raw: r };
    }
  });
}
