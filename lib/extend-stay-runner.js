// Extend-stay offers: data fetching, storage and sending around the pure
// planner in lib/extend-stay.js. Runs from the daily evening cron.

import { randomBytes } from "node:crypto";
import {
  getAllBookingsInStayWindow,
  getAvailabilityPeriods,
  getRoomQuote,
  sendBookingMessage,
} from "@/lib/lodgify";
import {
  addDaysIso,
  bookingFacts,
  buildOfferMessages,
  isActiveBooking,
  isDirectWebsiteBooking,
  isHoldout,
  occupiedNightsByProperty,
  openNightsFromAvailability,
  planOffersForBooking,
} from "@/lib/extend-stay";
import {
  claimExtendStayBooking,
  getExtendStayBookingClaim,
  getMarketingOptInLists,
  indexExtendStayOffer,
  saveExtendStayOffer,
  setExtendStayPhoneOffer,
} from "@/lib/kv";
import { sendSms } from "@/lib/twilio";
import { getContactsFromListDetailed } from "@/lib/sendgrid";
import { getAppBaseUrl } from "@/lib/stripe";

const AUTOMATION = "Extend-Stay Offers";

export function todayCentralIso(now = new Date()) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Chicago",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

export function newOfferId() {
  return randomBytes(16).toString("hex");
}

export function offerUrl(offerId) {
  return `${getAppBaseUrl()}/extend/${offerId}`;
}

function log(action, status = "info", property = "—") {
  return { timestamp: new Date().toISOString(), automation: AUTOMATION, property, action, status };
}

/**
 * Load everything the planner needs for arrivals on `arrivalDate`:
 * all bookings (every channel, for occupancy), open nights per unit and a
 * cached 1-night price lookup.
 */
export async function loadPlanningContext(settings, arrivalDate) {
  const windowStart = addDaysIso(arrivalDate, -1);
  const windowEnd = addDaysIso(arrivalDate, 14);
  const bookings = await getAllBookingsInStayWindow(windowStart, windowEnd, { includeExternal: true });
  const occupied = occupiedNightsByProperty(bookings);

  const openNights = new Map();
  for (const propertyId of Object.keys(settings.units || {})) {
    try {
      const availability = await getAvailabilityPeriods(propertyId, windowStart, windowEnd);
      openNights.set(propertyId, openNightsFromAvailability(availability, windowStart, windowEnd));
    } catch (err) {
      console.warn(`[extend-stay] availability failed for ${propertyId}:`, err.message);
      openNights.set(propertyId, new Set()); // fail closed
    }
  }

  return { bookings, occupied, openNights };
}

/** Price every option the planner may ask for, then plan synchronously. */
export async function planWithPrices(booking, settings, context) {
  const prices = new Map();
  const units = settings.units || {};
  const facts = bookingFacts(booking);
  const night = facts.departure;
  if (night) {
    for (const [propertyId, unit] of Object.entries(units)) {
      try {
        const price = await getRoomQuote({
          propertyId,
          roomTypeId: unit.roomTypeId,
          arrival: night,
          departure: addDaysIso(night, 1),
          people: facts.people || 1,
        });
        prices.set(`${propertyId}|${night}`, price);
      } catch (err) {
        prices.set(`${propertyId}|${night}`, 0);
        console.warn(`[extend-stay] quote failed for ${propertyId} ${night}:`, err.message);
      }
    }
  }
  return planOffersForBooking(booking, {
    settings,
    occupied: context.occupied,
    openNights: context.openNights,
    basePrice: (propertyId, date) => prices.get(`${propertyId}|${date}`) || 0,
  });
}

async function loadSmsOptInPhones() {
  const { smsListId } = await getMarketingOptInLists();
  const listId = smsListId || process.env.SENDGRID_SMS_OPT_IN_LIST_ID || "";
  if (!listId) return new Set();
  const contacts = await getContactsFromListDetailed(listId);
  const phones = new Set();
  for (const contact of contacts) {
    const raw = String(contact?.phone_number || contact?.phone || "").replace(/[^\d+]/g, "");
    if (!raw) continue;
    phones.add(raw.startsWith("+") ? raw : raw.length === 10 ? `+1${raw}` : `+${raw}`);
  }
  return phones;
}

/**
 * Plan offers for every website booking arriving on `arrivalDate` without
 * saving or sending anything. Used by the admin simulator.
 */
export async function simulateExtendStayOffers(settings, arrivalDate) {
  const context = await loadPlanningContext(settings, arrivalDate);
  const units = settings.units || {};
  const results = [];
  for (const booking of context.bookings) {
    const facts = bookingFacts(booking);
    if (facts.arrival !== arrivalDate || !isActiveBooking(booking)) continue;
    const direct = isDirectWebsiteBooking(booking);
    const plan = direct
      ? await planWithPrices(booking, settings, context)
      : { eligible: false, reason: "not booked on zenfulcove.com", options: [] };
    results.push({
      bookingId: facts.id,
      unit: units[facts.propertyId]?.name || facts.propertyId,
      arrival: facts.arrival,
      departure: facts.departure,
      people: facts.people,
      source: facts.source,
      holdout: direct && plan.eligible ? isHoldout(facts.id, settings.holdoutPercent) : false,
      ...plan,
      messages: plan.eligible
        ? buildOfferMessages({
            firstName: facts.guest.firstName,
            currentUnitName: units[facts.propertyId]?.name,
            options: plan.options,
            offerUrl: offerUrl("preview"),
          })
        : null,
    });
  }
  return results;
}

