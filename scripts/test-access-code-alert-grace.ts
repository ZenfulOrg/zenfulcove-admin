// npx tsx scripts/test-access-code-alert-grace.ts
import assert from "node:assert/strict";
import {
  ACCESS_CODE_NOT_READY_GRACE_MS,
  accessCodeNotReadyDecision,
  bookingIdFromLog,
  isAccessCodeNotReadyError,
} from "../lib/access-code-alert-grace";

const notReady =
  "My Stay retry result for booking 24397062: Failed booking 24397062: access code lookup failed (Jervis reservation 4eab7451-1611-e1e5-1b5f did not return a pincode after 7 checks.)";
assert.equal(isAccessCodeNotReadyError(notReady), true);
assert.equal(isAccessCodeNotReadyError("Failed to load Jervis retry rows: timeout"), false);
assert.equal(bookingIdFromLog({ action: notReady }), "24397062");
assert.equal(bookingIdFromLog({ bookingId: "123", action: notReady }), "123");

const now = Date.parse("2026-12-01T17:20:00Z");
const missing = (iso: string) => ({ status: "pending", raw_source: { jervisPincodeFirstMissingAt: iso } });

// Code already posted to the guest: never alert.
assert.equal(accessCodeNotReadyDecision({ status: "sent", sent_at: "2026-12-01T17:12:00Z" }, now), "delivered");
// First miss 10 minutes ago: still waiting.
assert.equal(accessCodeNotReadyDecision(missing("2026-12-01T17:10:00Z"), now), "waiting");
// First miss more than 15 minutes ago and still no code: alert.
assert.equal(accessCodeNotReadyDecision(missing("2026-12-01T17:04:00Z"), now), "alert");
assert.equal(ACCESS_CODE_NOT_READY_GRACE_MS, 15 * 60 * 1000);
// No marker (older rows) or no row: keep alerting as before.
assert.equal(accessCodeNotReadyDecision({ status: "failed", raw_source: {} }, now), "alert");
assert.equal(accessCodeNotReadyDecision(null, now), "alert");
console.log("access-code alert grace tests passed");
