import AdminRouteShell from "@/components/AdminRouteShell";
import ExtendStayManager from "./ExtendStayManager";

export const dynamic = "force-dynamic";

export default function ExtendStayPage() {
  return (
    <AdminRouteShell activeCategory="extend-stay" activeTitle="Extend-Stay Offers" contentWidth="wide">
      <header className="rounded-2xl border border-[var(--color-border)] bg-white p-5 shadow-sm">
        <p className="text-xs font-semibold uppercase tracking-[0.24em] text-[var(--color-accent)]">Revenue</p>
        <h1 className="mt-2 font-serif text-3xl font-medium leading-tight tracking-tight md:text-4xl">
          Extend-Stay Offers
        </h1>
        <p className="mt-2 max-w-3xl text-sm leading-relaxed text-[var(--color-ink-muted)]">
          At 7 PM on their first night, guests who booked on zenfulcove.com get one private note: stay one more night in
          their unit (no turnover, bigger discount), or try a different unit that&rsquo;s already clean. Only nights that
          are open go out, Sun&ndash;Thu nights get the discount, and public prices never change. Airbnb and other
          channel guests never get it. In <strong>Preview</strong>, offers are built and listed here but nothing is sent.
        </p>
      </header>
      <ExtendStayManager />
    </AdminRouteShell>
  );
}
