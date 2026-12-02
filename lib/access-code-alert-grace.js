// Jervis often needs a minute or more to generate a pincode for a reservation
// we just created. The release code only polls for ~23 seconds, so the first
// attempt regularly "fails" and a retry a few minutes later succeeds. Those
// early misses should not email the owner. Alert only when a guest still has
// no code after the grace period.

export const ACCESS_CODE_NOT_READY_GRACE_MS = 15 * 60 * 1000;

const NOT_READY_PATTERN = /did not return a pincode/i;

export function isAccessCodeNotReadyError(text) {
  return NOT_READY_PATTERN.test(String(text || ""));
}

export function bookingIdFromLog(log = {}) {
  const direct = String(log?.bookingId || "").trim();
  if (direct) return direct;
  const match = String(log?.action || "").match(/booking (\d{5,})/i);
  return match ? match[1] : "";
}

/**
 * Decide whether a "pincode not ready" failure should alert.
 * @param {Record<string, any> | null} release access_code_releases row
 * @param {number} now epoch ms
 * @returns {"alert" | "delivered" | "waiting"}
 */
export function accessCodeNotReadyDecision(release, now = Date.now()) {
  if (release?.sent_at || release?.status === "sent") return "delivered";
  const firstMissing = Date.parse(
    String(release?.raw_source?.jervisPincodeFirstMissingAt || "")
  );
  // No marker (row from before this change, or lookup failed): keep alerting.
  if (!Number.isFinite(firstMissing)) return "alert";
  return now - firstMissing < ACCESS_CODE_NOT_READY_GRACE_MS ? "waiting" : "alert";
}
