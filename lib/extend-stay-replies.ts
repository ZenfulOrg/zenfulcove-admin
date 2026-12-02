// Extend-stay offers: SMS replies ("STAY", "ROSE", "yes") from a guest who got
// an offer by text. A matching reply starts Stripe Checkout and texts back the
// payment link. Anything else falls through to the normal SMS inbox.

import { getExtendStayOffer, getExtendStayPhoneOffer } from "@/lib/kv";
import { optionForReply } from "@/lib/extend-stay";
import { createExtendStayCheckout, isOfferAcceptable } from "@/lib/extend-stay-checkout";
import { sendSms } from "@/lib/twilio";

export async function handleExtendStayReply({ from, body }: { from: string; body: string }) {
  const offerId = await getExtendStayPhoneOffer(from);
  if (!offerId) return { handled: false };
  const offer = await getExtendStayOffer(offerId);
  if (!offer || !isOfferAcceptable(offer)) return { handled: false };

  const option = optionForReply(offer, body);
  if (!option) return { handled: false };

  const result = await createExtendStayCheckout(offer.id, option.key);
  const reply = result.ok
    ? `Wonderful! Here's the secure link to add ${option.unitName} for ${option.type === "same" ? "the extra night" : "the night"} ($${option.price} + tax): ${result.url}\nThe Zenfulcove Team`
    : `${result.reason} We're sorry about that!\nThe Zenfulcove Team`;
  await sendSms({ to: from, body: reply });
  return { handled: true, ok: result.ok };
}
