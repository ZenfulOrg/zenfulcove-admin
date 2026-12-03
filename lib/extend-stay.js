// Extend-stay offers: pure planning logic (no network, no storage).
//
// On the first evening of a stay booked on zenfulcove.com, a guest can get one
// private offer for the night after their checkout:
//   • "same"  — stay one more night in their unit. No turnover between guests,
//               so this gets the bigger discount and is always listed first.
//   • "other" — spend that night in a different unit (a new theme to try). It
//               adds a turnover, so the discount is smaller and never goes
//               below the unit's minimum plus its cleaning cost. Only offered
//               when that unit is empty the night before, so it is already
//               clean when the guest checks out and can move straight in.
// Public prices never change; only booked website guests see these prices.

const DAY_MS = 86_400_000;
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

export function addDaysIso(dateIso, days) {
  const date = new Date(`${dateIso}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

export function weekdayOf(dateIso) {
  return new Date(`${dateIso}T12:00:00Z`).getUTCDay();
}

export function weekdayName(dateIso) {
  return WEEKDAYS[weekdayOf(dateIso)];
}

function dateOnly(value) {
  const raw = String(value || "").trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(raw)) return raw.slice(0, 10);
  if (!raw) return "";
  const parsed = new Date(raw);
  return Number.isNaN(parsed.getTime()) ? "" : parsed.toISOString().slice(0, 10);
}

function clean(value) {
  return String(value ?? "").trim();
}

function normalizePhone(value) {
  const raw = clean(value);
  if (!raw) return "";
  const cleaned = raw.replace(/[^\d+]/g, "");
  if (!cleaned) return "";
  if (cleaned.startsWith("+")) return cleaned;
  if (cleaned.length === 10) return `+1${cleaned}`;
  if (cleaned.length === 11 && cleaned.startsWith("1")) return `+${cleaned}`;
  return cleaned;
}

/** The fields we need from a Lodgify v2 booking list item, read defensively. */
export function bookingFacts(booking = {}) {
  const guest = booking.guest || booking.customer || {};
  const room = Array.isArray(booking.rooms) ? booking.rooms[0] || {} : {};
  const breakdown = room.guest_breakdown || booking.guest_breakdown || {};
  const people =
    Number(room.people) ||
    Number(breakdown.adults || 0) + Number(breakdown.children || 0) ||
    Number(booking.people) ||
    0;
  const name = clean(guest.name || [guest.first_name, guest.last_name].filter(Boolean).join(" "));
  const firstName = clean(guest.first_name || guest.firstName || name.split(/\s+/)[0]);
  const phoneValue =
    typeof guest.phone === "string"
      ? guest.phone
      : guest.phone?.fullNumber || guest.phone?.number || guest.phone_number || guest.phoneNumber || "";
  return {
    id: clean(booking.id || booking.bookingId),
    propertyId: clean(booking.property_id || booking.propertyId || room.property_id),
    arrival: dateOnly(booking.arrival || booking.check_in || booking.checkIn),
    departure: dateOnly(booking.departure || booking.check_out || booking.checkOut),
    status: clean(booking.status || booking.booking_status).toLowerCase(),
    source: clean(booking.source),
    sourceText: clean(booking.source_text),
    people,
    guest: {
      name,
      firstName,
      email: clean(guest.email),
      phone: normalizePhone(phoneValue),
    },
  };
}

/** Booked (not cancelled, declined, tentative or deleted) reservations only. */
export function isActiveBooking(booking = {}) {
  if (booking.is_deleted === true) return false;
  const status = clean(booking.status || booking.booking_status).toLowerCase();
  return status === "booked" || status === "confirmed";
}

/**
 * True only for guests who booked on zenfulcove.com (Lodgify's own-website
 * source "OH" with a zenfulcove.com source, or our on-site booking flow).
 * Airbnb, Booking.com, Expedia, Glamping Hub and manual bookings are excluded.
 */
export function isDirectWebsiteBooking(booking = {}) {
  const sourceText = clean(booking.source_text).toLowerCase();
  if (sourceText === "zenfulcove-onsite") return true;
  if (clean(booking.source) !== "OH") return false;
  let host = "";
  try {
    host = new URL(`https://${sourceText.replace(/^https?:\/\//, "")}`).hostname;
  } catch {
    return false;
  }
  return host === "zenfulcove.com" || host.endsWith(".zenfulcove.com");
}

