/**
 * "Anywhere in the site": the Place choice for an item that has no fixed place inside its site.
 * Forms send this value as the place; the database keeps it as items.whole_site with no place_id,
 * so it stays distinct from a place that was never recorded.
 */
export const WHOLE_SITE = "site";
export const WHOLE_SITE_LABEL = "Anywhere in the site";

/** Where an item is kept, in words: its permanent place, then the spot in it. Never "no location" while either is known. */
export const locationLabel = (item: { placePath?: string | null; place?: { path: string } | null; wholeSite?: boolean; location?: string | null }) =>
  [item.placePath || item.place?.path || (item.wholeSite ? WHOLE_SITE_LABEL : ""), item.location].filter(Boolean).join(" · ") || "Location not recorded";

/** The place choice an item has now: a place's id, WHOLE_SITE, or null when not recorded. */
export const placeChoice = (placeId: string | null, wholeSite: boolean): string | null => placeId ?? (wholeSite ? WHOLE_SITE : null);

/** What to store for a choice: the place's id, and whether it is anywhere in the site. */
export const storedPlace = (choice: string | null) => ({ placeId: choice === WHOLE_SITE ? null : choice, wholeSite: choice === WHOLE_SITE });
