// Extend-stay offers: hands-off fulfilment after a guest pays.
//
// 1. Create a 1-night "Booked" reservation in Lodgify (blocks the calendar on
//    every channel; cleaners and HostBuddy see it like any other stay).
// 2. Door code:
//    • same unit: push the guest's existing Jervis reservation end to the new
//      checkout, so their current code keeps working (no new code).
//    • move: create a Jervis reservation for the new unit that starts at 11 AM
//      on the move day, and message the guest the code.
// 3. Mark the extension booking's code as "sent" and register it, so the normal
//    code-release and waiver-reminder automations leave it alone.
// Every step is recorded on the offer. If the booking can't be created the
// guest is refunded automatically; if a door-code step fails the team is told.

import { getConfig, markExtendStayExtensionBooking } from "@/lib/kv";
import { appendBookingNote, getBookingV1, getBookingV2Raw, getProperties, lodgifyWrite, setBookingNote } from "@/lib/lodgify";
import {
  getAccessCodeRelease,
  markAccessCodeReleaseSent,
  updateJervisReservationTolerantly,
  upsertAccessCodeRelease,
} from "@/lib/access-code-releases";
import { jervisReservationPayload } from "@/lib/jervis";
import { sendAccessCodeForBooking } from "@/lib/access-code-messages";

export const EXTEND_STAY_SOURCE_TEXT = "zenfulcove-extend-stay";
const MOVE_ACCESS_START = "11:00:00";

function clean(value) {
  return String(value ?? "").trim();
}

function splitName(name) {
  const parts = clean(name).split(/\s+/).filter(Boolean);
  return { first: parts[0] || "Guest", last: parts.slice(1).join(" ") || "." };
}

async function lodgifyPropertyName(propertyId) {
  try {
    const data = await getProperties();
    const items = Array.isArray(data) ? data : data?.items || [];
    const match = items.find((p) => String(p?.id) === String(propertyId));
    return clean(match?.name);
  } catch {
    return "";
  }
}

function extractId(created) {
  if (typeof created === "number") return String(created);
  if (typeof created === "string" && /^\d+$/.test(created.trim())) return created.trim();
  return clean(created?.id || created?.booking_id || created?.bookingId);
}

/**
 * Create the 1-night Lodgify reservation. Returns { bookingId, status }.
 * Throws when Lodgify refuses, so the caller can refund.
 */
export async function createExtensionBooking({ offer, option, amountPaid, note, calendarLabel = "" }) {
  const split = splitName(offer.guest?.name);
  const first = split.first;
  const last = calendarLabel ? `${split.last === "." ? "" : split.last} - ${calendarLabel}`.trim() : split.last;
  const created = await lodgifyWrite("POST", "/v1/reservation/booking", {
    property_id: Number(option.propertyId),
    arrival: option.night,
    departure: option.checkout,
    status: "Booked",
    source_text: EXTEND_STAY_SOURCE_TEXT,
    currency_code: "USD",
    guest: {
      guest_name: { first_name: first, last_name: last },
      name: `${first} ${last}`.trim(),
      email: clean(offer.guest?.email),
      phone: clean(offer.guest?.phone),
    },
    rooms: [
      {
        room_type_id: Number(option.roomTypeId),
        guest_breakdown: { adults: Math.max(1, Number(offer.people) || 1) },
        people: Math.max(1, Number(offer.people) || 1),
      },
    ],
  });
  const bookingId = extractId(created);
  if (!bookingId) throw new Error(`Lodgify did not return a booking id: ${JSON.stringify(created).slice(0, 200)}`);

  // Lodgify may create API bookings as Open/Tentative regardless of the status
  // field; promote to Booked explicitly when needed.
  let status = "";
  try {
    const fresh = await getBookingV2Raw(bookingId);
    status = clean(fresh?.status).toLowerCase();
    if (status !== "booked") {
      await lodgifyWrite("PUT", `/v1/reservation/booking/${bookingId}/book`);
      const again = await getBookingV2Raw(bookingId);
      status = clean(again?.status).toLowerCase();
    }
  } catch (err) {
    status = status || `unknown (${err.message})`;
  }

  // Lodgify ignores the amount on create. A partial PUT of total_amount records
  // what the guest paid (verified live 2026-12-02) without attaching a rate
  // quote, so no balance or payment request is created for the guest.
  const total = Math.round((Number(amountPaid) || Number(option.total) || 0) * 100) / 100;
  if (total > 0) {
    await lodgifyWrite("PUT", `/v1/reservation/booking/${bookingId}`, { total_amount: total }).catch((err) =>
      console.warn(`[extend-stay] could not record amount on ${bookingId}:`, err.message)
    );
  }
  if (note) {
    await setBookingNote(bookingId, note).catch(() => {});
  }
  return { bookingId, status };
}

