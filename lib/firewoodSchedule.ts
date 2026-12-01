// Pure rules for firewood delivery alerts (tested in scripts/test-firewood.ts).
import { centralTimeMs, packageProductIdentity } from "@/lib/commerce";
import { addDaysIso } from "@/lib/dates";
import type { CommerceProduct, CommercePurchaseItem } from "@/lib/types";

const SEND_HOUR = 9; // check-in day, Central
const QUIET_START_HOUR = 22; // nothing is texted from 10 PM…
const QUIET_END_HOUR = 8; // …until 8 AM
const CHECKIN_HOUR = 15;
const CHECKOUT_HOUR = 11;

const SPANISH: Record<string, string> = {
  "wood-1-day": "Paquete de leña para 1 noche",
  "wood-2-day": "Paquete de leña para 2 noches",
  "wood-3-day": "Paquete de leña para 3 noches",
  "wood-bundle": "Paquete de leña",
};

export function centralDateIso(ms: number) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Chicago",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(ms));
}

export function isFirewoodItem(item: Pick<CommercePurchaseItem, "title" | "sku">) {
  return /\bwood\b|firewood/i.test(`${item.title} ${item.sku}`);
}

// 9 AM on the check-in day; right away when that has already passed (same-day
// or in-stay orders), except during quiet hours.
export function firewoodSendAtMs(arrivalIso: string, nowMs: number) {
  const base = Math.max(centralTimeMs(arrivalIso, SEND_HOUR), nowMs);
  const day = centralDateIso(base);
  if (base < centralTimeMs(day, QUIET_END_HOUR)) return centralTimeMs(day, QUIET_END_HOUR);
  if (base >= centralTimeMs(day, QUIET_START_HOUR)) {
    return centralTimeMs(addDaysIso(day, 1), QUIET_END_HOUR);
  }
  return base;
}

export function firewoodStayEnded(departureIso: string, nowMs: number) {
  return nowMs >= centralTimeMs(departureIso, CHECKOUT_HOUR);
}

export function firewoodMessages(
  items: CommercePurchaseItem[],
  arrivalIso: string,
  nowMs: number,
  guestName: string | null = ""
) {
  const guest = String(guestName || "").trim().split(/\s+/)[0] || "";
  const who = guest ? ` for ${guest}` : "";
  const para = guest ? ` para ${guest}` : "";
  const wood = items.filter(isFirewoodItem);
  const en = wood.map((i) => `${i.quantity} x ${i.title}`).join(", ");
  const es = wood
    .map((i) => {
      const key = packageProductIdentity({ id: i.product_id, title: i.title, sku: i.sku } as CommerceProduct);
      return `${i.quantity} x ${SPANISH[key] || i.title}`;
    })
    .join(", ");
  const beforeCheckin = nowMs < centralTimeMs(arrivalIso, CHECKIN_HOUR);
  return {
    summary: beforeCheckin
      ? `Deliver wood${who}: ${en}. Guest checks in today at 3:00 PM; leave it before then.`
      : `Deliver wood${who}: ${en}. The guest's stay has already started; please deliver it today.`,
    summaryEs: beforeCheckin
      ? `🪵 Entregar leña${para}: ${es}. El huésped llega hoy a las 3:00 PM; por favor déjala antes de esa hora.`
      : `🪵 Entregar leña${para}: ${es}. La estancia del huésped ya empezó; por favor entrégala hoy.`,
  };
}

// Firewood chosen while booking: Lodgify keeps add-ons on `quote.addon_items`
// ({ description: "Wood 2 Day Package", amount }).
export function bookingFirewoodItems(
  booking: { quote?: { addon_items?: Record<string, unknown>[] | null } | null } | null
): CommercePurchaseItem[] {
  const found = (booking?.quote?.addon_items || []).map((raw) => ({
    title: String(raw?.description || raw?.name || "").trim(),
    quantity: Math.max(1, Math.floor(Number(raw?.quantity || raw?.units || 1)) || 1),
  }));
  return found
    .map(({ title, quantity }) => ({
      product_id: "lodgify",
      title,
      sku: "",
      quantity,
      unit_amount_cents: 0,
      amount_cents: 0,
      image_url: null,
    }))
    .filter(isFirewoodItem);
}

// Firewood bought on the website's special requests page, before or during the
// stay. Each order is written to the booking notes as a "Wood Bundle" block
// ending in its own "Ref: zc-addon-…" marker, so every order is told apart.
export function noteFirewoodOrders(note: string) {
  const orders: { ref: string; items: CommercePurchaseItem[] }[] = [];
  let from = 0;
  for (const match of note.matchAll(/Ref: (zc-addon-[0-9a-f]{16})/g)) {
    const block = note.slice(from, match.index);
    from = match.index + match[0].length;
    if (!/Zenfulcove Add-On Purchase/i.test(block)) continue;
    const line = block.match(/- Wood Bundle(?:\s*·\s*Quantity:\s*(\d+))?/i);
    if (!line) continue;
    orders.push({
      ref: match[1],
      items: [
        {
          product_id: "website",
          title: "Wood Bundle",
          sku: "",
          quantity: Math.max(1, Number(line[1]) || 1),
          unit_amount_cents: 0,
          amount_cents: 0,
          image_url: null,
        },
      ],
    });
  }
  return orders;
}