/** Map propertyId -> Set of nights (YYYY-MM-DD) taken by any active booking, any channel. */
export function occupiedNightsByProperty(bookings = []) {
  const map = new Map();
  for (const booking of bookings) {
    if (!isActiveBooking(booking)) continue;
    const facts = bookingFacts(booking);
    if (!facts.propertyId || !facts.arrival || !facts.departure) continue;
    if (!map.has(facts.propertyId)) map.set(facts.propertyId, new Set());
    const nights = map.get(facts.propertyId);
    for (let night = facts.arrival; night < facts.departure; night = addDaysIso(night, 1)) {
      nights.add(night);
    }
  }
  return map;
}

/**
 * Open nights from a Lodgify v2 availability response. Handles both
 * `[{ periods: [{ start, end, available }] }]` and
 * `[{ start_date, end_date, is_available }]`. Unknown shapes yield no open
 * nights, so the planner fails closed (no offer) rather than double-booking.
 */
export function openNightsFromAvailability(response, start, end) {
  const open = new Set();
  const periods = [];
  const items = Array.isArray(response) ? response : response ? [response] : [];
  for (const item of items) {
    if (Array.isArray(item?.periods)) {
      for (const p of item.periods) {
        periods.push({ start: dateOnly(p.start), end: dateOnly(p.end), available: Number(p.available) > 0 });
      }
    } else if (item && (item.start_date || item.startDate)) {
      periods.push({
        start: dateOnly(item.start_date || item.startDate),
        end: dateOnly(item.end_date || item.endDate),
        available: item.is_available === true || Number(item.available) > 0,
      });
    }
  }
  for (let night = start; night <= end; night = addDaysIso(night, 1)) {
    const covering = periods.filter((p) => p.start && p.end && night >= p.start && night <= p.end);
    if (covering.length > 0 && covering.every((p) => p.available)) open.add(night);
  }
  return open;
}

function inBlackout(night, ranges = []) {
  return ranges.some((r) => r?.start && r?.end && night >= r.start && night <= r.end);
}

/** Whether a night may be discounted at all (Sun–Thu by default, not a holiday). */
export function isDiscountNight(night, settings = {}) {
  const nights = Array.isArray(settings.discountNights) ? settings.discountNights.map(Number) : [0, 1, 2, 3, 4];
  return nights.includes(weekdayOf(night)) && !inBlackout(night, settings.blackoutRanges);
}

/** Lowest private price for a unit: its floorPrice, else its public minimum. */
export function unitFloor(unit = {}) {
  const floor = Number(unit.floorPrice);
  if (Number.isFinite(floor) && floor > 0) return floor;
  return Number(unit.minNightly) || 0;
}

function roundDollars(n) {
  return Math.round(Number(n) || 0);
}

function priceOption({ basePrice, discountPercent, floor }) {
  const base = roundDollars(basePrice);
  if (!(base > 0)) return null;
  const discounted = roundDollars(base * (1 - Math.max(0, Number(discountPercent) || 0) / 100));
  // Never above the public price, never below the floor (unless the public price is already lower).
  let price = Math.min(base, Math.max(roundDollars(floor), discounted));
  // A token discount ("$280, usually $281") reads oddly; under 5% off, just use the public price.
  if (price > base * 0.95) price = base;
  const appliedDiscount = base > 0 ? Math.round(((base - price) / base) * 100) : 0;
  return { basePrice: base, price, discountPercent: appliedDiscount };
}

/** Tax lines from settings (falls back to one combined line from taxPercent). */
export function taxRules(settings = {}) {
  if (Array.isArray(settings.taxes) && settings.taxes.length > 0) {
    return settings.taxes
      .map((t) => ({ label: clean(t?.label) || "Hotel tax", percent: Number(t?.percent) || 0 }))
      .filter((t) => t.percent > 0);
  }
  const pct = Number(settings.taxPercent) || 0;
  return pct > 0 ? [{ label: "Hotel tax", percent: pct }] : [];
}

/** Room price plus each tax line, rounded to cents per line, so every screen shows the same numbers. */
export function withTax(option, settings = {}) {
  const taxLines = taxRules(settings).map((t) => ({
    label: t.label,
    percent: t.percent,
    amount: Math.round(option.price * t.percent) / 100,
  }));
  const tax = Math.round(taxLines.reduce((sum, t) => sum + t.amount, 0) * 100) / 100;
  return { ...option, cleaningFee: 0, taxLines, tax, total: Math.round((option.price + tax) * 100) / 100 };
}

function cents(n) {
  return `$${(Math.round((Number(n) || 0) * 100) / 100).toFixed(2)}`;
}

