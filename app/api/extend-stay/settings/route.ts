import { NextResponse } from "next/server";
import { requireAdminRequest } from "@/lib/adminAuth";
import { getConfig, setConfig } from "@/lib/kv";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function pct(value: unknown, fallback: number) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.max(0, Math.min(90, Math.round(n))) : fallback;
}

function money(value: unknown) {
  if (value === null || value === "" || value === undefined) return null;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? Math.round(n) : null;
}

/** Save extend-stay settings (admin sign-in only; the agent key can't). */
export async function POST(request: Request) {
  const unauthorized = await requireAdminRequest(request);
  if (unauthorized) return unauthorized;
  const body = await request.json().catch(() => ({}));
  const config = await getConfig();
  const current = config.extendStayOffers || {};

  const units = { ...(current.units || {}) };
  for (const [id, update] of Object.entries((body.units || {}) as Record<string, Record<string, unknown>>)) {
    if (!units[id]) continue;
    units[id] = {
      ...units[id],
      minNightly: money(update.minNightly) ?? units[id].minNightly,
      floorPrice: money(update.floorPrice) ?? units[id].floorPrice,
      cleaningCost: "cleaningCost" in update ? money(update.cleaningCost) : units[id].cleaningCost,
      enabled: update.enabled === undefined ? units[id].enabled !== false : Boolean(update.enabled),
    };
  }

  const next = {
    ...current,
    enabled: body.enabled === undefined ? current.enabled : Boolean(body.enabled),
    mode: body.mode === "live" ? "live" : body.mode === "preview" ? "preview" : current.mode,
    holdoutPercent: pct(body.holdoutPercent, current.holdoutPercent),
    sameUnit: { ...current.sameUnit, discountPercent: pct(body.sameUnitDiscount, current.sameUnit?.discountPercent) },
    otherUnit: { ...current.otherUnit, discountPercent: pct(body.otherUnitDiscount, current.otherUnit?.discountPercent) },
    units,
  };

  await setConfig({ ...config, extendStayOffers: next });
  return NextResponse.json({ ok: true, settings: next });
}
