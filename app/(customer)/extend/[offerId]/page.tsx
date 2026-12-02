import { getExtendStayOffer } from "@/lib/kv";
import { isOfferAcceptable } from "@/lib/extend-stay-checkout";
import { weekdayName } from "@/lib/extend-stay";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "One More Night · Zenfulcove Glamping",
  robots: { index: false, follow: false },
};

type Option = {
  key: string;
  type: "same" | "other";
  unitName: string;
  night: string;
  checkout: string;
  price: number;
  basePrice: number;
  tax: number;
  taxLines?: Array<{ label: string; percent: number; amount: number }>;
  total: number;
  pitch?: string;
};

function usd(n: number) {
  return `$${(Math.round((Number(n) || 0) * 100) / 100).toFixed(2)}`;
}

function dateLabel(iso: string) {
  return new Intl.DateTimeFormat("en-US", { weekday: "long", month: "long", day: "numeric", timeZone: "UTC" }).format(
    new Date(`${iso}T12:00:00Z`)
  );
}

function Card({ children }: { children: React.ReactNode }) {
  return (
    <div className="mx-auto w-full max-w-xl px-4 py-10">
      <div className="rounded-2xl border border-[var(--color-border)] bg-white p-6 shadow-sm">{children}</div>
    </div>
  );
}

export default async function ExtendStayPage({
  params,
  searchParams,
}: {
  params: Promise<{ offerId: string }>;
  searchParams: Promise<{ paid?: string; error?: string }>;
}) {
  const { offerId } = await params;
  const { paid = "", error = "" } = await searchParams;
  const offer = await getExtendStayOffer(offerId);

  if (!offer) {
    return (
      <Card>
        <h1 className="font-serif text-2xl">This link has expired</h1>
        <p className="mt-2 text-sm text-[var(--color-ink-muted)]">Text us if you&rsquo;d like to stay longer and we&rsquo;ll see what&rsquo;s open.</p>
      </Card>
    );
  }

  const firstName = offer.guest?.firstName || "there";

  if (paid || offer.status === "paid") {
    const accepted = offer.options.find((o: Option) => o.key === (offer.accepted?.option || offer.checkout?.option));
    return (
      <Card>
        <p className="text-xs font-semibold uppercase tracking-[0.24em] text-[var(--color-accent)]">You&rsquo;re all set</p>
        <h1 className="mt-2 font-serif text-3xl">Enjoy one more night, {firstName}</h1>
        {accepted && (
          <p className="mt-3 text-sm leading-relaxed text-[var(--color-ink-muted)]">
            {accepted.unitName} on {dateLabel(accepted.night)}. Checkout is {dateLabel(accepted.checkout)} at 11 AM. We&rsquo;ll
            message you with anything you need for the night.
          </p>
        )}
      </Card>
    );
  }

  if (!isOfferAcceptable(offer)) {
    return (
      <Card>
        <h1 className="font-serif text-2xl">This offer is no longer available</h1>
        <p className="mt-2 text-sm text-[var(--color-ink-muted)]">
          The night may have been booked, or the date has passed. Text us if you&rsquo;d like to stay longer and we&rsquo;ll see
          what&rsquo;s open.
        </p>
      </Card>
    );
  }

  const options: Option[] = offer.options || [];
  const day = options[0] ? weekdayName(options[0].night) : "";

  return (
    <Card>
      <p className="text-xs font-semibold uppercase tracking-[0.24em] text-[var(--color-accent)]">One more night</p>
      <h1 className="mt-2 font-serif text-3xl leading-tight">Stay through {day} night, {firstName}?</h1>
      <p className="mt-2 text-sm leading-relaxed text-[var(--color-ink-muted)]">
        This price is just for guests already staying with us. There’s no cleaning fee; hotel tax is on the room only.
      </p>
      {error && <p className="mt-4 rounded-lg bg-red-50 p-3 text-sm text-red-800">{error}</p>}
      <div className="mt-6 space-y-4">
        {options.map((option) => (
          <form
            key={option.key}
            action="/api/extend-stay/checkout"
            method="post"
            className="rounded-xl border border-[var(--color-border)] p-4"
          >
            <input type="hidden" name="offerId" value={offer.id} />
            <input type="hidden" name="option" value={option.key} />
            <p className="font-medium">
              {option.type === "same" ? `Stay in ${option.unitName}` : `Try ${option.unitName}`}
            </p>
            <p className="mt-1 text-sm text-[var(--color-ink-muted)]">
              {option.type === "same"
                ? `No packing up: keep your home base through ${dateLabel(option.night)}.`
                : `${option.pitch ? `${option.pitch[0].toUpperCase()}${option.pitch.slice(1)}. ` : ""}Move in right after your checkout.`}{" "}
              Checkout {dateLabel(option.checkout)} at 11 AM.
            </p>
            <dl className="mt-3 space-y-1 text-sm">
              <div className="flex justify-between gap-3">
                <dt>Room, {dateLabel(option.night).split(",")[0]} night</dt>
                <dd>
                  {option.price < option.basePrice && (
                    <span className="mr-2 text-[var(--color-ink-muted)] line-through">{usd(option.basePrice)}</span>
                  )}
                  {usd(option.price)}
                </dd>
              </div>
              <div className="flex justify-between gap-3">
                <dt>Cleaning fee</dt>
                <dd>None</dd>
              </div>
              {(option.taxLines?.length ? option.taxLines : [{ label: "Hotel tax", percent: 0, amount: option.tax }]).map(
                (t) => (
                  <div key={t.label} className="flex justify-between gap-3 text-[var(--color-ink-muted)]">
                    <dt>
                      {t.label}
                      {t.percent ? ` (${t.percent}%)` : ""}
                    </dt>
                    <dd>{usd(t.amount)}</dd>
                  </div>
                )
              )}
              <div className="flex justify-between gap-3 border-t border-[var(--color-border)] pt-1 font-semibold">
                <dt>Total</dt>
                <dd>{usd(option.total)}</dd>
              </div>
            </dl>
            <div className="mt-3 flex justify-end">
              <button
                type="submit"
                className="rounded-full bg-[var(--color-accent)] px-5 py-2 text-sm font-semibold text-white hover:opacity-90"
              >
                Add this night
              </button>
            </div>
          </form>
        ))}
      </div>
      <p className="mt-6 text-xs text-[var(--color-ink-muted)]">Heading out as planned? No need to do anything.</p>
    </Card>
  );
}
