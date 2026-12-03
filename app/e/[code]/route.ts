import { NextResponse } from "next/server";
import { getExtendStayShortLink } from "@/lib/kv";
import { createExtendStayCheckout } from "@/lib/extend-stay-checkout";
import { getAppBaseUrl } from "@/lib/stripe";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Link-preview fetchers (iMessage, WhatsApp, Slack, social) must never open a
// checkout on the guest's behalf; they get a plain preview card instead.
const PREVIEW_BOT = /facebookexternalhit|facebot|twitterbot|slackbot|whatsapp|telegrambot|discordbot|linkedinbot|skypeuripreview|googlebot|bingbot|applebot|embedly|preview/i;

function previewCard() {
  return new NextResponse(
    `<!doctype html><html><head><meta charset="utf-8"><title>One more night at Zenfulcove</title>
<meta property="og:title" content="One more night at Zenfulcove">
<meta property="og:description" content="Add the night: secure checkout, no cleaning fee.">
<meta name="robots" content="noindex"></head><body></body></html>`,
    { status: 200, headers: { "Content-Type": "text/html; charset=utf-8" } }
  );
}

/** One-tap offer link from the text: straight to this option's Stripe checkout. */
export async function GET(request: Request, { params }: { params: Promise<{ code: string }> }) {
  if (PREVIEW_BOT.test(request.headers.get("user-agent") || "")) return previewCard();

  const { code } = await params;
  const link = (await getExtendStayShortLink(code)) as { offerId?: string; option?: string } | null;
  const base = getAppBaseUrl();
  if (!link?.offerId || !link.option) {
    return NextResponse.redirect(`${base}/extend/expired`, 303);
  }
  const page = `${base}/extend/${link.offerId}`;
  try {
    const result = await createExtendStayCheckout(link.offerId, link.option);
    if (result.ok) return NextResponse.redirect(result.url, 303);
    return NextResponse.redirect(`${page}?error=${encodeURIComponent(result.reason)}`, 303);
  } catch (err) {
    console.error("[extend-stay] one-tap checkout failed:", err);
    return NextResponse.redirect(
      `${page}?error=${encodeURIComponent("Something went wrong. Please text us and we'll sort it out.")}`,
      303
    );
  }
}

export async function HEAD() {
  return new NextResponse(null, { status: 200 });
}