/** Plain-text receipt-style breakdown for one option (Lodgify messages, confirmations). */
export function priceBreakdownLines(option) {
  const lines = [
    `Room, ${weekdayName(option.night)} night: ${money(option.price)}${option.price < option.basePrice ? ` (usually ${money(option.basePrice)})` : ""}`,
    "Cleaning fee: none",
  ];
  for (const t of option.taxLines || []) lines.push(`${t.label} (${t.percent}%): ${cents(t.amount)}`);
  if (!option.taxLines && option.tax) lines.push(`Hotel tax: ${cents(option.tax)}`);
  lines.push(`Total: ${cents(option.total)}`);
  return lines;
}

/**
 * Which other unit to offer. Goal: highest expected profit =
 * P(guest says yes) × (price − cleaning cost). Until there is data, P(yes) is
 * estimated with rules (right size, signature stay, a different setting);
 * once enough move offers have gone out, each unit's real yes-rate takes over.
 *
 * Rule points:
 *   size fit    3 for the smallest unit that fits, minus 1 per extra bed beyond it (min −3)
 *   signature   the unit's `signature` points (Sky Castle 3, Fairy 3, Doodle 2, Rose 1, Bird 0)
 *   setting     +2 when lake vs forest differs from the unit they're in
 *   money       (price − cleaning) / 100, mostly a tie-breaker
 */
export function rankMoveCandidates(candidates, { currentUnit = {}, moveStats, learnAfter = 30 } = {}) {
  if (!candidates.length) return [];
  const smallest = Math.min(...candidates.map((c) => Number(c.unit.sleeps) || 0));
  const totalShown = Object.values(moveStats || {}).reduce((sum, s) => sum + (Number(s?.shown) || 0), 0);
  const learning = totalShown >= (Number(learnAfter) || 30);

  const scored = candidates.map((c) => {
    const extraBeds = (Number(c.unit.sleeps) || 0) - smallest;
    const size = Math.max(-3, 3 - extraBeds);
    const signature = Number(c.unit.signature) || 0;
    const setting =
      c.unit.setting && currentUnit.setting && c.unit.setting !== currentUnit.setting ? 2 : 0;
    const money = Math.round((c.margin / 100) * 10) / 10;
    const rules = size + signature + setting + money;

    let score = rules;
    let yesRate = null;
    if (learning) {
      const s = moveStats?.[c.propertyId] || {};
      // Smoothed yes-rate (1 yes in 5 as the prior) so a unit with few offers isn't over- or under-trusted.
      yesRate = ((Number(s.accepted) || 0) + 1) / ((Number(s.shown) || 0) + 5);
      score = yesRate * c.margin + rules / 10; // rules only break near-ties once data exists
    }
    return {
      ...c,
      score: {
        total: Math.round(score * 10) / 10,
        size,
        signature,
        setting,
        money,
        method: learning ? "learned" : "rules",
        ...(yesRate !== null ? { yesRate: Math.round(yesRate * 100) / 100 } : {}),
      },
      _sort: score,
    };
  });
  scored.sort((a, b) => b._sort - a._sort || b.margin - a.margin);
  return scored;
}

/** Per-unit move-offer results from stored offers: { [propertyId]: { shown, accepted } }. */
export function moveStatsFromOffers(offers = []) {
  const stats = {};
  const delivered = new Set(["sent", "checkout_started", "paid", "unavailable", "refunded_unavailable"]);
  for (const offer of offers) {
    if (!offer || !delivered.has(offer.status)) continue;
    for (const option of offer.options || []) {
      if (option.type !== "other") continue;
      const s = (stats[option.propertyId] ||= { shown: 0, accepted: 0 });
      s.shown += 1;
      if (offer.status === "paid" && offer.accepted?.option === option.key) s.accepted += 1;
    }
  }
  return stats;
}

/** Deterministic 0–99 bucket per booking, for the no-offer holdout group. */
export function holdoutBucket(bookingId) {
  let hash = 2166136261;
  for (const ch of String(bookingId)) {
    hash ^= ch.charCodeAt(0);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0) % 100;
}

export function isHoldout(bookingId, holdoutPercent) {
  return holdoutBucket(bookingId) < Math.max(0, Math.min(100, Number(holdoutPercent) || 0));
}

