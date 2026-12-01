// Pure checks for firewood alerts: npx tsx scripts/test-firewood.ts
import assert from "node:assert/strict";
import { centralTimeMs } from "../lib/commerce";
import { bookingFirewoodItems, firewoodMessages, firewoodSendAtMs, firewoodStayEnded, isFirewoodItem } from "../lib/firewoodSchedule";
import { isUrgentText } from "../lib/maintenance.js";
const at = centralTimeMs;
const item = (title: string, sku: string, quantity = 1) => ({ product_id: "x", title, sku, quantity, unit_amount_cents: 0, amount_cents: 0, image_url: null });
const wood2 = item("Wood 2 Day Package", "wood-2-day-package-32", 2);
assert.equal(isFirewoodItem(wood2), true);
assert.equal(isFirewoodItem(item("Romance Package", "romance-package-150")), false);
// bought days ahead -> 9 AM check-in day, including across the DST change
assert.equal(firewoodSendAtMs("2026-12-10", at("2026-12-05", 14)), at("2026-12-10", 9));
assert.equal(firewoodSendAtMs("2027-03-14", at("2027-03-10", 14)), at("2027-03-14", 9));
// same day after 9, and in-stay -> now
assert.equal(firewoodSendAtMs("2026-12-10", at("2026-12-10", 13)), at("2026-12-10", 13));
assert.equal(firewoodSendAtMs("2026-12-10", at("2026-12-11", 18)), at("2026-12-11", 18));
// quiet hours -> 8 AM
assert.equal(firewoodSendAtMs("2026-12-10", at("2026-12-11", 23)), at("2026-12-12", 8));
assert.equal(firewoodSendAtMs("2026-12-10", at("2026-12-11", 3)), at("2026-12-11", 8));
assert.equal(firewoodStayEnded("2026-12-12", at("2026-12-12", 10)), false);
assert.equal(firewoodStayEnded("2026-12-12", at("2026-12-12", 11)), true);
const m = firewoodMessages([wood2, item("Romance Package", "romance-package-150")], "2026-12-10", at("2026-12-10", 9));
assert.match(m.summaryEs, /2 x Paquete de leña para 2 noches/);
assert.match(m.summaryEs, /3:00 PM/);
assert.doesNotMatch(m.summary, /Romance/);
assert.equal(isUrgentText(m.summary), false);
assert.match(firewoodMessages([wood2], "2026-12-10", at("2026-12-11", 9)).summaryEs, /ya empezó/);
const booked = bookingFirewoodItems({ quote: { addon_items: [{ type: "AddOn", amount: 150, description: "Birthday Package" }, { type: "AddOn", amount: 32, description: "Wood 2 Day Package" }] } });
assert.deepEqual(booked.map((i) => [i.title, i.quantity]), [["Wood 2 Day Package", 1]]);
assert.equal(bookingFirewoodItems(null, "Guest asked about firewood prices").length, 0);
assert.equal(bookingFirewoodItems(null, "- Wood Bundle · Quantity: 1").length, 1);
assert.match(firewoodMessages(booked, "2026-12-10", at("2026-12-10", 9), "Jane Doe").summaryEs, /leña para Jane: 1 x Paquete de leña para 2 noches/);
assert.equal(firewoodMessages(booked, "2026-12-10", at("2026-12-10", 9), "Jane Doe").summaryEs.includes("Doe"), false);
console.log("firewood checks passed");
