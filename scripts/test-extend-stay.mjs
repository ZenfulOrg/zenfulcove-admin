// Unit checks for the extend-stay planner: node scripts/test-extend-stay.mjs
import assert from "node:assert/strict";
import {
  buildOfferMessages,
  isDirectWebsiteBooking,
  occupiedNightsByProperty,
  openNightsFromAvailability,
  optionForReply,
  planOffersForBooking,
  priceBreakdownLines,
  moveStatsFromOffers,
} from "../lib/extend-stay.js";
import { automationConfig } from "../config/automations.js";

const settings = automationConfig.extendStayOffers;
const FAIRY = "608952", ROSE = "608953", SKY = "608954", BIRD = "608955", DOODLE = "754651";

function booking(over = {}) {
  return {
    id: 1001, property_id: Number(FAIRY), arrival: "2027-01-22", departure: "2027-01-24", status: "Booked",
    source: "OH", source_text: "www.zenfulcove.com",
    guest: { name: "Maya Lopez", email: "m@example.com", phone: "5125550100" },
    rooms: [{ people: 2 }], ...over,
  };
}
const allOpen = () => new Map([FAIRY, ROSE, SKY, BIRD, DOODLE].map((id) => [id, new Set(["2027-01-23", "2027-01-24", "2027-01-25"])]));
const prices = { [FAIRY]: 287, [ROSE]: 195, [SKY]: 282, [BIRD]: 292, [DOODLE]: 160 };
const noCleaning = { ...settings, units: Object.fromEntries(Object.entries(settings.units).map(([id, u]) => [id, { ...u, cleaningCost: null }])) };
const ctx = (over = {}) => ({ settings: noCleaning, occupied: new Map(), openNights: allOpen(), basePrice: (id) => prices[id], ...over });

// Only website bookings.
assert.equal(isDirectWebsiteBooking(booking()), true);
assert.equal(isDirectWebsiteBooking(booking({ source: "AirbnbIntegration", source_text: "" })), false);
assert.equal(isDirectWebsiteBooking(booking({ source: "OH", source_text: "evil.com" })), false);
assert.equal(isDirectWebsiteBooking(booking({ source: "PublicApi", source_text: "zenfulcove-onsite" })), true);
assert.equal(planOffersForBooking(booking({ source: "BookingCom", source_text: "" }), ctx()).eligible, false);

// Sunday night (departure 2027-01-24): same unit 25% off, plus one move option.
let plan = planOffersForBooking(booking(), ctx());
assert.equal(plan.eligible, true);
assert.equal(plan.options[0].type, "same");
assert.equal(plan.options[0].price, 215); // 287*0.75=215, above Fairy private floor $190
assert.equal(plan.options[0].basePrice, 287);
const move = plan.options.find((o) => o.type === "other");
assert.ok(move, "has a move option");
assert.equal(move.discountPercent <= 10, true, "move capped at 10% without cleaning cost");
assert.equal(plan.options.length, 2);

// Group of 5 never sees a 3-person unit.
plan = planOffersForBooking(booking({ rooms: [{ people: 5 }] }), ctx());
for (const o of plan.options.filter((o) => o.type === "other")) {
  assert.ok(![ROSE, DOODLE].includes(o.propertyId), "too small unit offered");
}

// Move requires the other unit to be empty the night before.
const occupied = occupiedNightsByProperty([
  booking({ id: 2, property_id: Number(BIRD), arrival: "2027-01-22", departure: "2027-01-24", source: "AirbnbIntegration", source_text: "" }),
  booking({ id: 3, property_id: Number(SKY), arrival: "2027-01-23", departure: "2027-01-24", source: "AirbnbIntegration", source_text: "" }),
  booking({ id: 4, property_id: Number(ROSE), arrival: "2027-01-23", departure: "2027-01-24", source: "AirbnbIntegration", source_text: "" }),
]);
plan = planOffersForBooking(booking(), ctx({ occupied }));
assert.equal(plan.options.find((o) => o.type === "other")?.propertyId, DOODLE);

// Same unit taken → only the move.
plan = planOffersForBooking(booking(), ctx({ occupied: occupiedNightsByProperty([booking({ id: 9, arrival: "2027-01-24", departure: "2027-01-26", source: "AirbnbIntegration", source_text: "" })]) }));
assert.equal(plan.options.some((o) => o.type === "same"), false);
assert.equal(plan.options.length, 1);

// Unknown availability fails closed.
plan = planOffersForBooking(booking(), ctx({ openNights: new Map() }));
assert.equal(plan.eligible, false);

// Saturday night: full price only (no discount).
plan = planOffersForBooking(booking({ arrival: "2027-01-22", departure: "2027-01-23" }), ctx());
assert.equal(plan.options[0].price, plan.options[0].basePrice);

// Holiday blackout: full price.
plan = planOffersForBooking(booking({ arrival: "2026-12-27", departure: "2026-12-28" }), ctx({ openNights: new Map([[FAIRY, new Set(["2026-12-28"])]]) }));
assert.equal(plan.options[0].discountPercent, 0);