/**
 * Same unit: move the guest's original Lodgify booking checkout to the new
 * date, so the calendar shows one continuous stay and cleaners see no
 * turnover. Only arrival + departure are sent (verified live 2026-12-02: the
 * dates change, the night is blocked, the total is untouched and no balance
 * is created; sending rooms/property makes Lodgify reprice, so never do that).
 * Returns { ok, detail }.
 */
export async function extendOriginalBooking({ offer, option, note }) {
  const original = await getBookingV1(offer.bookingId);
  const arrival = clean(original?.arrival).slice(0, 10);
  const departure = clean(original?.departure).slice(0, 10);
  if (!arrival || departure !== option.night) {
    return { ok: false, detail: `original booking checkout is ${departure || "unknown"}, expected ${option.night}` };
  }
  const beforeTotal = Number(original?.total_amount);
  await lodgifyWrite("PUT", `/v1/reservation/booking/${encodeURIComponent(offer.bookingId)}`, {
    arrival,
    departure: option.checkout,
  });
  const after = await getBookingV1(offer.bookingId);
  const newDeparture = clean(after?.departure).slice(0, 10);
  if (newDeparture !== option.checkout) {
    return { ok: false, detail: `Lodgify kept checkout at ${newDeparture || "unknown"}` };
  }
  if (Number.isFinite(beforeTotal) && Number(after?.total_amount) !== beforeTotal) {
    // Never leave a changed total behind: put it back so the guest owes nothing new.
    await lodgifyWrite("PUT", `/v1/reservation/booking/${encodeURIComponent(offer.bookingId)}`, {
      total_amount: beforeTotal,
    }).catch(() => {});
  }
  if (note) {
    await appendBookingNote(offer.bookingId, note, { marker: `[Extend stay ${offer.id}]` }).catch(() => {});
  }
  return { ok: true, detail: `checkout moved from ${option.night} to ${option.checkout}` };
}

export async function deleteLodgifyBooking(bookingId) {
  return lodgifyWrite("DELETE", `/v1/reservation/booking/${encodeURIComponent(bookingId)}`);
}

function accessConfig(config, extraOverride) {
  const base = config?.accessCodeRelease || {};
  if (!extraOverride) return base;
  return {
    ...base,
    accessWindowOverrides: [extraOverride, ...(Array.isArray(base.accessWindowOverrides) ? base.accessWindowOverrides : [])],
  };
}

/** Same unit: keep the guest's current door code working through the new checkout. */
async function extendSameUnitCode({ offer, option, extensionBookingId, config }) {
  const codeConfig = accessConfig(config);
  const release = await getAccessCodeRelease(offer.bookingId);
  if (!release?.access_code) {
    return { ok: false, detail: "the original booking has no door code on file yet" };
  }

  const jervisReservationId = clean(release.raw_source?.jervisReservationId);
  if (jervisReservationId) {
    const payload = jervisReservationPayload(
      {
        guestName: offer.guest?.name,
        guestEmail: offer.guest?.email || release.guest_email,
        checkinDate: offer.arrival,
        checkoutDate: option.checkout,
      },
      codeConfig
    );
    const error = await updateJervisReservationTolerantly(jervisReservationId, payload, codeConfig);
    if (error) return { ok: false, detail: `Jervis update failed: ${error}` };
  }
  // Static codes (lockbox) need no change.

  if (String(extensionBookingId) === String(offer.bookingId)) {
    return { ok: true, detail: jervisReservationId ? `Jervis ${jervisReservationId} now ends ${option.checkout} 11:00` : "static code, unchanged" };
  }
  await upsertAccessCodeRelease({
    bookingId: extensionBookingId,
    accessCode: release.access_code,
    propertyId: option.propertyId,
    propertyName: release.property_name || option.unitName,
    guestEmail: offer.guest?.email,
    guestName: offer.guest?.name,
    checkinDate: option.night,
    source: "extend-stay",
    raw: { extendsBookingId: offer.bookingId, jervisReservationId: jervisReservationId || undefined },
  });
  await markAccessCodeReleaseSent({ bookingId: extensionBookingId, channel: "extend-stay" });
  return { ok: true, detail: jervisReservationId ? `Jervis ${jervisReservationId} now ends ${option.checkout} 11:00` : "static code, unchanged" };
}

