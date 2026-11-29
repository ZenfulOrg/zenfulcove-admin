// Pure-function checks for maintenance dispatch: npx tsx scripts/test-maintenance.ts
import assert from "node:assert/strict";
import {
  isUrgentText,
  normalizePhoneLoose,
  parseHostBuddyPayload,
  parseWorkerReply,
  sanitizeMaintenanceConfig,
} from "../lib/maintenance.js";

// Worker replies
assert.deepEqual(parseWorkerReply("VOY"), { command: "ack", jobId: null });
assert.deepEqual(parseWorkerReply("voy!"), { command: "ack", jobId: null });
assert.deepEqual(parseWorkerReply("Ya voy 12"), { command: "ack", jobId: 12 });
assert.deepEqual(parseWorkerReply("listo"), { command: "done", jobId: null });
assert.deepEqual(parseWorkerReply("LISTO #7"), { command: "done", jobId: 7 });
assert.deepEqual(parseWorkerReply("Terminé"), { command: "done", jobId: null });
assert.equal(parseWorkerReply("¿Cuál cabaña?").command, null);
assert.equal(parseWorkerReply("no voy hoy").command, null);

// Phones
assert.equal(normalizePhoneLoose("whatsapp:+15125550123"), "+15125550123");
assert.equal(normalizePhoneLoose("(512) 555-0123"), "+15125550123");
assert.equal(normalizePhoneLoose("1 512 555 0123"), "+15125550123");

// Urgency
assert.equal(isUrgentText("The A/C is not working and it's 98 degrees"), true);
assert.equal(isUrgentText("There's no hot water"), true);
assert.equal(isUrgentText("Water leaking under the sink"), true);
assert.equal(isUrgentText("Guest locked out, code won't work"), true);
assert.equal(isUrgentText("Guest says the A/C is blowing warm air"), true);
assert.equal(isUrgentText("The air conditioner isn't cooling"), true);
assert.equal(isUrgentText("It's too hot inside the dome"), true);
assert.equal(isUrgentText("The heater is blowing cold air"), true);
assert.equal(isUrgentText("A lightbulb is out in the loft"), false);
assert.equal(isUrgentText("Can we get more towels?"), false);

// HostBuddy payload (shape unknown; check common field names)
const parsed = parseHostBuddyPayload({
  action_item: { id: "ai_123", title: "Hot water not working", category: "Maintenance", priority: "High" },
  property: { name: "The Sky Castle | 3 Beds 2 Baths" },
  guest: { name: "Maria Lopez" },
  reservation: { id: "R-9" },
});
assert.equal(parsed.property, "Sky Castle");
assert.equal(parsed.summary, "Hot water not working");
assert.equal(parsed.category, "Maintenance");
assert.equal(parsed.urgent, true);

// Config sanitizing
const cfg = sanitizeMaintenanceConfig({
  enabled: true,
  workers: [{ name: "Bartello", phone: "512 555 0123", channel: "whatsapp" }, { name: "", phone: "" }],
  notify: [{ name: "Mom", phone: "(512)555-0199", channel: "sms" }],
  ackMinutes: 0,
});
assert.equal(cfg.workers.length, 1);
assert.equal(cfg.workers[0].phone, "+15125550123");
assert.equal(cfg.notify[0].channel, "sms");
assert.equal(cfg.ackMinutes, 2);

console.log("maintenance tests passed");
