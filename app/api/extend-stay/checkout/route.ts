import { NextResponse } from "next/server";
import { createExtendStayCheckout } from "@/lib/extend-stay-checkout";
import { getAppBaseUrl } from "@/lib/stripe";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Guest picked an option on /extend/[offerId]: send them to Stripe Checkout. */
export async function POST(request: Request) {
  const form = await request.formData();
  const offerId = String(form.get("offerId") || "").trim();
  const option = String(form.get("option") || "").trim();
  const back = `${getAppBaseUrl()}/extend/${encodeURIComponent(offerId)}`;
  if (!/^[a-f0-9]{32}$/.test(offerId) || !option) {
    return NextResponse.redirect(back, 303);
  }
  try {
    const result = await createExtendStayCheckout(offerId, option);
    if (result.ok) return NextResponse.redirect(result.url, 303);
    return NextResponse.redirect(`${back}?error=${encodeURIComponent(result.reason)}`, 303);
  } catch (err) {
    console.error("[extend-stay] checkout failed:", err);
    return NextResponse.redirect(`${back}?error=${encodeURIComponent("Something went wrong. Please text us and we'll sort it out.")}`, 303);
  }
}
