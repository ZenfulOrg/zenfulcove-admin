"use client";

import { useCallback, useEffect, useState } from "react";

type Contact = { name: string; phone: string; channel: "whatsapp" | "sms" };
type Config = {
  enabled: boolean;
  workers: Contact[];
  notify: Contact[];
  ackMinutes: number;
  urgentAckMinutes: number;
  doneHours: number;
  notifyFamilyOnNew: boolean;
  translateToSpanish: boolean;
};
type JobEvent = { at: number; type: string; note?: string };
type Job = {
  id: number;
  source: string;
  property: string;
  summary: string;
  summaryEs: string;
  urgent: boolean;
  test: boolean;
  status: string;
  createdAt: number;
  sentAt: number | null;
  ackAt: number | null;
  doneAt: number | null;
  workerName: string;
  events: JobEvent[];
};
type Data = {
  config: Config;
  jobs: Job[];
  samples: { at: number; payload: unknown }[];
  whatsappConfigured: boolean;
  whatsappTemplateConfigured: boolean;
  webhookUrl: string;
  error?: string;
};

const UNITS = ["Sky Castle", "Fairy House", "Bird House", "Desert Rose", "Doodle House"];
const STATUS_LABEL: Record<string, string> = {
  new: "Not sent",
  sent: "Sent – waiting for VOY",
  ack: "On it (VOY)",
  done: "Done (LISTO)",
  "send-failed": "Send failed",
  cancelled: "Cancelled",
};

function fmt(ms: number | null) {
  if (!ms) return "—";
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Chicago",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(new Date(ms));
}

const emptyContact = (): Contact => ({ name: "", phone: "", channel: "sms" });