/**
 * The daily run: for website guests arriving today, build one offer per stay,
 * store it, and (in live mode) send it.
 */
export async function runExtendStayOffers(config, { dryRun = false, arrivalDate } = {}) {
  const settings = config?.extendStayOffers || {};
  const logs = [];
  if (!settings.enabled) {
    logs.push(log("Skipped (disabled)", "skipped"));
    return logs;
  }

  const live = settings.mode === "live" && !dryRun;
  const today = arrivalDate || todayCentralIso();
  const units = settings.units || {};

  let context;
  try {
    context = await loadPlanningContext(settings, today);
  } catch (err) {
    logs.push(log(`Failed to load bookings: ${err.message}`, "failed"));
    return logs;
  }

  const arrivals = context.bookings.filter((booking) => {
    const facts = bookingFacts(booking);
    return facts.arrival === today && isActiveBooking(booking) && isDirectWebsiteBooking(booking);
  });

  if (arrivals.length === 0) {
    logs.push(log(`No website arrivals on ${today}`, "info"));
    return logs;
  }

  let smsPhones = null;
  for (const booking of arrivals) {
    const facts = bookingFacts(booking);
    const unitName = units[facts.propertyId]?.name || facts.propertyId;
    const claimKey = live ? facts.id : `preview:${facts.id}`;

    if (await getExtendStayBookingClaim(claimKey)) {
      logs.push(log(`Booking ${facts.id}: offer already handled`, "skipped", unitName));
      continue;
    }

    const plan = await planWithPrices(booking, settings, context);
    const offerId = newOfferId();
    const holdout = plan.eligible && isHoldout(facts.id, settings.holdoutPercent);
    const url = offerUrl(offerId);
    const messages = plan.eligible
      ? buildOfferMessages({
          firstName: facts.guest.firstName,
          currentUnitName: unitName,
          options: plan.options,
          offerUrl: url,
        })
      : null;

    let status = !plan.eligible ? "no_options" : holdout ? "holdout" : live ? "sending" : "preview";
    const offer = {
      id: offerId,
      bookingId: facts.id,
      propertyId: facts.propertyId,
      unitName,
      arrival: facts.arrival,
      departure: facts.departure,
      night: plan.night || facts.departure,
      people: facts.people,
      guest: facts.guest,
      options: plan.options,
      reason: plan.reason,
      messages,
      status,
      mode: live ? "live" : "preview",
      channels: {},
      createdAt: new Date().toISOString(),
    };

    if (dryRun) {
      logs.push(log(`DRY RUN booking ${facts.id}: ${status} (${plan.reason}) ${plan.options.map((o) => `${o.unitName} $${o.price}`).join(", ")}`, "info", unitName));
      continue;
    }

    if (!(await claimExtendStayBooking(claimKey, offerId))) {
      logs.push(log(`Booking ${facts.id}: claimed by another run`, "skipped", unitName));
      continue;
    }

    if (status === "sending") {
      if (settings.channels?.lodgifyMessage !== false) {
        try {
          await sendBookingMessage(facts.id, { subject: messages.subject, message: messages.lodgify });
          offer.channels.lodgify = { sentAt: new Date().toISOString() };
        } catch (err) {
          offer.channels.lodgify = { error: err.message };
        }
      }
      if (settings.channels?.smsToOptedIn !== false && facts.guest.phone) {
        try {
          if (!smsPhones) smsPhones = await loadSmsOptInPhones();
          if (smsPhones.has(facts.guest.phone)) {
            const sms = await sendSms({ to: facts.guest.phone, body: messages.sms });
            offer.channels.sms = { sentAt: new Date().toISOString(), sid: sms?.sid || "" };
            await setExtendStayPhoneOffer(facts.guest.phone, offerId);
          } else {
            offer.channels.sms = { skipped: "not on the Text Club opt-in list" };
          }
        } catch (err) {
          offer.channels.sms = { error: err.message };
        }
      }
      const delivered = offer.channels.lodgify?.sentAt || offer.channels.sms?.sentAt;
      offer.status = delivered ? "sent" : "failed";
      status = offer.status;
    }

    await saveExtendStayOffer(offer);
    await indexExtendStayOffer(offerId);
    logs.push(
      log(
        `Booking ${facts.id}: ${status}${plan.eligible ? ` — ${plan.options.map((o) => `${o.type === "same" ? "stay" : o.unitName} $${o.price}`).join(", ")}` : ` (${plan.reason})`}`,
        status === "failed" ? "failed" : "info",
        unitName
      )
    );
  }

  return logs;
}