/**
 * Plan the offer options for one booking.
 *
 * @param {object} booking         raw Lodgify booking
 * @param {object} ctx
 * @param {object} ctx.settings    config.extendStayOffers
 * @param {Map}    ctx.occupied    occupiedNightsByProperty(...)
 * @param {Map}    ctx.openNights  propertyId -> Set of open nights (from availability)
 * @param {(propertyId: string, night: string, people: number) => number|undefined} ctx.basePrice
 * @returns {{ eligible: boolean, reason: string, night?: string, options: object[] }}
 */
export function planOffersForBooking(booking, ctx) {
  const settings = ctx.settings || {};
  const units = settings.units || {};
  const facts = bookingFacts(booking);

  if (!isActiveBooking(booking)) return { eligible: false, reason: "not an active booking", options: [] };
  if (!isDirectWebsiteBooking(booking)) return { eligible: false, reason: "not booked on zenfulcove.com", options: [] };
  if (!facts.arrival || !facts.departure) return { eligible: false, reason: "missing dates", options: [] };
  const currentUnit = units[facts.propertyId];
  if (!currentUnit) return { eligible: false, reason: `unknown unit ${facts.propertyId}`, options: [] };

  const night = facts.departure; // the night after their last night
  const lastNight = addDaysIso(night, -1);
  const discountable = isDiscountNight(night, settings);
  const weekendFullPrice = !discountable && settings.offerFullPriceWeekends !== false;
  if (!discountable && !weekendFullPrice) {
    return { eligible: false, reason: `${weekdayName(night)} ${night} can't be discounted`, night, options: [] };
  }

  const isOpen = (propertyId, date) =>
    !(ctx.occupied?.get(propertyId)?.has(date)) && Boolean(ctx.openNights?.get(propertyId)?.has(date));
  const people = facts.people || 1;
  const options = [];

  // Same unit: no turnover.
  if (settings.sameUnit?.enabled !== false && isOpen(facts.propertyId, night)) {
    const base = ctx.basePrice(facts.propertyId, night, people);
    const priced = priceOption({
      basePrice: base,
      discountPercent: discountable ? settings.sameUnit?.discountPercent : 0,
      floor: unitFloor(currentUnit),
    });
    if (priced) {
      options.push(
        withTax(
          {
            key: "same",
            type: "same",
            propertyId: facts.propertyId,
            unitName: currentUnit.name,
            roomTypeId: currentUnit.roomTypeId,
            night,
            checkout: addDaysIso(night, 1),
            replyWord: "STAY",
            ...priced,
          },
          settings
        )
      );
    }
  }

  // Different unit: must fit the group and be empty the night before (already clean at checkout).
  if (settings.otherUnit?.enabled !== false) {
    const candidates = [];
    for (const [propertyId, unit] of Object.entries(units)) {
      if (propertyId === facts.propertyId) continue;
      if (unit.enabled === false) continue;
      if (Number(unit.sleeps || 0) < people) continue;
      if (!isOpen(propertyId, night) || !isOpen(propertyId, lastNight)) continue;
      const base = ctx.basePrice(propertyId, night, people);
      const cleaningCost = Number(unit.cleaningCost);
      const hasCleaningCost = Number.isFinite(cleaningCost) && cleaningCost > 0;
      let discountPercent = discountable ? Number(settings.otherUnit?.discountPercent) || 0 : 0;
      if (!hasCleaningCost) {
        discountPercent = Math.min(discountPercent, Number(settings.otherUnit?.maxDiscountWithoutCleaningCost ?? 10));
      }
      const priced = priceOption({
        basePrice: base,
        discountPercent,
        floor: unitFloor(unit) + (hasCleaningCost ? cleaningCost : 0),
      });
      if (!priced) continue;
      candidates.push({
        option: withTax(
          {
            key: `other-${propertyId}`,
            type: "other",
            propertyId,
            unitName: unit.name,
            roomTypeId: unit.roomTypeId,
            night,
            checkout: addDaysIso(night, 1),
            replyWord: clean(unit.replyWord).toUpperCase() || "MOVE",
            pitch: unit.pitch || "",
            ...priced,
          },
          settings
        ),
        margin: priced.price - (hasCleaningCost ? cleaningCost : 0),
        unit,
        propertyId,
      });
    }
    const ranked = rankMoveCandidates(candidates, {
      currentUnit,
      moveStats: ctx.moveStats,
      learnAfter: settings.otherUnit?.learnAfterOffers,
    });
    if (ranked[0]) options.push({ ...ranked[0].option, score: ranked[0].score });
  }

  if (options.length === 0) {
    return { eligible: false, reason: `no open unit for ${weekdayName(night)} ${night}`, night, options: [] };
  }
  return { eligible: true, reason: "ok", night, options };
}