export default function MaintenanceManager() {
  const [data, setData] = useState<Data | null>(null);
  const [config, setConfig] = useState<Config | null>(null);
  const [busy, setBusy] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [manual, setManual] = useState({ property: "Sky Castle", summary: "", urgent: false });

  const load = useCallback(async () => {
    const res = await fetch("/api/maintenance", { cache: "no-store" });
    const json = (await res.json()) as Data;
    if (!res.ok) {
      setError(json.error || "Could not load.");
      return;
    }
    setData(json);
    setConfig((prev) => prev ?? json.config);
  }, []);

  useEffect(() => {
    load();
    const t = setInterval(load, 20000);
    return () => clearInterval(t);
  }, [load]);

  async function post(action: string, body: Record<string, unknown>, label: string) {
    setBusy(action);
    setError("");
    setMessage("");
    try {
      const res = await fetch("/api/maintenance", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, ...body }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Failed.");
      if (action === "saveConfig") setConfig(json.config);
      setMessage(label);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed.");
    } finally {
      setBusy("");
    }
  }

  function updateList(list: "workers" | "notify", index: number, patch: Partial<Contact>) {
    if (!config) return;
    const next = config[list].map((c, i) => (i === index ? { ...c, ...patch } : c));
    setConfig({ ...config, [list]: next });
  }

  function addRow(list: "workers" | "notify") {
    if (!config) return;
    setConfig({ ...config, [list]: [...config[list], emptyContact()] });
  }

  function removeRow(list: "workers" | "notify", index: number) {
    if (!config) return;
    setConfig({ ...config, [list]: config[list].filter((_, i) => i !== index) });
  }

  if (error && !data) {
    return <p className="mt-4 rounded-xl bg-red-50 p-4 text-sm text-red-700">{error}</p>;
  }
  if (!data || !config) return <p className="mt-4 text-sm text-[var(--color-ink-muted)]">Loading…</p>;

  const card = "mt-4 rounded-2xl border border-[var(--color-border)] bg-white p-5 shadow-sm";
  const input = "w-full rounded-lg border border-[var(--color-border)] px-3 py-2 text-sm";

  const contactRows = (list: "workers" | "notify", title: string, help: string) => (
    <div className="mt-4">
      <h3 className="text-sm font-semibold">{title}</h3>
      <p className="text-xs text-[var(--color-ink-muted)]">{help}</p>
      {config[list].map((c, i) => (
        <div key={i} className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-[1fr_1fr_auto_auto]">
          <input className={input} placeholder="Name" value={c.name} onChange={(e) => updateList(list, i, { name: e.target.value })} />
          <input className={input} placeholder="Mobile, e.g. 512 555 0123" value={c.phone} onChange={(e) => updateList(list, i, { phone: e.target.value })} />
          <select className={input} value={c.channel} onChange={(e) => updateList(list, i, { channel: e.target.value as Contact["channel"] })}>
            <option value="whatsapp">WhatsApp</option>
            <option value="sms">Text (SMS)</option>
          </select>
          <button type="button" className="rounded-lg border px-3 py-2 text-xs" onClick={() => removeRow(list, i)}>
            Remove
          </button>
        </div>
      ))}
      <button type="button" className="mt-2 text-xs font-semibold text-[var(--color-accent)]" onClick={() => addRow(list)}>
        + Add {list === "workers" ? "maintenance person" : "person to notify"}
      </button>
    </div>
  );

  return (
    <div>
      {(message || error) && (
        <p className={`mt-4 rounded-xl p-3 text-sm ${error ? "bg-red-50 text-red-700" : "bg-emerald-50 text-emerald-800"}`}>
          {error || message}
        </p>
      )}

      <section className={card}>
        <div className="flex items-center justify-between gap-3">
          <h2 className="font-serif text-xl">Settings</h2>
          <label className="flex items-center gap-2 text-sm font-medium">
            <input type="checkbox" checked={config.enabled} onChange={(e) => setConfig({ ...config, enabled: e.target.checked })} />
            Dispatch on
          </label>
        </div>
        {!data.whatsappConfigured && (
          <p className="mt-3 rounded-lg bg-amber-50 p-3 text-xs text-amber-900">
            WhatsApp isn&rsquo;t connected to Twilio yet, so anyone set to WhatsApp gets a regular text message for
            now. It switches to WhatsApp automatically once the WhatsApp sender is approved.
          </p>
        )}
        {contactRows("workers", "Maintenance", "Gets each job in Spanish and replies VOY / LISTO. The first person gets the jobs.")}
        {contactRows("notify", "Notify", "Get a text (in English) when a job comes in, when maintenance is on it, when it's done, and if nobody confirms.")}
        <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-3">
          <label className="text-xs">
            Remind if no VOY after (minutes)
            <input type="number" className={input} value={config.ackMinutes} onChange={(e) => setConfig({ ...config, ackMinutes: Number(e.target.value) })} />
          </label>
          <label className="text-xs">
            Urgent jobs: remind after (minutes)
            <input type="number" className={input} value={config.urgentAckMinutes} onChange={(e) => setConfig({ ...config, urgentAckMinutes: Number(e.target.value) })} />
          </label>
          <label className="text-xs">
            Remind if no LISTO after (hours)
            <input type="number" step="0.5" className={input} value={config.doneHours} onChange={(e) => setConfig({ ...config, doneHours: Number(e.target.value) })} />
          </label>
        </div>
        <p className="mt-2 text-xs text-[var(--color-ink-muted)]">
          If there&rsquo;s still no reply after twice the wait, everyone in Notify gets an alert.
        </p>
        <div className="mt-4 flex flex-wrap gap-2">
          <button
            type="button"
            disabled={Boolean(busy)}
            className="rounded-lg bg-[var(--color-accent)] px-4 py-2 text-sm font-semibold text-white disabled:opacity-50"
            onClick={() => post("saveConfig", { config }, "Settings saved.")}
          >
            {busy === "saveConfig" ? "Saving…" : "Save settings"}
          </button>
          <button
            type="button"
            disabled={Boolean(busy)}
            className="rounded-lg border px-4 py-2 text-sm font-semibold disabled:opacity-50"
            onClick={() => post("testJob", {}, "Test job sent. Ask maintenance to reply VOY, then LISTO.")}
          >
            {busy === "testJob" ? "Sending…" : "Send a test job"}
          </button>
        </div>
      </section>

      <section className={card}>
        <h2 className="font-serif text-xl">Send a job by hand</h2>
        <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-[180px_1fr]">
          <select className={input} value={manual.property} onChange={(e) => setManual({ ...manual, property: e.target.value })}>
            {UNITS.map((u) => (
              <option key={u}>{u}</option>
            ))}
          </select>
          <input className={input} placeholder="What's wrong (English is fine – it's translated)" value={manual.summary} onChange={(e) => setManual({ ...manual, summary: e.target.value })} />
        </div>
        <label className="mt-2 flex items-center gap-2 text-xs">
          <input type="checkbox" checked={manual.urgent} onChange={(e) => setManual({ ...manual, urgent: e.target.checked })} /> Urgent
        </label>
        <button
          type="button"
          disabled={Boolean(busy) || !manual.summary.trim()}
          className="mt-3 rounded-lg border px-4 py-2 text-sm font-semibold disabled:opacity-50"
          onClick={() => post("createJob", manual, "Job sent.").then(() => setManual({ ...manual, summary: "", urgent: false }))}
        >
          Send job
        </button>
      </section>

      <section className={card}>
        <h2 className="font-serif text-xl">Jobs</h2>
        {data.jobs.length === 0 ? (
          <p className="mt-2 text-sm text-[var(--color-ink-muted)]">No jobs yet.</p>
        ) : (
          <div className="mt-3 overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="text-xs uppercase text-[var(--color-ink-muted)]">
                <tr>
                  <th className="py-2 pr-3">#</th>
                  <th className="py-2 pr-3">Unit</th>
                  <th className="py-2 pr-3">Issue</th>
                  <th className="py-2 pr-3">Status</th>
                  <th className="py-2 pr-3">Sent</th>
                  <th className="py-2 pr-3">VOY</th>
                  <th className="py-2 pr-3">LISTO</th>
                  <th className="py-2" />
                </tr>
              </thead>
              <tbody>
                {data.jobs.map((j) => (
                  <tr key={j.id} className="border-t border-[var(--color-border)] align-top">
                    <td className="py-2 pr-3 font-semibold">
                      {j.id}
                      {j.test && <span className="ml-1 rounded bg-slate-100 px-1 text-[10px]">TEST</span>}
                      {j.urgent && <span className="ml-1 rounded bg-red-100 px-1 text-[10px] text-red-700">URGENT</span>}
                    </td>
                    <td className="py-2 pr-3">{j.property || "—"}</td>
                    <td className="max-w-xs py-2 pr-3">{j.summary}</td>
                    <td className="py-2 pr-3">{STATUS_LABEL[j.status] || j.status}</td>
                    <td className="py-2 pr-3 whitespace-nowrap">{fmt(j.sentAt)}</td>
                    <td className="py-2 pr-3 whitespace-nowrap">{fmt(j.ackAt)}</td>
                    <td className="py-2 pr-3 whitespace-nowrap">{fmt(j.doneAt)}</td>
                    <td className="py-2 whitespace-nowrap">
                      {["sent", "ack", "new", "send-failed"].includes(j.status) && (
                        <>
                          <button type="button" className="text-xs font-semibold text-[var(--color-accent)]" onClick={() => post("setStatus", { id: j.id, status: "done" }, `Job #${j.id} marked done.`)}>
                            Mark done
                          </button>
                          <button type="button" className="ml-2 text-xs text-[var(--color-ink-muted)]" onClick={() => post("setStatus", { id: j.id, status: "cancelled" }, `Job #${j.id} cancelled.`)}>
                            Cancel
                          </button>
                        </>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className={card}>
        <h2 className="font-serif text-xl">Connect HostBuddy</h2>
        <ol className="mt-2 list-decimal space-y-1 pl-5 text-sm">
          <li>In HostBuddy: Settings → Notifications Settings → Add Recipient.</li>
          <li>Name it &ldquo;Maintenance dispatch&rdquo;, channel <strong>Webhook</strong>, and paste this URL.</li>
          <li>On the next step, limit it to the <strong>Maintenance</strong> category and all 5 units, sent immediately.</li>
        </ol>
        {data.webhookUrl ? (
          <input readOnly className={`${input} mt-3 font-mono text-xs`} value={data.webhookUrl} onFocus={(e) => e.currentTarget.select()} />
        ) : (
          <p className="mt-3 text-xs text-amber-800">The webhook secret (MAINTENANCE_WEBHOOK_TOKEN) isn&rsquo;t set yet.</p>
        )}
        <p className="mt-2 text-xs text-[var(--color-ink-muted)]">
          Last webhook received: {data.samples[0] ? fmt(data.samples[0].at) : "never"}
        </p>
      </section>
    </div>
  );
}
