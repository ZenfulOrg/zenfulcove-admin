// Extend-stay offers: results summary and a plain pricing recommendation.
// Pure functions (used by the weekly email and the admin page).
//
// Owner's rule (2026-12-02): "we would rather make some money than no money".
// So when guests aren't taking the offer, the recommendation is to lower the
// price; when they take it readily, hold or nudge it up.

const DELIVERED = new Set(["sent", "checkout_started", "paid", "unavailable", "refunded_unavailable"]);

export const REPORT_THRESHOLDS = {
  minOffers: 10, // don't recommend a change on fewer delivered offers of a type
  lowTakeRate: 0.1, // below this, lower the price
  highTakeRate: 0.35, // above this, consider raising it
  stepPercent: 10, // suggested size of a change
};

function emptyType() {
  return { offered: 0, yes: 0, revenue: 0 };
}

/**
 * @param {object[]} offers  stored offers
 * @param {{ since?: string }} [opts]  ISO timestamp; only offers created on/after it
 */
export function summarizeOffers(offers = [], { since } = {}) {
  const list = offers.filter((o) => o && (!since || String(o.createdAt || "") >= since));
  const summary = {
    stays: list.length,
    delivered: 0,
    holdout: 0,
    noOpenNight: 0,
    paid: 0,
    revenue: 0,
    lostToRace: 0,
    same: emptyType(),
    move: emptyType(),
  };
  for (const offer of list) {
    if (offer.status === "holdout") summary.holdout += 1;
    if (offer.status === "no_options") summary.noOpenNight += 1;
    if (!DELIVERED.has(offer.status)) continue;
    summary.delivered += 1;
    if (offer.status === "unavailable" || offer.status === "refunded_unavailable") summary.lostToRace += 1;
    const accepted = offer.status === "paid" ? offer.accepted?.option : null;
    const amount = offer.status === "paid" ? Number(offer.accepted?.amount) || 0 : 0;
    if (offer.status === "paid") {
      summary.paid += 1;
      summary.revenue += amount;
    }
    for (const option of offer.options || []) {
      const bucket = option.type === "same" ? summary.same : summary.move;
      bucket.offered += 1;
      if (accepted && accepted === option.key) {
        bucket.yes += 1;
        bucket.revenue += amount;
      }
    }
  }
  summary.revenue = Math.round(summary.revenue * 100) / 100;
  summary.same.revenue = Math.round(summary.same.revenue * 100) / 100;
  summary.move.revenue = Math.round(summary.move.revenue * 100) / 100;
  return summary;
}

function rate(bucket) {
  return bucket.offered ? bucket.yes / bucket.offered : 0;
}

/** One recommendation per offer type, in plain words. */
export function pricingRecommendations(summary, settings = {}, thresholds = REPORT_THRESHOLDS) {
  const out = [];
  const step = thresholds.stepPercent;
  const floors = Object.values(settings.units || {})
    .map((u) => `${String(u.name || "").replace(/^The /, "")} $${u.floorPrice ?? u.minNightly} → $${Math.round((u.floorPrice ?? u.minNightly) * (1 - step / 100))}`)
    .join(", ");

  const judge = (label, bucket, lowerAction, raiseAction) => {
    const r = rate(bucket);
    const pct = Math.round(r * 100);
    if (bucket.offered < thresholds.minOffers) {
      out.push({ type: label, action: "wait", text: `${label}: ${bucket.offered} offered so far, ${bucket.yes} yes. Too early to change the price (need ${thresholds.minOffers}).` });
    } else if (r < thresholds.lowTakeRate) {
      out.push({ type: label, action: "lower", text: `${label}: only ${pct}% said yes (${bucket.yes} of ${bucket.offered}). Lower the price: ${lowerAction}. A filled night at a lower price still beats an empty one.` });
    } else if (r > thresholds.highTakeRate) {
      out.push({ type: label, action: "raise", text: `${label}: ${pct}% said yes (${bucket.yes} of ${bucket.offered}). Guests take it readily, so try a little more: ${raiseAction}.` });
    } else {
      out.push({ type: label, action: "hold", text: `${label}: ${pct}% said yes (${bucket.yes} of ${bucket.offered}). Price is working; hold.` });
    }
  };

  const sameDiscount = Number(settings.sameUnit?.discountPercent) || 0;
  judge(
    "Stay in the same unit",
    summary.same,
    `raise the weeknight discount from ${sameDiscount}% to ${sameDiscount + step}% and lower the lowest offer prices about ${step}% (${floors})`,
    `lower the discount from ${sameDiscount}% to ${Math.max(0, sameDiscount - step / 2)}%`
  );
  const moveDiscount = Number(settings.otherUnit?.discountPercent) || 0;
  judge(
    "Move to a different unit",
    summary.move,
    `raise the move discount from ${moveDiscount}% to ${moveDiscount + step}% (it still never drops below the lowest offer price plus cleaning)`,
    `keep the move at full price`
  );
  return out;
}

export function formatReportEmail({ week, allTime, recommendations, settings }) {
  const money = (n) => `$${(Number(n) || 0).toFixed(2)}`;
  const pct = (b) => (b.offered ? `${Math.round((b.yes / b.offered) * 100)}%` : "—");
  const lines = [
    "Extend-stay offers: weekly results",
    "",
    `Status: ${settings.enabled ? (settings.mode === "live" ? "ON, sending to guests" : "ON, preview only (nothing sent)") : "OFF"}`,
    "",
    "Last 7 days",
    `  Offers sent: ${week.delivered}   Extra nights sold: ${week.paid}   Revenue: ${money(week.revenue)}`,
    `  Same unit: ${week.same.yes} of ${week.same.offered} said yes (${pct(week.same)})`,
    `  Move: ${week.move.yes} of ${week.move.offered} said yes (${pct(week.move)})`,
    `  No offer (holdout group): ${week.holdout}   No open night: ${week.noOpenNight}   Night taken before payment: ${week.lostToRace}`,
    "",
    "Since launch",
    `  Offers sent: ${allTime.delivered}   Extra nights sold: ${allTime.paid}   Revenue: ${money(allTime.revenue)}`,
    `  Same unit: ${allTime.same.yes} of ${allTime.same.offered} (${pct(allTime.same)})   Move: ${allTime.move.yes} of ${allTime.move.offered} (${pct(allTime.move)})`,
    "",
    "Pricing recommendation",
    ...recommendations.map((r) => `  • ${r.text}`),
    "",
    "Change prices any time at https://stay.zenfulcove.com/admin/extend-stay",
  ];
  return lines.join("\n");
}