// Cleaning cost floors the move price.
const withCleaning = { ...settings, units: { ...settings.units, [DOODLE]: { ...settings.units[DOODLE], cleaningCost: 60 } }, otherUnit: { ...settings.otherUnit, discountPercent: 40 } };
// Shipped defaults: every move clears the private floor plus that unit's cleaning fee.
for (const o of planOffersForBooking(booking(), { ...ctx(), settings }).options.filter((o) => o.type === "other")) {
  const u = settings.units[o.propertyId];
  assert.ok(o.price >= Math.min(o.basePrice, u.floorPrice + u.cleaningCost), `move into ${u.name} below floor + cleaning`);
}
plan = planOffersForBooking(booking(), ctx({ settings: withCleaning, occupied }));
const doodle = plan.options.find((o) => o.propertyId === DOODLE);
assert.equal(doodle.price, 160, "floor 120 + cleaning 60 = 180 > public 160, so public price");

// Weeknight already at the public minimum still gets the private discount.
const atMin = planOffersForBooking(booking(), ctx({ basePrice: (id) => (id === FAIRY ? 250 : prices[id]) }));
assert.equal(atMin.options[0].price, 190, "250*0.75=188 → private floor $190");

// No token discounts: when the floor leaves under 5% off, the public price is used.
const tiny = planOffersForBooking(booking(), ctx({ settings: { ...settings, otherUnit: { ...settings.otherUnit, enabled: false } }, basePrice: () => 196 }));
assert.equal(tiny.options[0].price, 196, "190 floor on a 196 public price is <5% off, so full price");

// Never above public price.
for (const o of planOffersForBooking(booking(), ctx()).options) assert.ok(o.price <= o.basePrice);

// Availability parsing (both Lodgify shapes).
assert.deepEqual([...openNightsFromAvailability([{ periods: [{ start: "2027-01-23", end: "2027-01-24", available: 1 }, { start: "2027-01-25", end: "2027-01-25", available: 0 }] }], "2027-01-23", "2027-01-25")], ["2027-01-23", "2027-01-24"]);
assert.deepEqual([...openNightsFromAvailability([{ start_date: "2027-01-23", end_date: "2027-01-23", is_available: true }], "2027-01-23", "2027-01-24")], ["2027-01-23"]);
assert.equal(openNightsFromAvailability({ weird: true }, "2027-01-23", "2027-01-24").size, 0);

