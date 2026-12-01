// When firewood is sold, the maintenance worker gets a delivery job for that
// guest's unit on the check-in day. Orders wait in Redis and the 5-minute
// maintenance cron sends them, re-checking the reservation first.
import { Redis } from "@upstash/redis";
import { fetchReservationById } from "@/lib/customer/lodgify";
import { addDaysIso, todayIso } from "@/lib/dates";
import {
  bookingFirewoodItems,
  firewoodMessages,
  firewoodSendAtMs,
  firewoodStayEnded,
  isFirewoodItem,
  noteFirewoodOrders,
} from "@/lib/firewoodSchedule";
import { getCommercePurchase } from "@/lib/kv";
import { getAllBookingsInStayWindow, getBookingV1, getBookingV2Raw } from "@/lib/lodgify";
import { createJob, getMaintenanceConfig, notifyMaintenanceFamily } from "@/lib/maintenance";
import { PROPERTY_TO_CABIN, type CommercePurchase, type CommercePurchaseItem } from "@/lib/types";

const redis = new Redis({
  url: process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL,
  token: process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN,
});

const PENDING_KEY = "zenfulcove:firewood:pending"; // zset: purchaseId -> send time
const STATE_PREFIX = "zenfulcove:firewood:state:"; // pending | sent | skipped reason
const REFRESH_KEY = "zenfulcove:firewood:refreshed";
const PURCHASE_PREFIX = "zenfulcove:commerce:purchase:";
const REFRESH_SECONDS = 55 * 60;
const MAX_ENROLL_PER_RUN = 20;
const BOOKING_CHECK_KEY = "zenfulcove:firewood:bookings-checked";
const BOOKING_CHECK_SECONDS = 14 * 60;
const BOOKINGS_FROM = "2026-12-01"; // arrivals before launch were handled by hand

const dispatchJob = createJob as unknown as (
  input: Record<string, unknown>
) => Promise<{ job?: { id: number; status: string }; duplicate?: boolean }>;

function isCancelled(status: string) {
  return /declin|cancel/i.test(status);
}

function eligible(purchase: CommercePurchase) {
  return (
    purchase.status === "paid" &&
    purchase.channel !== "public" &&
    Boolean(purchase.reservation_id) &&
    purchase.items.some(isFirewoodItem)
  );
}

async function finish(purchaseId: string, state: string) {
  await redis.set(`${STATE_PREFIX}${purchaseId}`, state);
  await redis.zrem(PENDING_KEY, purchaseId);
}

// Safe to call repeatedly; an order is only ever enrolled once. Throws when the
// reservation can't be read right now, so the hourly scan can try again.
export async function scheduleFirewoodAlert(
  purchase: CommercePurchase,
  { backfill = false } = {}
) {
  if (!eligible(purchase)) return { scheduled: false, reason: "not a firewood order" };
  if (await redis.get(`${STATE_PREFIX}${purchase.id}`)) {
    return { scheduled: false, reason: "already enrolled" };
  }
  const reservation = await fetchReservationById(purchase.reservation_id);
  const now = Date.now();
  // Orders found by the scan for stays already underway were handled before
  // this alert existed; don't send a surprise delivery for them.
  const stale =
    !reservation ||
    firewoodStayEnded(reservation.departureIso, now) ||
    (backfill &&
      reservation.arrivalIso < todayIso() &&
      now - Date.parse(purchase.updated_at || purchase.created_at) > 24 * 3600 * 1000);
  if (stale) {
    await finish(purchase.id, reservation ? "skipped: stay over or underway" : "skipped: no reservation");
    return { scheduled: false, reason: "stay over or not found" };
  }
  const sendAt = firewoodSendAtMs(reservation.arrivalIso, now);
  await redis.zadd(PENDING_KEY, { score: sendAt, member: purchase.id });
  await redis.set(`${STATE_PREFIX}${purchase.id}`, "pending");
  return { scheduled: true, sendAt };
}

