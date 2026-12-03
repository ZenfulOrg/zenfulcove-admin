// Extend-stay offers: accepting an option (Stripe Checkout) and fulfilling it
// after payment. Payment never confirms a night that has since been booked:
// availability is checked before checkout and again when the payment lands,
// and an unavailable night is refunded automatically.

import type Stripe from "stripe";
import {
  APP_STRIPE_METADATA_MARKER,
  createStripeClient,
  getAppBaseUrl,
} from "@/lib/stripe";
import {
  claimCommerceFulfillment,
  getConfig,
  getExtendStayOffer,
  saveExtendStayOffer,
} from "@/lib/kv";
import {
  appendBookingNote,
  getAllBookingsInStayWindow,
  getAvailabilityPeriods,
  sendBookingMessage as sendBookingMessageJs,
} from "@/lib/lodgify";
import {
  addDaysIso,
  occupiedNightsByProperty,
  openNightsFromAvailability,
  priceBreakdownLines,
  taxRules,
  weekdayName,
} from "@/lib/extend-stay";
import { todayCentralIso } from "@/lib/extend-stay-runner";
import { sendPlainEmail } from "@/lib/sendgrid";
import { fulfillExtendStay } from "@/lib/extend-stay-fulfill";
import { sendSms } from "@/lib/twilio";

type StripeMode = "test" | "live";
type SessionParams = NonNullable<Parameters<Stripe["checkout"]["sessions"]["create"]>[0]>;
type LineItem = NonNullable<SessionParams["line_items"]>[number];

const sendBookingMessage = sendBookingMessageJs as unknown as (
  bookingId: string,
  options: { subject: string; message: string }
) => Promise<unknown>;

type OfferOption = {
  key: string;
  type: "same" | "other";
  propertyId: string;
  unitName: string;
  night: string;
  checkout: string;
  price: number;
  basePrice: number;
  tax: number;
  total: number;
  replyWord: string;
  roomTypeId?: number;
};

type Offer = {
  id: string;
  bookingId: string;
  propertyId: string;
  unitName: string;
  arrival?: string;
  people?: number;
  night: string;
  status: string;
  guest: { firstName?: string; name?: string; email?: string; phone?: string };
  options: OfferOption[];
  accepted?: Record<string, unknown>;
  [key: string]: unknown;
};

export function getExtendStayStripeMode(): StripeMode {
  const mode = String(process.env.EXTEND_STAY_STRIPE_MODE || "test").trim().toLowerCase();
  return mode === "live" ? "live" : "test";
}

/** Offers that can still be accepted: sent to the guest, night not yet passed. */
export function isOfferAcceptable(offer: Offer | null, today = todayCentralIso()) {
  if (!offer) return false;
  if (!["sent", "checkout_started"].includes(offer.status)) return false;
  return Boolean(offer.night) && offer.night >= today;
}

/** True when the option's night (and, for a move, the night before) is still free. */
export async function isOptionStillOpen(offer: Offer, option: OfferOption) {
  const nightsNeeded =
    option.type === "other" ? [addDaysIso(option.night, -1), option.night] : [option.night];
  const start = nightsNeeded[0];
  const end = option.night;
  const [availability, bookings] = await Promise.all([
    getAvailabilityPeriods(option.propertyId, start, end),
    getAllBookingsInStayWindow(start, addDaysIso(end, 1), { includeExternal: true }),
  ]);
  const open = openNightsFromAvailability(availability, start, end);
  const occupied = occupiedNightsByProperty(bookings).get(String(option.propertyId)) || new Set();
  return nightsNeeded.every((night) => open.has(night) && !occupied.has(night));
}

function nightLabel(night: string) {
  const date = new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  }).format(new Date(`${night}T12:00:00Z`));
  return `${weekdayName(night)} ${date}`;
}

