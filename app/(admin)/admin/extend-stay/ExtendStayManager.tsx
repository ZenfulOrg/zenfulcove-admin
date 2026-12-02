"use client";

import { useEffect, useMemo, useState } from "react";
import { moveStatsFromOffers } from "@/lib/extend-stay";

type Option = {
  key: string;
  type: "same" | "other";
  unitName: string;
  night: string;
  price: number;
  basePrice: number;
  discountPercent: number;
  total: number;
  propertyId?: string;
  score?: { total: number; size: number; signature: number; setting: number; money: number; method: string; yesRate?: number };
};

type Offer = {
  id: string;
  bookingId: string;
  unitName: string;
  arrival: string;
  night: string;
  status: string;
  mode: string;
  reason?: string;
  guest?: { name?: string };
  options: Option[];
  messages?: { sms: string; lodgify: string } | null;
  channels?: Record<string, { sentAt?: string; error?: string; skipped?: string }>;
  accepted?: { option?: string; amount?: number };
  createdAt: string;
};

type Unit = { name: string; minNightly: number; floorPrice?: number; cleaningCost: number | null; sleeps: number; enabled?: boolean };

type Settings = {
  enabled: boolean;
  mode: "preview" | "live";
  holdoutPercent: number;
  sameUnit: { discountPercent: number };
  otherUnit: { discountPercent: number };
  units: Record<string, Unit>;
};

type SimResult = {
  bookingId: string;
  unit: string;
  arrival: string;
  departure: string;
  people: number;
  source: string;
  eligible: boolean;
  reason: string;
  holdout: boolean;
  options: Option[];
  messages: { sms: string; lodgify: string } | null;
};

const STATUS_LABEL: Record<string, string> = {
  preview: "Preview (not sent)",
  sent: "Sent",
  checkout_started: "Opened checkout",
  paid: "Paid",
  holdout: "Holdout (no offer)",
  no_options: "No open night",
  unavailable: "Night got booked",
  refunded_unavailable: "Refunded",
  failed: "Send failed",
};

function centralToday() {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago" }).format(new Date());
}

