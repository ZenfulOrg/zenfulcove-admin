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
  moveStatsFromOffers,
  occupiedNightsByProperty,
  openNightsFromAvailability,
  planOffersForBooking,
} from "@/lib/extend-stay";
import {
  claimExtendStayBooking,
  getExtendStayBookingClaim,
  getMarketingOptInLists,
  indexExtendStayOffer,
  listExtendStayOffers,
  setExtendStayShortLink,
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

const SHORT_ALPHABET = "abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789";

export function newShortCode(length = 7) {
  const bytes = randomBytes(length);
  let out = "";
  for (const b of bytes) out += SHORT_ALPHABET[b % SHORT_ALPHABET.length];
  return out;
}

export function shortLinkUrl(code) {
  return `${getAppBaseUrl()}/e/${code}`;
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

  let moveStats = {};
  try {
    moveStats = moveStatsFromOffers(await listExtendStayOffers({ limit: 500 }));
  } catch (err) {
    console.warn("[extend-stay] could not load past offer results:", err.message);
  }

  return { bookings, occupied, openNights, moveStats };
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
    moveStats: context.moveStats,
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
            optionUrls: Object.fromEntries(plan.options.map((o, i) => [o.key, shortLinkUrl(`preview${i + 1}`)])),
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
    // One-tap link per option, straight to that option's checkout.
    const optionUrls = {};
    const shortLinks = {};
    if (plan.eligible && !dryRun) {
      for (const option of plan.options) {
        const code = newShortCode();
        await setExtendStayShortLink(code, { offerId, option: option.key });
        optionUrls[option.key] = shortLinkUrl(code);
        shortLinks[option.key] = code;
      }
    }
    const messages = plan.eligible
      ? buildOfferMessages({
          firstName: facts.guest.firstName,
          currentUnitName: unitName,
          options: plan.options,
          offerUrl: url,
          optionUrls,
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
      shortLinks,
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

/**
 * Live check of the Lodgify write path used after payment: find an open night
 * ~10 months out, create a test "extra night" booking, read it back, delete it.
 * Logs the response shapes (no guest data) so the fulfilment can be verified.
 */
export async function runExtendStaySelfTest() {
  const { createExtensionBooking, deleteLodgifyBooking } = await import("@/lib/extend-stay-fulfill");
  const { getBookingV2Raw } = await import("@/lib/lodgify");
  const { markExtendStayExtensionBooking } = await import("@/lib/kv");
  const logs = [];
  const propertyId = "608953"; // Desert Rose
  const roomTypeId = 675800;
  const start = addDaysIso(todayCentralIso(), 300);
  const end = addDaysIso(start, 30);
  let night = "";
  try {
    const open = openNightsFromAvailability(await getAvailabilityPeriods(propertyId, start, end), start, end);
    for (let d = start; d < end; d = addDaysIso(d, 1)) {
      if (open.has(d) && open.has(addDaysIso(d, 1))) {
        night = d;
        break;
      }
    }
  } catch (err) {
    logs.push(log(`Self-test: availability failed: ${err.message}`, "failed"));
    return logs;
  }
  if (!night) {
    logs.push(log(`Self-test: no open Desert Rose night between ${start} and ${end}`, "failed"));
    return logs;
  }

  let bookingId = "";
  try {
    const result = await createExtensionBooking({
      offer: {
        id: "selftest",
        bookingId: "selftest",
        people: 2,
        guest: { name: "Extend Stay Test", firstName: "Extend", email: "contact@zenfulcove.com", phone: "" },
      },
      option: { propertyId, roomTypeId, night, checkout: addDaysIso(night, 1), total: 1 },
      amountPaid: 123.45,
      note: "[Extend stay self-test] Automated test booking; deleted immediately.",
    });
    bookingId = result.bookingId;
    await markExtendStayExtensionBooking(bookingId, "selftest");
    const raw = await getBookingV2Raw(bookingId);
    const shape = {
      status: raw?.status,
      source: raw?.source,
      source_text: raw?.source_text,
      arrival: raw?.arrival,
      departure: raw?.departure,
      property_id: raw?.property_id,
      total_amount: raw?.total_amount,
      amount_paid: raw?.total_paid ?? raw?.amount_paid,
      rooms: Array.isArray(raw?.rooms) ? raw.rooms.map((r) => ({ room_type_id: r.room_type_id, people: r.people })) : raw?.rooms,
      has_note: Boolean(raw?.note),
    };
    logs.push(log(`Self-test: created ${bookingId} for ${night}; statusAfterCreate=${result.status}; read back ${JSON.stringify(shape)}`, result.status === "booked" ? "info" : "failed", "The Desert Rose"));

    // Fulfilment records the amount paid with a partial PUT (no rate quote, so no balance due).
    const { getBookingV1 } = await import("@/lib/lodgify");
    const v1Before = await getBookingV1(bookingId).catch(() => null);
    logs.push(log(`Self-test: v1 note set=${Boolean(v1Before?.note)}; v1 price keys ${JSON.stringify(Object.fromEntries(Object.entries(v1Before || {}).filter(([k, v]) => /total|amount|price|quote|balance/i.test(k) && typeof v !== "object")))}`, "info", "The Desert Rose"));
    const readTotals = async () => {
      const v2 = await getBookingV2Raw(bookingId, { includeQuoteDetails: true }).catch(() => null);
      const v1 = await getBookingV1(bookingId).catch(() => null);
      return JSON.stringify({
        v2_total: v2?.total_amount,
        v2_subtotals: v2?.subtotals,
        v2_quote_room: v2?.quote?.room_types?.[0]?.price_types?.map?.((p) => [p.type, p.subtotal]),
        v1: Object.fromEntries(Object.entries(v1 || {}).filter(([k, v]) => /total|amount|balance/i.test(k) && typeof v !== "object")),
      });
    };
    const totals = await readTotals();
    const recorded = JSON.parse(totals).v1?.total_amount === 123.45 && JSON.parse(totals).v1?.amount_to_pay === 0;
    logs.push(log(`Self-test: amount recorded=${recorded} ${totals}`, recorded ? "info" : "failed", "The Desert Rose"));
  } catch (err) {
    logs.push(log(`Self-test: create failed: ${err.message}`, "failed", "The Desert Rose"));
  } finally {
    if (bookingId) {
      try {
        await deleteLodgifyBooking(bookingId);
        let gone = false;
        try {
          const after = await getBookingV2Raw(bookingId);
          gone = after?.is_deleted === true || /declin|cancel|deleted/i.test(String(after?.status || ""));
          logs.push(log(`Self-test: after delete status=${after?.status} is_deleted=${after?.is_deleted}`, gone ? "info" : "failed", "The Desert Rose"));
        } catch (err) {
          gone = /404|not found/i.test(err.message);
          logs.push(log(`Self-test: after delete lookup -> ${gone ? "not found (deleted)" : err.message}`, gone ? "info" : "failed", "The Desert Rose"));
        }
      } catch (err) {
        logs.push(log(`Self-test: DELETE FAILED for ${bookingId} — remove it in Lodgify: ${err.message}`, "failed", "The Desert Rose"));
      }
    }
  }
  return logs;
}

/** Monday email: last 7 days + since launch, with a plain pricing recommendation. */
export async function runExtendStayWeeklyReport(config, { dryRun = false } = {}) {
  const { summarizeOffers, pricingRecommendations, formatReportEmail } = await import("@/lib/extend-stay-report");
  const { sendPlainEmail } = await import("@/lib/sendgrid");
  const settings = config?.extendStayOffers || {};
  const offers = await listExtendStayOffers({ limit: 500 });
  const since = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
  const week = summarizeOffers(offers, { since });
  const allTime = summarizeOffers(offers);
  const recommendations = pricingRecommendations(allTime, settings);
  const text = formatReportEmail({ week, allTime, recommendations, settings });

  const recipients = (config?.messageNotifications?.recipients || [])
    .map((r) => String(r || "").trim())
    .filter(Boolean);
  const from = { email: config?.sendgrid?.fromEmail, name: config?.sendgrid?.fromName };
  const subject = `Extend-stay weekly: ${week.paid} extra night${week.paid === 1 ? "" : "s"} sold, $${week.revenue.toFixed(2)}`;

  if (dryRun || !recipients.length || !from.email) {
    return [log(`Weekly report ${dryRun ? "(dry run)" : "(no recipients)"}: ${subject}\n${text}`, "info")];
  }
  await Promise.all(recipients.map((to) => sendPlainEmail({ to, subject, text, from })));
  return [log(`Weekly report emailed to ${recipients.length} recipient(s): ${subject}`, "info")];
}

/**
 * Live check: can we extend an existing booking's checkout by one night in
 * Lodgify without creating a balance for the guest? Creates a 1-night test
 * booking ~10 months out, moves its departure +1, records a total, reads
 * back dates / totals / balance / availability, then deletes it.
 */
export async function runExtendStayExtendDateSelfTest() {
  const { createExtensionBooking, deleteLodgifyBooking } = await import("@/lib/extend-stay-fulfill");
  const { getBookingV1, getBookingV2Raw, lodgifyWrite } = await import("@/lib/lodgify");
  const { markExtendStayExtensionBooking } = await import("@/lib/kv");
  const logs = [];
  const propertyId = "608953";
  const roomTypeId = 675800;
  const start = addDaysIso(todayCentralIso(), 300);
  const end = addDaysIso(start, 40);
  let night = "";
  const open = openNightsFromAvailability(await getAvailabilityPeriods(propertyId, start, end), start, end);
  for (let d = start; d < end; d = addDaysIso(d, 1)) {
    if (open.has(d) && open.has(addDaysIso(d, 1)) && open.has(addDaysIso(d, 2))) {
      night = d;
      break;
    }
  }
  if (!night) return [log("Extend-date test: no 2 open nights found", "failed")];

  const read = async (id) => {
    const v1 = await getBookingV1(id).catch((e) => ({ error: e.message }));
    const v2 = await getBookingV2Raw(id).catch((e) => ({ error: e.message }));
    const avail = openNightsFromAvailability(
      await getAvailabilityPeriods(propertyId, night, addDaysIso(night, 2)),
      night,
      addDaysIso(night, 2)
    );
    return JSON.stringify({
      arrival: v2?.arrival, departure: v2?.departure, status: v2?.status,
      total: v1?.total_amount, paid: v1?.total_paid, toPay: v1?.amount_to_pay,
      subtotals: v2?.subtotals,
      openNights: [...avail],
      err: v1?.error || v2?.error,
    });
  };

  let bookingId = "";
  try {
    const created = await createExtensionBooking({
      offer: { id: "selftest", bookingId: "selftest", people: 2, guest: { name: "Extend Date Test", firstName: "Extend", email: "contact@zenfulcove.com", phone: "" } },
      option: { propertyId, roomTypeId, night, checkout: addDaysIso(night, 1), total: 100 },
      amountPaid: 100,
      note: "[Extend stay self-test] extend-date test; deleted immediately.",
    });
    bookingId = created.bookingId;
    await markExtendStayExtensionBooking(bookingId, "selftest");
    logs.push(log(`Extend-date test: created ${bookingId} ${night}->${addDaysIso(night, 1)}: ${await read(bookingId)}`, "info"));

    const newDeparture = addDaysIso(night, 2);
    const variants = [
      ["v1 PUT arrival+departure", () => lodgifyWrite("PUT", `/v1/reservation/booking/${bookingId}`, { arrival: night, departure: newDeparture })],
      ["v1 PUT full stay", () => lodgifyWrite("PUT", `/v1/reservation/booking/${bookingId}`, {
        property_id: Number(propertyId), arrival: night, departure: newDeparture,
        rooms: [{ room_type_id: roomTypeId, guest_breakdown: { adults: 2 }, people: 2 }],
      })],
      ["v2 PUT dates", () => lodgifyWrite("PUT", `/v2/reservations/bookings/${bookingId}`, { arrival: night, departure: newDeparture })],
    ];
    for (const [label, run] of variants) {
      let outcome;
      try {
        const res = await run();
        outcome = `ok ${JSON.stringify(res).slice(0, 100)}`;
      } catch (err) {
        outcome = `error ${String(err.message).slice(0, 250)}`;
      }
      logs.push(log(`Extend-date test: ${label} -> ${outcome}; read ${await read(bookingId)}`, "info"));
    }

    try {
      await lodgifyWrite("PUT", `/v1/reservation/booking/${bookingId}`, { total_amount: 200 });
      logs.push(log(`Extend-date test: after PUT total 200 -> ${await read(bookingId)}`, "info"));
    } catch (err) {
      logs.push(log(`Extend-date test: PUT total failed ${err.message}`, "failed"));
    }
  } catch (err) {
    logs.push(log(`Extend-date test: failed ${err.message}`, "failed"));
  } finally {
    if (bookingId) {
      try {
        await deleteLodgifyBooking(bookingId);
        logs.push(log(`Extend-date test: deleted ${bookingId}`, "info"));
      } catch (err) {
        logs.push(log(`Extend-date test: DELETE FAILED ${bookingId}: ${err.message}`, "failed"));
      }
    }
  }
  return logs;
}