async function enrollMissedOrders() {
  let cursor = "0";
  let enrolled = 0;
  do {
    const [next, keys] = (await redis.scan(cursor, {
      match: `${PURCHASE_PREFIX}*`,
      count: 200,
    })) as [string, string[]];
    cursor = String(next);
    for (const key of keys) {
      if (enrolled >= MAX_ENROLL_PER_RUN) return enrolled;
      const purchase = (await getCommercePurchase(
        key.slice(PURCHASE_PREFIX.length)
      )) as CommercePurchase | null;
      if (!purchase || !eligible(purchase)) continue;
      if (await redis.get(`${STATE_PREFIX}${purchase.id}`)) continue;
      try {
        await scheduleFirewoodAlert(purchase, { backfill: true });
        enrolled += 1;
      } catch (err) {
        console.error("[firewood] could not enroll order:", err instanceof Error ? err.message : err);
      }
    }
  } while (cursor !== "0");
  return enrolled;
}

async function processOrder(purchaseId: string, dryRun: boolean) {
  const purchase = (await getCommercePurchase(purchaseId)) as CommercePurchase | null;
  if (!purchase || !eligible(purchase)) {
    if (!dryRun) await finish(purchaseId, "skipped: order no longer valid");
    return { purchaseId, action: "skip-order" };
  }
  const reservation = await fetchReservationById(purchase.reservation_id);
  const now = Date.now();
  if (!reservation || isCancelled(reservation.status) || firewoodStayEnded(reservation.departureIso, now)) {
    if (!dryRun) {
      await finish(purchaseId, "skipped: reservation cancelled, ended or not found");
      await notifyMaintenanceFamily(
        `🪵 Firewood order for ${purchase.stay_location || "a unit"} was NOT sent to maintenance: the reservation is cancelled, over or not found. Please check it.`
      );
    }
    return { purchaseId, action: "skip-reservation" };
  }

  const unit = PROPERTY_TO_CABIN[reservation.propertyId] || purchase.stay_location || "Zenfulcove";
  const sendAt = firewoodSendAtMs(reservation.arrivalIso, now);
  if (sendAt > now) {
    // Also covers a moved check-in date or unit.
    if (!dryRun) await redis.zadd(PENDING_KEY, { score: sendAt, member: purchaseId });
    return { purchaseId, unit, arrival: reservation.arrivalIso, action: "waiting", sendAt: new Date(sendAt).toISOString() };
  }
  if (dryRun) return { purchaseId, unit, arrival: reservation.arrivalIso, action: "would-send" };

  // Claim before texting so overlapping cron runs can't send it twice.
  const claimKey = `${STATE_PREFIX}${purchaseId}:claim`;
  if (!(await redis.set(claimKey, "1", { nx: true, ex: 600 }))) {
    return { purchaseId, unit, action: "claimed elsewhere" };
  }
  const { job } = await dispatchJob({
    kind: "firewood",
    source: "firewood order",
    property: unit,
    reservationId: purchase.reservation_id,
    dedupeKey: `firewood:${purchaseId}`,
    guestFirstName: purchase.customer_name,
    ackMinutes: 30,
    ...firewoodMessages(purchase.items, reservation.arrivalIso, now, purchase.customer_name),
  });
  await finish(purchaseId, job ? `sent: job ${job.id} (${job.status})` : "sent");
  return { purchaseId, unit, action: "sent", job: job?.id };
}

type LodgifyBooking = {
  id?: number | string;
  status?: string;
  arrival?: string;
  departure?: string;
  property_id?: number;
  guest?: { name?: string };
  subtotals?: { addons?: number };
  quote?: { addon_items?: Record<string, unknown>[] | null } | null;
};

const listStays = getAllBookingsInStayWindow as unknown as (
  from: string,
  to: string,
  params?: Record<string, unknown>
) => Promise<LodgifyBooking[]>;

