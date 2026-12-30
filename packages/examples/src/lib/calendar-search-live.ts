import { searchCalendars, type SearchResult } from "./calendar-search";
import type { Outcome } from "./bookable-service";
import { dtPublic } from "./deltat";
import { networkCopies } from "./network-live";
import { searchElsewhere, type HitElsewhere } from "./network-search";
import { publicRegistry } from "./public-registry";
import { createRateLimiter } from "./rate-limit";

// The one search both the page and the MCP tool run, over the live calendars.

const HOUR_MS = 3_600_000;
/** Someone moving the filters around stays far below this; a script reading every calendar's free time does not. */
const perCaller = createRateLimiter({ limit: 240, windowMs: HOUR_MS });
/** Addresses can be forged, so visitors also share one budget. Signed-in people are not charged to it. */
const allVisitors = createRateLimiter({ limit: 10_000, windowMs: HOUR_MS });

export type Searcher = { readonly principalId: string } | { readonly address: string };

export const TOO_MUCH = "That was a lot of searching. Try again in a while.";

export function mayAsk(who: Searcher): boolean {
  if ("principalId" in who) return perCaller.check(who.principalId).allowed;
  return perCaller.check(who.address).allowed && allVisitors.check("all").allowed;
}

/** This site's calendars, and what is known of other servers' (network-search.ts). */
export type SearchEverywhere = SearchResult & { readonly elsewhere: readonly HitElsewhere[] };

export const searchAs = async (who: Searcher, input: unknown): Promise<Outcome<SearchEverywhere>> =>
  mayAsk(who) ? searchEverywhere(input) : { ok: false, error: TOO_MUCH };

/** The search itself. Whoever calls it has asked mayAsk. */
export async function searchEverywhere(input: unknown): Promise<Outcome<SearchEverywhere>> {
  const here = await searchCalendars({ dt: dtPublic, registry: publicRegistry, now: Date.now }, input);
  return here.ok ? { ok: true, value: { ...here.value, elsewhere: searchElsewhere(networkCopies().states(), input, Date.now()) } } : here;
}
