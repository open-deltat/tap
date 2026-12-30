import { MAX_RESULTS, SLOTS_PER_RESULT, SearchInput, windowsIn, type SearchQuery } from "./calendar-search";
import { kmBetween } from "./geo-grid";
import { kindMatches } from "./listings";
import type { Copy, NetworkListing } from "./network-listing";
import type { ServerState } from "./network-copies";
import { sliceIntoSlots, type Slot } from "./slots";

// Search over the copies of other servers' listings. The free times are as old as the copy, and the
// place is booked at its owner's server, which has the last word on the time and the price.

/** So that nobody fills the page: a website is a name somebody pays for, a listing is not. */
export const MAX_PER_WEBSITE = 5;

export interface HitElsewhere {
  readonly listing: Omit<NetworkListing, "free">;
  readonly km: number;
  /** The server's own words for itself. */
  readonly serverName: string;
  /** Host names, for people. */
  readonly server: string;
  readonly website: string;
  /** Where an assistant can book it, if the server lets them. */
  readonly assistantsAt: string | null;
  /** Built here from the server's checked address, never taken from the listing. */
  readonly bookingLink: string;
  readonly slots: readonly Slot[];
  readonly moreSlots: number;
}

const hostOf = (address: string) => new URL(address).host;

/** The owner's page compares this price with its own (components/booking/seen-elsewhere.tsx). */
export const bookingLinkOf = ({ address, id, priceCents, currency }: NetworkListing, day: string | null): string =>
  `${address}/b/${id}?${new URLSearchParams({ ...(day && { day }), seen: `${priceCents ?? 0}${currency}` })}`;

function hit(state: ServerState, { listing }: Copy, km: number, query: SearchQuery, now: number): HitElsewhere[] {
  const windows = windowsIn(listing.timezone, query, now);
  const spans = listing.free.map(([start, end]) => ({ start, end }));
  const slots = sliceIntoSlots(spans, listing.slotMinutes * 60_000, now)
    .filter((slot) => windows.some((w) => slot.start >= w.start && slot.end <= w.end))
    .sort((a, b) => a.start - b.start);
  const [first] = slots;
  if (!first) return [];
  const { free: _free, ...rest } = listing;
  const day = new Intl.DateTimeFormat("en-CA", { timeZone: listing.timezone }).format(first.start);
  return [
    {
      listing: rest,
      km,
      serverName: state.name ?? hostOf(state.address),
      server: hostOf(state.address),
      website: hostOf(listing.website),
      assistantsAt: state.assistants ? `${state.address}/mcp` : null,
      bookingLink: bookingLinkOf(listing, day),
      slots: slots.slice(0, SLOTS_PER_RESULT),
      moreSlots: Math.max(0, slots.length - SLOTS_PER_RESULT),
    },
  ];
}

export function searchElsewhere(states: readonly ServerState[], input: unknown, now: number): HitElsewhere[] {
  const parsed = SearchInput.safeParse(input);
  if (!parsed.success) return [];
  const query = parsed.data;
  const { kind, maxPriceCents, people } = query;
  const near = states
    .flatMap((state) => state.shown.map((copy) => ({ state, copy, km: kmBetween(query, copy.listing) })))
    .filter(
      ({ copy: { listing }, km }) =>
        km <= query.km &&
        listing.expires > now &&
        (kind === null || kindMatches(listing.kind, kind)) &&
        (maxPriceCents === null || (listing.priceCents ?? 0) <= maxPriceCents) &&
        (people === null || listing.people === null || listing.people >= people)
    )
    .sort((a, b) => a.km - b.km);

  const hits: HitElsewhere[] = [];
  const from = new Map<string, number>();
  for (const { state, copy, km } of near) {
    if (hits.length >= MAX_RESULTS) break;
    const already = from.get(copy.listing.website) ?? 0;
    if (already >= MAX_PER_WEBSITE) continue;
    const found = hit(state, copy, km, query, now);
    if (found.length > 0) from.set(copy.listing.website, already + 1);
    hits.push(...found);
  }
  return hits;
}