export async function createExtendStayCheckout(offerId: string, optionKey: string) {
  const offer = (await getExtendStayOffer(offerId)) as Offer | null;
  if (!offer || !isOfferAcceptable(offer)) {
    return { ok: false as const, reason: "This offer is no longer available." };
  }
  const option = offer.options.find((o) => o.key === optionKey);
  if (!option) return { ok: false as const, reason: "That option isn't part of this offer." };

  if (!(await isOptionStillOpen(offer, option))) {
    await saveExtendStayOffer({ ...offer, status: "unavailable", unavailableAt: new Date().toISOString() });
    return { ok: false as const, reason: "Sorry, that night was just booked." };
  }

  const config = await getConfig();
  // Use the tax lines the guest was shown on the offer (fallback: current settings).
  const taxLines: Array<{ label: string; percent: number; amount: number }> =
    Array.isArray((option as { taxLines?: unknown }).taxLines)
      ? (option as unknown as { taxLines: Array<{ label: string; percent: number; amount: number }> }).taxLines
      : taxRules(config?.extendStayOffers).map((t: { label: string; percent: number }) => ({ ...t, amount: Math.round(option.price * t.percent) / 100 }));
  const mode = getExtendStayStripeMode();
  const stripe = createStripeClient(mode);
  const base = getAppBaseUrl();
  const roomCents = Math.round(option.price * 100);

  const lineItems: LineItem[] = [
    {
      quantity: 1,
      price_data: {
        currency: "usd",
        unit_amount: roomCents,
        product_data: {
          name: `Extra night: ${option.unitName}`,
          description: `${nightLabel(option.night)}, check out ${nightLabel(option.checkout)} at 11 AM. No cleaning fee.`,
        },
      },
    },
  ];
  for (const line of taxLines) {
    const amountCents = Math.round(Number(line.amount) * 100);
    if (amountCents <= 0) continue;
    lineItems.push({
      quantity: 1,
      price_data: {
        currency: "usd",
        unit_amount: amountCents,
        product_data: { name: `${line.label} (${line.percent}%)`, description: "On the room only" },
      },
    });
  }

  const session = await stripe.checkout.sessions.create({
    mode: "payment",
    line_items: lineItems,
    customer_email: offer.guest?.email || undefined,
    client_reference_id: offer.id,
    expires_at: Math.floor(Date.now() / 1000) + 60 * 60,
    success_url: `${base}/extend/${offer.id}?paid=1`,
    cancel_url: `${base}/extend/${offer.id}`,
    metadata: {
      app: APP_STRIPE_METADATA_MARKER,
      kind: "extend_stay",
      offerId: offer.id,
      option: option.key,
      bookingId: String(offer.bookingId),
    },
    payment_intent_data: {
      description: `Extend stay ${offer.bookingId}: ${option.unitName} ${option.night}`,
      metadata: { kind: "extend_stay", offerId: offer.id, option: option.key },
    },
  });

  await saveExtendStayOffer({
    ...offer,
    status: "checkout_started",
    checkout: {
      option: option.key,
      sessionId: session.id,
      mode,
      startedAt: new Date().toISOString(),
    },
  });

  return { ok: true as const, url: session.url as string, option };
}

function paymentIntentId(session: Stripe.Checkout.Session) {
  const pi = session.payment_intent;
  return typeof pi === "string" ? pi : pi?.id ?? null;
}

async function alertTeam(subject: string, lines: string[]) {
  const config = await getConfig();
  const recipients: string[] = (config?.messageNotifications?.recipients || [])
    .map((r: unknown) => String(r || "").trim())
    .filter(Boolean);
  const from = { email: config?.sendgrid?.fromEmail, name: config?.sendgrid?.fromName };
  if (!recipients.length || !from.email) {
    console.warn("[extend-stay] no team recipients for alert:", subject);
    return;
  }
  await Promise.all(
    recipients.map((to) => sendPlainEmail({ to, subject, text: lines.join("\n"), from }))
  );
}