// Messages + replies.
plan = planOffersForBooking(booking(), ctx({ occupied }));
const urls = Object.fromEntries(plan.options.map((o) => [o.key, `https://stay.zenfulcove.com/e/${o.type === "same" ? "SAMEabc" : "MOVEabc"}`]));
const msgs = buildOfferMessages({ firstName: "Maya", currentUnitName: "The Fairy House", options: plan.options, offerUrl: "https://stay.zenfulcove.com/extend/abc", optionUrls: urls });
assert.match(msgs.sms, /hope the Fairy House is treating you well tonight/);
// One-tap link per option, each at the end of its own line (no trailing punctuation).
assert.match(msgs.sms, /Stay right where you are: \$215 instead of \$287, no cleaning fee\. \$242\.95 with tax: https:\/\/stay\.zenfulcove\.com\/e\/SAMEabc\n/);
assert.match(msgs.sms, /Try the Doodle House.*: https:\/\/stay\.zenfulcove\.com\/e\/MOVEabc\n/);
assert.match(msgs.lodgify, /Add this night: https:\/\/stay\.zenfulcove\.com\/e\/SAMEabc/);
assert.match(msgs.lodgify, /Add this night: https:\/\/stay\.zenfulcove\.com\/e\/MOVEabc/);
for (const line of msgs.sms.split("\n")) assert.doesNotMatch(line, /https:\S+[.,)]$/, "URL followed by punctuation");
assert.doesNotMatch(msgs.sms, /!{2}|DEAL|hurry/i);
const offer = { options: plan.options };
assert.equal(optionForReply(offer, "stay")?.type, "same");
assert.equal(optionForReply(offer, " Doodle! ")?.propertyId, DOODLE);
assert.equal(optionForReply(offer, "yes")?.type, "same");
assert.equal(optionForReply(offer, "what time is checkout?"), null);
const single = planOffersForBooking(booking(), ctx({ settings: { ...settings, otherUnit: { enabled: false } } }));
const singleMsgs = buildOfferMessages({ firstName: "Maya", currentUnitName: "The Fairy House", options: single.options, offerUrl: "u", optionUrls: { same: "https://stay.zenfulcove.com/e/SAMEabc" } });
assert.match(singleMsgs.sms, /\nAdd the night: https:\/\/stay\.zenfulcove\.com\/e\/SAMEabc\n/);
assert.match(singleMsgs.sms, /If you're not ready to leave Sunday, the house is open Sunday night/);
assert.match(singleMsgs.sms, /\$215 instead of \$287/);

// Tax breakdown: 6% state + 7% county on the room only, no cleaning fee line charged.
const tx = planOffersForBooking(booking(), ctx({ settings: { ...noCleaning, taxes: settings.taxes } })).options[0];
assert.deepEqual(tx.taxLines.map((t) => [t.label, t.percent]), [["Texas state hotel tax", 6], ["Bastrop County hotel tax", 7]]);
assert.equal(tx.taxLines[0].amount, 12.9); // 215 * 6%
assert.equal(tx.taxLines[1].amount, 15.05); // 215 * 7%
assert.equal(tx.total, 242.95);
assert.equal(tx.cleaningFee, 0);
const lines = priceBreakdownLines(tx);
assert.deepEqual(lines, [
  "Room, Sunday night: $215 (usually $287)",
  "Cleaning fee: none",
  "Texas state hotel tax (6%): $12.90",
  "Bastrop County hotel tax (7%): $15.05",
  "Total: $242.95",
]);
const txMsgs = buildOfferMessages({ firstName: "Maya", currentUnitName: "The Fairy House", options: [tx], offerUrl: "u" });
assert.match(txMsgs.sms, /with no cleaning fee \(\$242\.95 total with hotel tax\)/);
assert.match(txMsgs.lodgify, /Bastrop County hotel tax \(7%\): \$15\.05/);

// Fit-first move choice.
const roseCouple = booking({ property_id: Number(ROSE), rooms: [{ people: 2 }] });
let pick = planOffersForBooking(roseCouple, { ...ctx(), settings }).options.find((o) => o.type === "other");
assert.equal(pick.propertyId, DOODLE, "couple in the forest dome → lakefront tiny home, not the 8-bed Bird House");
assert.equal(pick.score.method, "rules");
assert.ok(pick.score.size === 3 && pick.score.setting === 2);
// Group of 5 in the Fairy House → Sky Castle (right size, signature), not Bird House.
pick = planOffersForBooking(booking({ rooms: [{ people: 5 }] }), { ...ctx(), settings }).options.find((o) => o.type === "other");
assert.equal(pick.propertyId, SKY);
// Bird House still offered when it's the only fit.
pick = planOffersForBooking(booking({ rooms: [{ people: 7 }] }), { ...ctx(), settings }).options.find((o) => o.type === "other");
assert.equal(pick.propertyId, BIRD);
// After enough results, real yes-rates × profit take over.
const learned = { [DOODLE]: { shown: 20, accepted: 0 }, [SKY]: { shown: 15, accepted: 9 } };
pick = planOffersForBooking(roseCouple, { ...ctx(), settings, moveStats: learned }).options.find((o) => o.type === "other");
assert.equal(pick.score.method, "learned");
assert.equal(pick.propertyId, SKY, "Sky Castle converts, Doodle never does");
// Stats from stored offers count only delivered offers.
const stats = moveStatsFromOffers([
  { status: "paid", accepted: { option: "other-754651" }, options: [{ type: "other", key: "other-754651", propertyId: DOODLE }] },
  { status: "sent", options: [{ type: "other", key: "other-754651", propertyId: DOODLE }] },
  { status: "preview", options: [{ type: "other", key: "other-754651", propertyId: DOODLE }] },
]);
assert.deepEqual(stats[DOODLE], { shown: 2, accepted: 1 });

// Weekly report + pricing recommendation.
const { summarizeOffers, pricingRecommendations, formatReportEmail } = await import("../lib/extend-stay-report.js");
const mk = (status, accepted, n = 1) => Array.from({ length: n }, () => ({
  status, createdAt: new Date().toISOString(),
  options: [{ type: "same", key: "same" }, { type: "other", key: "other-1" }],
  ...(accepted ? { accepted: { option: accepted, amount: 214.7 } } : {}),
}));
let sum = summarizeOffers([...mk("sent", null, 11), ...mk("paid", "same", 1), ...mk("holdout"), ...mk("preview")]);
assert.equal(sum.delivered, 12);
assert.equal(sum.same.offered, 12);
assert.equal(sum.same.yes, 1);
assert.equal(sum.revenue, 214.7);
assert.equal(sum.holdout, 1);
let recs = pricingRecommendations(sum, settings);
assert.equal(recs[0].action, "lower", "1 of 12 = 8% -> lower");
assert.match(recs[0].text, /Fairy House \$190 → \$171/);
assert.equal(recs[1].action, "lower");
sum = summarizeOffers([...mk("sent", null, 6), ...mk("paid", "same", 5)]);
assert.equal(pricingRecommendations(sum, settings)[0].action, "raise");
sum = summarizeOffers([...mk("sent", null, 3)]);
assert.equal(pricingRecommendations(sum, settings)[0].action, "wait");
const email = formatReportEmail({ week: sum, allTime: sum, recommendations: pricingRecommendations(sum, settings), settings: { ...settings, enabled: true, mode: "live" } });
assert.match(email, /ON, sending to guests/);

console.log("extend-stay planner: all checks passed");
console.log("\nSample Lodgify message (one option):\n" + txMsgs.lodgify);
console.log("\nSample text (two options):\n" + msgs.sms);
console.log("\nSample text (one option):\n" + singleMsgs.sms);