// Firewood sold outside the portal: added while booking (arrivals today, and
// yesterday for orders held by quiet hours) or bought on the website, which can
// happen on any day of the stay. Each order is texted once.
async function sweepBookingFirewood(dryRun: boolean) {
  const now = Date.now();
  const today = todayIso();
  const yesterday = addDaysIso(today, -1);
  const to = dryRun ? addDaysIso(today, 30) : today;
  const stays = await listStays(yesterday, to, { includeQuoteDetails: true });
  const actions = [];
  for (const listed of stays) {
    const id = String(listed.id || "");
    const arrival = String(listed.arrival || "").slice(0, 10);
    const departure = String(listed.departure || "").slice(0, 10);
    if (!id || !arrival || arrival > to || arrival < BOOKINGS_FROM) continue;
    if (String(listed.status || "").toLowerCase() !== "booked") continue;
    const unit = PROPERTY_TO_CABIN[Number(listed.property_id)] || "";
    if (!unit || firewoodStayEnded(departure, now)) continue;
    try {
      const orders: { key: string; items: CommercePurchaseItem[] }[] = [];
      if (arrival >= yesterday && (dryRun || !(await redis.get(`${STATE_PREFIX}booking:${id}`)))) {
        let items = bookingFirewoodItems(listed);
        // The list can leave out quote lines; the full booking always has them.
        if (!items.length && Number(listed.subtotals?.addons) > 0) {
          items = bookingFirewoodItems((await getBookingV2Raw(id)) as LodgifyBooking);
        }
        if (items.length) orders.push({ key: `booking:${id}`, items });
      }
      if (arrival <= today) {
        const note = String((await getBookingV1(id))?.note || "");
        for (const order of noteFirewoodOrders(note)) {
          orders.push({ key: `website:${id}:${order.ref}`, items: order.items });
        }
      }
      const sendAt = firewoodSendAtMs(arrival, now);
      for (const { key, items } of orders) {
        const stateKey = `${STATE_PREFIX}${key}`;
        if (await redis.get(stateKey)) continue;
        if (dryRun || sendAt > now) {
          actions.push({ order: key, unit, arrival, wood: items.map((i) => i.title), sendAt: new Date(sendAt).toISOString() });
          continue;
        }
        if (!(await redis.set(stateKey, "claimed", { nx: true, ex: 600 }))) continue;
        const { job } = await dispatchJob({
          kind: "firewood",
          source: key.startsWith("website:") ? "firewood order (website)" : "firewood booked with stay",
          property: unit,
          reservationId: id,
          guestFirstName: listed.guest?.name,
          dedupeKey: `firewood-${key}`,
          ackMinutes: 30,
          ...firewoodMessages(items, arrival, now, listed.guest?.name),
        });
        await redis.set(stateKey, job ? `sent: job ${job.id} (${job.status})` : "sent");
        actions.push({ order: key, unit, action: "sent", job: job?.id });
      }
    } catch (err) {
      console.error("[firewood] booking failed:", err instanceof Error ? err.message : err);
      actions.push({ order: `booking:${id}`, unit, action: "error" });
    }
  }
  return actions;
}

export async function sweepFirewoodAlerts({ dryRun = false } = {}) {
  const config = await getMaintenanceConfig();
  if (!config.enabled || config.workers.length === 0) {
    return { paused: "maintenance dispatch is off", actions: [] };
  }
  // Hourly: pick up any order the payment step missed and re-check every
  // waiting order in case its dates changed.
  let refresh = dryRun;
  if (!dryRun && (await redis.set(REFRESH_KEY, "1", { nx: true, ex: REFRESH_SECONDS }))) {
    refresh = true;
    await enrollMissedOrders();
  }
  const ids = refresh
    ? await redis.zrange<string[]>(PENDING_KEY, 0, -1)
    : await redis.zrange<string[]>(PENDING_KEY, 0, Date.now(), { byScore: true });

  const actions = [];
  for (const id of ids) {
    try {
      actions.push(await processOrder(String(id), dryRun));
    } catch (err) {
      console.error("[firewood] order failed:", err instanceof Error ? err.message : err);
      actions.push({ purchaseId: String(id), action: "error" });
    }
  }
  let bookings: unknown[] = [];
  if (dryRun || (await redis.set(BOOKING_CHECK_KEY, "1", { nx: true, ex: BOOKING_CHECK_SECONDS }))) {
    bookings = await sweepBookingFirewood(dryRun).catch(async (err) => {
      console.error("[firewood] booking check failed:", err instanceof Error ? err.message : err);
      return [{ action: "error" }];
    });
  }
  return { actions, bookings };
}
