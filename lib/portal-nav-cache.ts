import { revalidateTag } from "next/cache";

// The guest portal layout (stay.zenfulcove.com) reads the portal navigation
// settings from Redis and the published form list from Supabase. Both change
// rarely, so the layout caches them under this tag instead of making two
// network round trips on every guest page view (Ahrefs flagged the portal
// home and /book at ~1.1 s time to first byte).
export const PORTAL_NAV_CACHE_TAG = "customer-portal-nav";

// Safety net: even without an explicit invalidation, cached nav data is
// refreshed at least this often.
export const PORTAL_NAV_REVALIDATE_SECONDS = 300;

// Call after anything that can change the portal navigation (config saves,
// form create/update/archive/delete). Never throws: it may run outside a
// request (scripts, tests), where Next has no cache to invalidate.
export function invalidatePortalNavCache() {
  try {
    revalidateTag(PORTAL_NAV_CACHE_TAG, { expire: 0 });
  } catch {
    // No Next request context; nothing to invalidate.
  }
}
