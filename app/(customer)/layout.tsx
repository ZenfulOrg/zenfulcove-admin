import { unstable_cache } from "next/cache";
import LayoutShell from "@/components/customer/LayoutShell";
import { getConfig } from "@/lib/kv";
import { listPublishedLocalFormsForNav } from "@/lib/local-forms";
import {
  PORTAL_NAV_CACHE_TAG,
  PORTAL_NAV_REVALIDATE_SECONDS,
} from "@/lib/portal-nav-cache";
import { hasSupabaseAdminEnv } from "@/lib/supabaseEnv";

type PublishedFormNavItem = {
  href: string;
  label: string;
};

type CustomerPortalNavigation = {
  rentals: boolean;
  messages?: boolean;
  availability: boolean;
  packages?: boolean;
  spa?: boolean;
  timing?: boolean;
  forms: boolean;
  terms: boolean;
};

const DEFAULT_CUSTOMER_PORTAL_NAVIGATION: CustomerPortalNavigation = {
  rentals: true,
  messages: false,
  availability: true,
  packages: true,
  spa: false,
  timing: true,
  forms: true,
  terms: true,
};

async function getPublishedFormNavItems(): Promise<PublishedFormNavItem[]> {
  if (!hasSupabaseAdminEnv()) return [];

  try {
    const forms = await listPublishedLocalFormsForNav();
    return forms.map((form: { slug: string; name: string }) => ({
      href: `/forms/${form.slug}`,
      label: form.name,
    }));
  } catch (err) {
    console.error(err);
    return [];
  }
}

async function getCustomerPortalNavigation(): Promise<CustomerPortalNavigation> {
  try {
    const config = await getConfig();
    return {
      ...DEFAULT_CUSTOMER_PORTAL_NAVIGATION,
      ...(config?.customerPortal?.navigation || {}),
    };
  } catch (err) {
    console.error(err);
    return DEFAULT_CUSTOMER_PORTAL_NAVIGATION;
  }
}

// Cached so guest pages don't wait on Redis and Supabase on every view.
// Saves invalidate PORTAL_NAV_CACHE_TAG (see lib/portal-nav-cache.ts).
const getCachedPublishedFormNavItems = unstable_cache(
  getPublishedFormNavItems,
  ["customer-portal-published-forms"],
  { tags: [PORTAL_NAV_CACHE_TAG], revalidate: PORTAL_NAV_REVALIDATE_SECONDS }
);

const getCachedCustomerPortalNavigation = unstable_cache(
  getCustomerPortalNavigation,
  ["customer-portal-navigation"],
  { tags: [PORTAL_NAV_CACHE_TAG], revalidate: PORTAL_NAV_REVALIDATE_SECONDS }
);

export default async function CustomerLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const [publishedForms, navigation] = await Promise.all([
    getCachedPublishedFormNavItems(),
    getCachedCustomerPortalNavigation(),
  ]);
  return (
    <LayoutShell publishedForms={publishedForms} navigation={navigation}>
      {children}
    </LayoutShell>
  );
}
