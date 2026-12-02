import { getConfig } from "@/lib/kv";
import { sendPlainEmail } from "@/lib/sendgrid";
import { getAccessCodeRelease } from "@/lib/access-code-releases";
import {
  accessCodeNotReadyDecision,
  bookingIdFromLog,
  isAccessCodeNotReadyError,
} from "@/lib/access-code-alert-grace";

function clean(value) {
  return String(value || "").trim();
}

// Drop "Jervis pincode not ready yet" failures while the guest is still inside
// the grace period or already has the code; keep every other failure.
async function withoutAccessCodeNotReadyNoise(logs = []) {
  const cache = new Map();
  const kept = [];
  for (const log of logs) {
    if (log?.status !== "failed" || !isAccessCodeNotReadyError(log?.action)) {
      kept.push(log);
      continue;
    }
    const bookingId = bookingIdFromLog(log);
    if (!bookingId) {
      kept.push(log);
      continue;
    }
    let release = null;
    try {
      if (!cache.has(bookingId)) cache.set(bookingId, await getAccessCodeRelease(bookingId));
      release = cache.get(bookingId);
    } catch {
      kept.push(log);
      continue;
    }
    if (accessCodeNotReadyDecision(release) === "alert") kept.push(log);
  }
  return kept;
}

function failureLines(logs = []) {
  return logs
    .filter((log) => log?.status === "failed")
    .slice(0, 20)
    .map((log, index) => {
      const parts = [
        `${index + 1}. ${clean(log.automation) || "Automation"}`,
        clean(log.property) && clean(log.property) !== "—"
          ? `Property: ${clean(log.property)}`
          : "",
        clean(log.bookingId) ? `Booking: ${clean(log.bookingId)}` : "",
        clean(log.action),
      ].filter(Boolean);
      return parts.join(" | ");
    });
}

/**
 * @param {{
 *   config?: Record<string, any>;
 *   title?: string;
 *   logs?: Array<Record<string, any>>;
 *   context?: Record<string, any>;
 * }} options
 */
export async function notifyAutomationFailure({
  config,
  title = "Zenfulcove automation failure",
  logs = [],
  context = {},
} = {}) {
  const automationConfig = config || (await getConfig());
  const notif = automationConfig?.messageNotifications || {};
  const recipients = Array.isArray(notif.recipients)
    ? notif.recipients.map(clean).filter(Boolean)
    : [];
  const from = {
    email: clean(automationConfig?.sendgrid?.fromEmail),
    name: clean(automationConfig?.sendgrid?.fromName) || "Zenfulcove Glamping",
  };
  const hadFailures = failureLines(logs).length > 0;
  logs = await withoutAccessCodeNotReadyNoise(logs);
  const failedLines = failureLines(logs);

  if (hadFailures && failedLines.length === 0) {
    return {
      sent: false,
      skipped: true,
      recipients: recipients.length,
      reason: "access-code-still-within-grace-or-delivered",
    };
  }

  if (notif.enabled === false || recipients.length === 0 || !from.email || failedLines.length === 0) {
    return {
      sent: false,
      skipped: true,
      recipients: recipients.length,
      reason:
        notif.enabled === false
          ? "notifications-disabled"
          : !from.email
            ? "missing-from-email"
            : failedLines.length === 0
              ? "no-failed-logs"
              : "missing-recipients",
    };
  }

  const subject = `[Zenfulcove Glamping] ${title}`;
  const contextLines = Object.entries(context || {})
    .map(([key, value]) => [clean(key), clean(value)])
    .filter(([key, value]) => key && value)
    .map(([key, value]) => `${key}: ${value}`);
  const text = [
    title,
    "",
    ...contextLines,
    ...(contextLines.length ? [""] : []),
    "Failed item(s):",
    ...failedLines,
    "",
    logs.length > failedLines.length
      ? `Showing first ${failedLines.length} failed item(s).`
      : "",
    "Check the admin automation logs for the full run details.",
  ]
    .filter((line) => line !== "")
    .join("\n");

  await Promise.all(
    recipients.map((to) => sendPlainEmail({ to, subject, text, from }))
  );

  return {
    sent: true,
    recipients: recipients.length,
  };
}