/** Stripe webhook: a guest paid for an extra night. */
export async function confirmExtendStayPayment(session: Stripe.Checkout.Session) {
  const offerId = session.metadata?.offerId || session.client_reference_id || "";
  const optionKey = session.metadata?.option || "";
  if (!offerId || session.payment_status !== "paid") return;

  const offer = (await getExtendStayOffer(offerId)) as Offer | null;
  if (!offer) return;
  if (["paid", "refunded_unavailable"].includes(offer.status)) return; // already handled
  const option = offer.options.find((o) => o.key === optionKey);
  if (!option) return;

  const intent = paymentIntentId(session);
  const amount = (session.amount_total || 0) / 100;
  const paymentRef = intent || session.id;

  // Webhook retries and async success can both arrive: only one run fulfils.
  if (!(await claimCommerceFulfillment(`extend-stay:${offerId}`, 300))) return;

  const refundAndApologize = async (status: string, reason: string) => {
    let refundId: string | null = null;
    try {
      const stripe = createStripeClient(session.livemode ? "live" : "test");
      if (intent) refundId = (await stripe.refunds.create({ payment_intent: intent })).id;
    } catch (err) {
      console.error(`[extend-stay] refund failed for ${offerId}:`, err);
    }
    await saveExtendStayOffer({
      ...offer,
      status,
      accepted: { option: option.key, sessionId: session.id, paymentIntent: intent, amount, refundId, reason },
    });
    await sendBookingMessage(offer.bookingId, {
      subject: "About your extra night",
      message: `Hi ${offer.guest?.firstName || "there"}, we're so sorry: we couldn't hold ${weekdayName(option.night)} night for you after all, so we've refunded you in full${refundId ? "" : " (it's on its way)"}. Thank you for wanting to stay longer!\nThe Zenfulcove Team`,
    }).catch((err: Error) => console.error("[extend-stay] guest refund message failed:", err));
    await alertTeam(`[Extend stay] Refunded: ${option.unitName} ${option.night}`, [
      `Booking ${offer.bookingId} (${offer.guest?.name || ""}) paid $${amount.toFixed(2)} for ${option.unitName} on ${option.night}, but: ${reason}`,
      refundId ? `Refunded automatically (${refundId}). No action needed.` : "AUTOMATIC REFUND FAILED: refund this payment in Stripe.",
    ]).catch(() => {});
  };

  if (!(await isOptionStillOpen(offer, option))) {
    await refundAndApologize("refunded_unavailable", "the night was booked by someone else first.");
    return;
  }

  let fulfilment: Awaited<ReturnType<typeof fulfillExtendStay>>;
  try {
    fulfilment = await fulfillExtendStay({ offer, option, amountPaid: amount, paymentRef });
  } catch (err) {
    console.error(`[extend-stay] Lodgify booking failed for ${offerId}:`, err);
    await refundAndApologize(
      "refunded_unavailable",
      `Lodgify would not create the booking (${err instanceof Error ? err.message : String(err)}).`
    );
    return;
  }

  await saveExtendStayOffer({
    ...offer,
    status: "paid",
    accepted: {
      option: option.key,
      type: option.type,
      unitName: option.unitName,
      night: option.night,
      price: option.price,
      amount,
      sessionId: session.id,
      paymentIntent: intent,
      livemode: session.livemode,
      paidAt: new Date().toISOString(),
    },
    fulfilment,
  });

  const moving = option.type === "other";
  await appendBookingNote(
    offer.bookingId,
    `[Extend stay ${offer.id}] Guest bought an extra night: ${option.unitName}, ${option.night} (check out ${option.checkout}), $${amount.toFixed(2)} via Stripe. ${fulfilment.extendedOriginal ? `Checkout moved to ${option.checkout}.` : `Lodgify booking ${fulfilment.extensionBookingId}.`}${moving ? "" : ` Same guest stays on: no turnover on ${option.night}.`}`,
    { marker: `[Extend stay ${offer.id}]` }
  ).catch((err: Error) => console.error("[extend-stay] booking note failed:", err));

  await sendBookingMessage(offer.bookingId, {
    subject: "Your extra night is booked",
    message: moving
      ? `Hi ${offer.guest?.firstName || "there"}, you're all set for ${weekdayName(option.night)} night in ${option.unitName}! Check out of ${offer.unitName} as usual and head over any time after 11 AM. Your door code and full check-in details for ${option.unitName} are in a separate message. There are no new forms to fill out. Checkout from ${option.unitName} is ${nightLabel(option.checkout)} at 11 AM.\n\nWhat you paid:\n${priceBreakdownLines(option as never).map((l) => `  ${l}`).join("\n")}\nThe Zenfulcove Team`
      : `Hi ${offer.guest?.firstName || "there"}, you're all set: ${offer.unitName} is yours through ${weekdayName(option.night)} night. Your door code keeps working, and checkout is now ${nightLabel(option.checkout)} at 11 AM.\n\nWhat you paid:\n${priceBreakdownLines(option as never).map((l) => `  ${l}`).join("\n")}\nThe Zenfulcove Team`,
  }).catch((err: Error) => console.error("[extend-stay] guest confirmation failed:", err));

  // Guests who said yes by text get the confirmation by text too.
  const smsChannel = (offer.channels as { sms?: { sentAt?: string } } | undefined)?.sms;
  if (smsChannel?.sentAt && offer.guest?.phone) {
    await sendSms({
      to: offer.guest.phone,
      body: moving
        ? `You're all set for ${weekdayName(option.night)} night in ${option.unitName}! Check out of ${offer.unitName} as usual and head over any time after 11 AM. Your door code and check-in details are in your email. Checkout is ${nightLabel(option.checkout)} at 11 AM.\nThe Zenfulcove Team`
        : `You're all set: ${offer.unitName} is yours through ${weekdayName(option.night)} night. Your door code keeps working, and checkout is now ${nightLabel(option.checkout)} at 11 AM. Receipt is in your email.\nThe Zenfulcove Team`,
    }).catch((err: Error) => console.error("[extend-stay] confirmation text failed:", err));
  }

  if (fulfilment.needsTeam) {
    await alertTeam(`[Extend stay] Needs a hand: ${option.unitName} ${option.night}`, [
      `${offer.guest?.name || "A guest"} (booking ${offer.bookingId}) paid $${amount.toFixed(2)} for ${option.unitName}, night of ${option.night}.`,
      `Lodgify booking ${fulfilment.extensionBookingId} was created (status: ${fulfilment.lodgifyStatus}).`,
      fulfilment.doorCode.ok
        ? "Door code: done."
        : `Door code NOT done automatically: ${fulfilment.doorCode.detail}. Please give the guest a working code through ${option.checkout} 11 AM.`,
      `Offer: ${getAppBaseUrl()}/admin/extend-stay`,
    ]).catch(() => {});
  } else {
    await alertTeam(`[Extend stay] Sold: ${option.unitName} ${option.night} ($${amount.toFixed(2)})`, [
      `${offer.guest?.name || "A guest"} added ${option.unitName} on ${option.night}. Everything was done automatically:`,
      fulfilment.extendedOriginal
        ? `- Lodgify: booking ${fulfilment.extensionBookingId} now checks out ${option.checkout} (one continuous stay on the calendar)`
        : `- Lodgify booking ${fulfilment.extensionBookingId} (Booked)${moving ? "" : ", labeled STAY-OVER, NO CLEAN"}`,
      `- Door code: ${fulfilment.doorCode.detail}`,
      moving
        ? `- ${option.unitName} was empty the night before, so it's already clean.`
        : `- Same guest staying on: no turnover on ${option.night}.`,
      "No action needed.",
    ]).catch(() => {});
  }
}

/** Stripe webhook: checkout expired or failed — the offer can be accepted again. */
export async function releaseExtendStayCheckout(session: Stripe.Checkout.Session) {
  const offerId = session.metadata?.offerId || session.client_reference_id || "";
  const offer = (await getExtendStayOffer(offerId)) as Offer | null;
  if (!offer || offer.status !== "checkout_started") return;
  await saveExtendStayOffer({ ...offer, status: "sent" });
}
