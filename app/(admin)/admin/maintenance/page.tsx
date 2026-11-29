import AdminRouteShell from "@/components/AdminRouteShell";
import MaintenanceManager from "./MaintenanceManager";

export const dynamic = "force-dynamic";

export default function MaintenancePage() {
  return (
    <AdminRouteShell activeCategory="maintenance" activeTitle="Maintenance">
      <header className="rounded-2xl border border-[var(--color-border)] bg-white p-5 shadow-sm">
        <p className="text-xs font-semibold uppercase tracking-[0.24em] text-[var(--color-accent)]">
          Operations
        </p>
        <h1 className="mt-2 font-serif text-3xl font-medium leading-tight tracking-tight md:text-4xl">
          Maintenance Dispatch
        </h1>
        <p className="mt-2 max-w-2xl text-sm leading-relaxed text-[var(--color-ink-muted)]">
          When a guest reports a maintenance problem, HostBuddy sends it here. The maintenance worker gets a
          Spanish message and replies <strong>VOY</strong> when he&rsquo;s on it and <strong>LISTO</strong> when
          it&rsquo;s fixed. Everyone in &ldquo;Notify&rdquo; gets a text at each step, plus a reminder and an alert if
          nobody confirms.
        </p>
      </header>
      <MaintenanceManager />
    </AdminRouteShell>
  );
}
