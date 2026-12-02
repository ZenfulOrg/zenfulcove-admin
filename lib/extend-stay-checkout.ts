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
  weekdayName,
} from "@/lib/extend-stay";
import { todayCentralIso } from "@/lib/extend-stay-runner";
import { sendPlainEmail } from "@/lib/sendgrid";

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
};

type Offer = {
  id: string;
  bookingId: string;
  propertyId: string;
  unitName: string;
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
  const taxPercent = Number(config?.extendStayOffers?.taxPercent) || 0;
  const mode = getExtendStayStripeMode();
  const stripe = createStripeClient(mode);
  const base = getAppBaseUrl();
  const roomCents = Math.round(option.price * 100);
  const taxCents = Math.round(roomCents * taxPercent) / 100;

  const lineItems: LineItem[] = [
    {
      quantity: 1,
      price_data: {
        currency: "usd",
        unit_amount: roomCents,
        product_data: {
          name: `Extra night: ${option.unitName}`,
          description: `${nightLabel(option.night)}, check out ${nightLabel(option.checkout)} at 11 AM`,
        },
      },
    },
  ];
  if (taxCents > 0) {
    lineItems.push({
      quantity: 1,
      price_data: {
        currency: "usd",
        unit_amount: Math.round(taxCents),
        product_data: { name: `Hotel taxes (${taxPercent}%)` },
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

  if (!(await isOptionStillOpen(offer, option))) {
    let refundId: string | null = null;
    try {
      const stripe = createStripeClient(session.livemode ? "live" : "test");
      if (intent) refundId = (await stripe.refunds.create({ payment_intent: intent })).id;
    } catch (err) {
      console.error(`[extend-stay] refund failed for ${offerId}:`, err);
    }
    await saveExtendStayOffer({
      ...offer,
      status: "refunded_unavailable",
      accepted: { option: option.key, sessionId: session.id, paymentIntent: intent, amount, refundId },
    });
    await sendBookingMessage(offer.bookingId, {
      subject: "About your extra night",
      message: `Hi ${offer.guest?.firstName || "there"}, we're so sorry: ${weekdayName(option.night)} night was booked by another guest just before your payment went through, so we've refunded you in full${refundId ? "" : " (our team is processing it now)"}. Thank you for wanting to stay longer!\nThe Zenfulcove Team`,
    }).catch((err: Error) => console.error("[extend-stay] guest refund message failed:", err));
    await alertTeam(`[Extend stay] Refunded: ${option.unitName} ${option.night} was taken`, [
      `Booking ${offer.bookingId} (${offer.guest?.name || ""}) paid $${amount} but ${option.unitName} was no longer open on ${option.night}.`,
      refundId ? `Refunded automatically (${refundId}).` : "AUTOMATIC REFUND FAILED — refund in Stripe now.",
    ]).catch(() => {});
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
  });

  const moving = option.type === "other";
  const note = [
    `[Extend stay ${offer.id}] Guest paid $${amount.toFixed(2)} (Stripe ${intent || session.id}) for an extra night:`,
    `${option.unitName}, ${option.night} → check out ${option.checkout}. Room $${option.price} + tax.`,
    moving ? "MOVE: guest switches units after checkout." : "SAME UNIT: no turnover on the original checkout day.",
  ].join("\n");
  await appendBookingNote(offer.bookingId, note, { marker: `[Extend stay ${offer.id}]` }).catch((err: Error) =>
    console.error("[extend-stay] booking note failed:", err)
  );

  await sendBookingMessage(offer.bookingId, {
    subject: "Your extra night is booked",
    message: moving
      ? `Hi ${offer.guest?.firstName || "there"}, you're all set for ${weekdayName(option.night)} night in ${option.unitName}! Check out of ${offer.unitName} as usual and we'll send your door code for ${option.unitName} before you move over. Checkout from ${option.unitName} is ${nightLabel(option.checkout)} at 11 AM.\nThe Zenfulcove Team`
      : `Hi ${offer.guest?.firstName || "there"}, you're all set: ${offer.unitName} is yours through ${weekdayName(option.night)} night. We'll keep your door code working, and checkout is now ${nightLabel(option.checkout)} at 11 AM.\nThe Zenfulcove Team`,
  }).catch((err: Error) => console.error("[extend-stay] guest confirmation failed:", err));

  await alertTeam(
    `[Extend stay] ACTION: add ${option.unitName} ${option.night} in Lodgify`,
    [
      `${offer.guest?.name || "A guest"} (booking ${offer.bookingId}) paid $${amount.toFixed(2)} for ${option.unitName}, night of ${option.night} (check out ${option.checkout}).`,
      "",
      "Please do now, before the night can be booked by someone else:",
      moving
        ? `1. In Lodgify, block/add a 1-night booking for ${option.unitName} on ${option.night} for this guest (paid via Stripe, don't charge again).`
        : `1. In Lodgify, change booking ${offer.bookingId}'s checkout to ${option.checkout} (or add a 1-night booking on ${option.night}), paid via Stripe.`,
      moving
        ? `2. Make sure the guest has a door code for ${option.unitName} from 11 AM on ${option.night}.`
        : `2. Extend the guest's door code to ${option.checkout} 11 AM so it doesn't expire at the original checkout.`,
      moving ? `3. Cleaners: ${offer.unitName} turns over as planned; ${option.unitName} is already clean.` : `3. Cleaners: skip the ${offer.unitName} turnover on ${option.night}.`,
      "",
      `Offer: ${getAppBaseUrl()}/admin/extend-stay`,
    ]
  ).catch((err: Error) => console.error("[extend-stay] team alert failed:", err));
}

/** Stripe webhook: checkout expired or failed — the offer can be accepted again. */
export async function releaseExtendStayCheckout(session: Stripe.Checkout.Session) {
  const offerId = session.metadata?.offerId || session.client_reference_id || "";
  const offer = (await getExtendStayOffer(offerId)) as Offer | null;
  if (!offer || offer.status !== "checkout_started") return;
  await saveExtendStayOffer({ ...offer, status: "sent" });
}