export default function ExtendStayManager() {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [offers, setOffers] = useState<Offer[]>([]);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");
  const [simDate, setSimDate] = useState(centralToday());
  const [sim, setSim] = useState<SimResult[] | null>(null);
  const [simLoading, setSimLoading] = useState(false);

  useEffect(() => {
    let active = true;
    fetch("/api/extend-stay", { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!active || !data) return;
        setSettings(data.settings);
        setOffers(data.offers || []);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  const moveStats = useMemo(
    () => moveStatsFromOffers(offers) as Record<string, { shown: number; accepted: number }>,
    [offers]
  );

  const stats = useMemo(() => {
    const sent = offers.filter((o) => ["sent", "checkout_started", "paid", "unavailable", "refunded_unavailable"].includes(o.status));
    const paid = offers.filter((o) => o.status === "paid");
    const revenue = paid.reduce((sum, o) => sum + (Number(o.accepted?.amount) || 0), 0);
    return {
      sent: sent.length,
      paid: paid.length,
      rate: sent.length ? Math.round((paid.length / sent.length) * 100) : 0,
      revenue,
      holdout: offers.filter((o) => o.status === "holdout").length,
    };
  }, [offers]);

  async function save(next: Record<string, unknown>) {
    setSaving(true);
    setMessage("");
    const res = await fetch("/api/extend-stay/settings", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(next),
    });
    setSaving(false);
    if (res.ok) {
      const data = await res.json();
      setSettings(data.settings);
      setMessage("Saved.");
    } else {
      setMessage("Could not save.");
    }
  }

  async function simulate() {
    setSimLoading(true);
    setSim(null);
    const res = await fetch(`/api/extend-stay/simulate?date=${simDate}`, { cache: "no-store" });
    const data = await res.json().catch(() => ({}));
    setSim(data.results || []);
    setSimLoading(false);
  }

  if (!settings) return <p className="text-sm text-[var(--color-ink-muted)]">Loading…</p>;

  const box = "rounded-2xl border border-[var(--color-border)] bg-white p-5 shadow-sm";
  const input = "w-24 rounded-lg border border-[var(--color-border)] px-2 py-1 text-sm";

  return (
    <div className="space-y-6">
      <section className={box}>
        <div className="grid grid-cols-2 gap-4 md:grid-cols-5">
          {[
            ["Offers sent", stats.sent],
            ["Said yes", stats.paid],
            ["Take rate", `${stats.rate}%`],
            ["Extra revenue", `$${stats.revenue.toFixed(0)}`],
            ["Holdout stays", stats.holdout],
          ].map(([label, value]) => (
            <div key={String(label)}>
              <p className="text-xs uppercase tracking-wide text-[var(--color-ink-muted)]">{label}</p>
              <p className="mt-1 text-2xl font-semibold">{value}</p>
            </div>
          ))}
        </div>
      </section>

      <section className={box}>
        <h2 className="font-serif text-xl">Settings</h2>
        <form
          className="mt-4 space-y-4 text-sm"
          onSubmit={(e) => {
            e.preventDefault();
            const f = new FormData(e.currentTarget);
            const units: Record<string, Record<string, unknown>> = {};
            for (const id of Object.keys(settings.units)) {
              units[id] = {
                floorPrice: f.get(`floor-${id}`),
                cleaningCost: f.get(`clean-${id}`),
                enabled: f.get(`enabled-${id}`) === "on",
              };
            }
            save({
              enabled: f.get("enabled") === "on",
              mode: f.get("mode") as "preview" | "live",
              holdoutPercent: Number(f.get("holdout")),
              sameUnitDiscount: Number(f.get("same")),
              otherUnitDiscount: Number(f.get("other")),
              units,
            });
          }}
        >
          <div className="flex flex-wrap items-center gap-6">
            <label className="flex items-center gap-2">
              <input type="checkbox" name="enabled" defaultChecked={settings.enabled} /> On
            </label>
            <label className="flex items-center gap-2">
              Mode
              <select name="mode" defaultValue={settings.mode} className="rounded-lg border border-[var(--color-border)] px-2 py-1">
                <option value="preview">Preview (build, don&apos;t send)</option>
                <option value="live">Live (send to guests)</option>
              </select>
            </label>
            <label className="flex items-center gap-2">
              Same-unit discount %
              <input name="same" type="number" min={0} max={90} defaultValue={settings.sameUnit.discountPercent} className={input} />
            </label>
            <label className="flex items-center gap-2">
              Other-unit discount %
              <input name="other" type="number" min={0} max={90} defaultValue={settings.otherUnit.discountPercent} className={input} />
            </label>
            <label className="flex items-center gap-2">
              Holdout %
              <input name="holdout" type="number" min={0} max={50} defaultValue={settings.holdoutPercent} className={input} />
            </label>
          </div>
          <table className="w-full text-left">
            <thead className="text-xs uppercase text-[var(--color-ink-muted)]">
              <tr>
                <th className="py-2">Unit</th>
                <th>Sleeps</th>
                <th>Public minimum</th>
                <th>Lowest offer price</th>
                <th>Cleaning cost (for moves)</th>
                <th>Offer as a move</th>
              </tr>
            </thead>
            <tbody>
              {Object.entries(settings.units).map(([id, unit]) => (
                <tr key={id} className="border-t border-[var(--color-border)]">
                  <td className="py-2">{unit.name}</td>
                  <td>{unit.sleeps}</td>
                  <td>${unit.minNightly}</td>
                  <td>
                    $<input name={`floor-${id}`} type="number" min={0} defaultValue={unit.floorPrice ?? unit.minNightly} className={input} />
                  </td>
                  <td>
                    $<input name={`clean-${id}`} type="number" min={0} defaultValue={unit.cleaningCost ?? ""} placeholder="not set" className={input} />
                  </td>
                  <td>
                    <input type="checkbox" name={`enabled-${id}`} defaultChecked={unit.enabled !== false} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="text-xs text-[var(--color-ink-muted)]">
            Public minimum is the PriceLabs floor guests see on the website. Lowest offer price is how low a private
            offer may go; weeknights already sit at the public minimum, so it must be lower for a discount to show. A move
            is never priced below the lowest offer price plus that unit&apos;s cleaning cost, and until a cleaning cost is set,
            a move is never discounted more than 10%.
          </p>
          <div className="flex items-center gap-3">
            <button type="submit" disabled={saving} className="rounded-full bg-[var(--color-accent)] px-5 py-2 font-semibold text-white disabled:opacity-60">
              {saving ? "Saving…" : "Save settings"}
            </button>
            {message && <span className="text-[var(--color-ink-muted)]">{message}</span>}
          </div>
        </form>
      </section>

      <section className={box}>
        <h2 className="font-serif text-xl">Try it on a date</h2>
        <p className="mt-1 text-sm text-[var(--color-ink-muted)]">
          Shows what website guests arriving that day would get, using the live calendar. Nothing is saved or sent.
        </p>
        <div className="mt-3 flex items-center gap-3">
          <input type="date" value={simDate} onChange={(e) => setSimDate(e.target.value)} className="rounded-lg border border-[var(--color-border)] px-2 py-1 text-sm" />
          <button onClick={simulate} disabled={simLoading} className="rounded-full border border-[var(--color-border)] px-4 py-1.5 text-sm font-semibold">
            {simLoading ? "Checking…" : "Show offers"}
          </button>
        </div>
        {sim && sim.length === 0 && <p className="mt-3 text-sm text-[var(--color-ink-muted)]">No arrivals that day.</p>}
        {sim && sim.length > 0 && (
          <div className="mt-4 space-y-3">
            {sim.map((r) => (
              <div key={r.bookingId} className="rounded-xl border border-[var(--color-border)] p-3 text-sm">
                <p className="font-medium">
                  {r.unit} · booking {r.bookingId} · {r.arrival} → {r.departure} · {r.people} guests · source {r.source || "?"}
                </p>
                {!r.eligible && <p className="text-[var(--color-ink-muted)]">No offer: {r.reason}</p>}
                {r.eligible && (
                  <>
                    {r.holdout && <p className="text-amber-700">In the holdout group: would get no offer.</p>}
                    <ul className="mt-1 list-disc pl-5">
                      {r.options.map((o) => (
                        <li key={o.key}>
                          {o.type === "same" ? "Same unit" : `Move to ${o.unitName}`}: ${o.price} (public ${o.basePrice}, {o.discountPercent}% off) · ${o.total.toFixed(2)} with tax
                          {o.score && (
                            <span className="text-[var(--color-ink-muted)]">
                              {" "}· score {o.score.total} ({o.score.method}: size {o.score.size}, signature {o.score.signature}, setting {o.score.setting}, money {o.score.money}
                              {o.score.yesRate !== undefined ? `, yes-rate ${Math.round(o.score.yesRate * 100)}%` : ""})
                            </span>
                          )}
                        </li>
                      ))}
                    </ul>
                    {r.messages && (
                      <pre className="mt-2 whitespace-pre-wrap rounded-lg bg-[var(--color-bg)] p-3 text-xs">{r.messages.sms}</pre>
                    )}
                  </>
                )}
              </div>
            ))}
          </div>
        )}
      </section>

      <section className={box}>
        <h2 className="font-serif text-xl">Move offers by unit</h2>
        <p className="mt-1 text-sm text-[var(--color-ink-muted)]">
          The move unit is picked by fit (right size, signature stay, lake vs forest) until 30 move offers
          have gone out; after that each unit&apos;s real yes-rate × profit decides.
        </p>
        <table className="mt-3 w-full text-left text-sm">
          <thead className="text-xs uppercase text-[var(--color-ink-muted)]">
            <tr>
              <th className="py-2">Unit</th>
              <th>Offered as a move</th>
              <th>Said yes</th>
              <th>Yes-rate</th>
            </tr>
          </thead>
          <tbody>
            {Object.entries(settings.units).map(([id, unit]) => {
              const s = moveStats[id] || { shown: 0, accepted: 0 };
              return (
                <tr key={id} className="border-t border-[var(--color-border)]">
                  <td className="py-2">{unit.name}</td>
                  <td>{s.shown}</td>
                  <td>{s.accepted}</td>
                  <td>{s.shown ? `${Math.round((s.accepted / s.shown) * 100)}%` : "—"}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </section>

      <section className={box}>
        <h2 className="font-serif text-xl">Recent offers</h2>
        {offers.length === 0 && <p className="mt-2 text-sm text-[var(--color-ink-muted)]">None yet.</p>}
        <div className="mt-3 space-y-3">
          {offers.map((o) => (
            <details key={o.id} className="rounded-xl border border-[var(--color-border)] p-3 text-sm">
              <summary className="cursor-pointer">
                <span className="font-medium">{o.guest?.name || "Guest"}</span> · {o.unitName} · night of {o.night} ·{" "}
                <span className="font-semibold">{STATUS_LABEL[o.status] || o.status}</span>
                {o.options?.length ? ` · ${o.options.map((x) => `${x.type === "same" ? "stay" : x.unitName} $${x.price}`).join(", ")}` : ""}
              </summary>
              <div className="mt-2 space-y-2">
                <p className="text-[var(--color-ink-muted)]">
                  Booking {o.bookingId} · created {new Date(o.createdAt).toLocaleString()} · {o.mode}
                  {o.reason && o.status === "no_options" ? ` · ${o.reason}` : ""}
                </p>
                {o.channels && Object.keys(o.channels).length > 0 && (
                  <p className="text-[var(--color-ink-muted)]">
                    {Object.entries(o.channels)
                      .map(([k, v]) => `${k}: ${v.sentAt ? "sent" : v.skipped || v.error || "—"}`)
                      .join(" · ")}
                  </p>
                )}
                {o.messages && <pre className="whitespace-pre-wrap rounded-lg bg-[var(--color-bg)] p-3 text-xs">{o.messages.sms}</pre>}
              </div>
            </details>
          ))}
        </div>
      </section>
    </div>
  );
}