function unitPhrase(name) {
  return clean(name).replace(/^The /, "the ");
}

function money(n) {
  return `$${Math.round(Number(n) || 0)}`;
}

/**
 * Guest-facing text. One short note from the team; no urgency, no hype.
 * SMS accepts by reply word; the Lodgify message uses the offer link.
 */
export function buildOfferMessages({ firstName, currentUnitName, options, offerUrl, optionUrls = {} }) {
  const name = clean(firstName) || "there";
  const day = weekdayName(options[0].night);
  const greeting = `Hi ${name}, hope ${unitPhrase(currentUnitName)} is treating you well tonight.`;
  const signoff = "The Zenfulcove Team";
  const ignore = "No need to reply if you're heading out as planned.";
  const link = (o) => optionUrls[o.key] || offerUrl;

  const same = options.find((o) => o.type === "same");
  const other = options.find((o) => o.type === "other");

  const priceLine = (o) =>
    o.price < o.basePrice ? `${money(o.price)} instead of ${money(o.basePrice)}` : `${money(o.price)} for the night`;
  const taxNote = (options[0].taxLines || []).length
    ? `Hotel tax is ${options[0].taxLines.map((t) => `${t.percent}% ${t.label.replace(/ hotel tax$/i, "").replace(/^Texas state$/i, "state")}`).join(" + ")}, on the room only.`
    : "";
  const block = (title, o) =>
    [title, ...priceBreakdownLines(o).map((l) => `  ${l}`), `  Add this night: ${link(o)}`].join("\n");

  // Links always end their line (no punctuation after a URL, so it stays tappable).
  let smsBody;
  let lodgifyBody;
  if (same && !other) {
    const why = same.price < same.basePrice ? "We can do it for" : "It's";
    const core = `If you're not ready to leave ${day}, the house is open ${day} night and we'd love to have you stay. ${why} ${priceLine(same)} with no cleaning fee (${cents(same.total)} total with hotel tax).`;
    smsBody = `${greeting} ${core}\nAdd the night: ${link(same)}\n${ignore}\n${signoff}`;
    lodgifyBody = `${greeting} If you're not ready to leave ${day}, the house is open ${day} night and we'd love to have you stay.\n\n${block(`Stay in ${unitPhrase(same.unitName)}:`, same)}\n\n${ignore}\n${signoff}`;
  } else {
    const lines = [];
    if (same) {
      lines.push({
        text: `Stay right where you are: ${priceLine(same)}, no cleaning fee. ${cents(same.total)} with tax:`,
        title: "Stay right where you are:",
        option: same,
      });
    }
    if (other) {
      const pitch = other.pitch ? `, ${other.pitch}` : "";
      lines.push({
        text: `Try ${unitPhrase(other.unitName)}${pitch}. Move in right after checkout: ${money(other.price)}, no cleaning fee. ${cents(other.total)} with tax:`,
        title: `Try ${unitPhrase(other.unitName)}${pitch}. Move in right after checkout:`,
        option: other,
      });
    }
    const intro = `If you'd like one more night, ${lines.length > 1 ? "a couple of options are" : "there's an option"} open ${day}:`;
    smsBody = `${greeting} ${intro}\n${lines.map((l) => `• ${l.text} ${link(l.option)}`).join("\n")}\n${taxNote} ${ignore}\n${signoff}`;
    lodgifyBody = `${greeting} ${intro}\n\n${lines.map((l) => block(l.title, l.option)).join("\n\n")}\n\n${ignore}\n${signoff}`;
  }

  return {
    subject: `Stay one more night?`,
    sms: smsBody,
    lodgify: lodgifyBody,
  };
}

/** Resolve a reply text ("stay", "Rose!", "yes") to one of the offer's options. */
export function optionForReply(offer, body) {
  const word = clean(body).toUpperCase().replace(/[^A-Z]/g, "");
  if (!word) return null;
  const options = Array.isArray(offer?.options) ? offer.options : [];
  const exact = options.find((o) => o.replyWord === word);
  if (exact) return exact;
  // "YES" means the only option, or the same-unit option when there are two.
  if (["YES", "Y", "YEP", "SURE", "OK", "OKAY"].includes(word)) {
    return options.length === 1 ? options[0] : options.find((o) => o.type === "same") || null;
  }
  return null;
}

export function isOfferNightPast(offer, todayIso) {
  return !offer?.night || offer.night < todayIso;
}

export { DAY_MS };
