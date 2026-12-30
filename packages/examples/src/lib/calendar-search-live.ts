import { searchCalendars, type SearchResult } from "./calendar-search";
import type { Outcome } from "./bookable-service";
import { dtPublic } from "./deltat";
import { publicRegistry } from "./public-registry";
import { createRateLimiter } from "./rate-limit";

// The one search both the page and the MCP tool run, over the live calendars.

const HOUR_MS = 3_600_000;
/** Someone moving the filters around stays far below this; a script reading every calendar's free time does not. */
const perCaller = createRateLimiter({ limit: 240, windowMs: HOUR_MS });
/** Addresses can be forged, so visitors also share one budget. Signed-in people are not charged to it. */
const allVisitors = createRateLimiter({ limit: 10_000, windowMs: HOUR_MS });

export type Searcher = { readonly principalId: string } | { readonly address: string };

function mayAsk(who: Searcher): boolean {
  if ("principalId" in who) return perCaller.check(who.principalId).allowed;
  return perCaller.check(who.address).allowed && allVisitors.check("all").allowed;
}

export async function searchAs(who: Searcher, input: unknown): Promise<Outcome<SearchResult>> {
  if (!mayAsk(who)) return { ok: false, error: "That was a lot of searching. Try again in a while." };
  return searchCalendars({ dt: dtPublic, registry: publicRegistry, now: Date.now }, input);
}