/**
 * Move: send the SAME full check-in message every arriving guest gets (door
 * code, directions, parking, Wi-Fi, kayak, amenities; verified delivery with
 * email fallback), for the new unit, with the door code working from 11 AM on
 * the move day and the message saying 11 AM.
 */
async function issueMoveCode({ option, extensionBookingId, config }) {
  const override = { checkinDate: option.night, accessStartTime: MOVE_ACCESS_START, checkinTimeLabel: "11:00 AM" };
  const automationConfig = { ...config, accessCodeRelease: accessConfig(config, override) };
  const booking = await getBookingV2Raw(extensionBookingId);
  const sent = await sendAccessCodeForBooking({
    booking,
    automationConfig,
    fallback: {
      bookingId: extensionBookingId,
      propertyName: (await lodgifyPropertyName(option.propertyId)) || option.unitName,
      checkinDate: option.night,
    },
  });
  if (sent?.status !== "success") {
    return { ok: false, detail: sent?.action || "check-in message for the new unit was not sent" };
  }
  return { ok: true, detail: `full check-in message for ${option.unitName} sent (${sent.action})` };
}

/**
 * Run the whole hands-off fulfilment. Returns a record for the offer.
 * Throws only if the Lodgify booking could not be created (caller refunds).
 */
export async function fulfillExtendStay({ offer, option, amountPaid, paymentRef }) {
  const config = await getConfig();
  const moving = option.type === "other";
  const note = [
    `[Extend stay ${offer.id}] Extra night for booking ${offer.bookingId} (${offer.guest?.name || "guest"}).`,
    `Paid $${Number(amountPaid).toFixed(2)} by Stripe (${paymentRef}); do not charge again.`,
    moving
      ? `MOVE from ${offer.unitName}: ${option.unitName} was empty the night before, no extra cleaning needed before check-in.`
      : `SAME GUEST STAYING ON in ${option.unitName}: NO TURNOVER on ${option.night}.`,
  ].join("\n");

  let extensionBookingId = "";
  let status = "";
  let calendar = "";
  if (!moving) {
    const extended = await extendOriginalBooking({ offer, option, note }).catch((err) => ({ ok: false, detail: err.message }));
    if (extended.ok) {
      extensionBookingId = String(offer.bookingId);
      status = "booked";
      calendar = `original booking extended: ${extended.detail}`;
    } else {
      calendar = `could not extend original (${extended.detail}); added a labeled 1-night booking`;
    }
  }
  if (!extensionBookingId) {
    const created = await createExtensionBooking({
      offer,
      option,
      amountPaid,
      note,
      calendarLabel: moving ? "" : "STAY-OVER, NO CLEAN",
    });
    extensionBookingId = created.bookingId;
    status = created.status;
    if (moving) calendar = `new booking in ${option.unitName}`;
    await markExtendStayExtensionBooking(extensionBookingId, offer.id);
  }

  let door;
  try {
    door = moving
      ? await issueMoveCode({ option, extensionBookingId, config })
      : await extendSameUnitCode({ offer, option, extensionBookingId, config });
  } catch (err) {
    door = { ok: false, detail: err.message };
  }

  return {
    extensionBookingId,
    extendedOriginal: String(extensionBookingId) === String(offer.bookingId),
    calendar,
    lodgifyStatus: status,
    doorCode: door,
    needsTeam: !door.ok || status !== "booked",
  };
}
