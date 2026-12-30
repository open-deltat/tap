import { MAX_RESULTS, SLOTS_PER_RESULT, SearchInput, windowsIn, type SearchQuery } from "./calendar-search";
import { kmBetween } from "./geo-grid";
import { kindMatches } from "./listings";
import type { Copy, NetworkListing } from "./network-listing";
import type { ServerState } from "./network-copies";
import { sliceIntoSlots, type Slot } from "./slots";

// Search over the copies of other servers' listings. The free times are as old as the copy, and the
// place is booked at its owner's server, which has the last word on the time and the price.

/**
 * So that nobody fills the page. By owner, because one person can have any number of listings and of
 * websites; and by server, because a server can make up any number of owners.
 */
export const MAX_PER_OWNER = 5;
export const MAX_PER_SERVER = 10;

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
  readonly slots: readonly SlotElsewhere[];
  readonly moreSlots: number;
  /** All of them, as in SearchHit. */
  readonly times: readonly Slot[];
}

export interface SlotElsewhere extends Slot {
  /** The largest party there is room for, perhaps at several tables. Null where people pick no table or seat. */
  readonly people: number | null;
}

const hostOf = (address: string) => new URL(address).host;

/** The owner's page compares this price with its own (components/booking/seen-elsewhere.tsx). */
export const bookingLinkOf = ({ address, id, priceCents, currency }: NetworkListing, day: string | null, people: number | null): string =>
  `${address}/b/${id}?${new URLSearchParams({ ...(day && { day }), ...(people !== null && { people: String(people) }), seen: `${priceCents ?? 0}${currency}` })}`;

function hit(state: ServerState, { listing }: Copy, km: number, windows: readonly Slot[], asked: number | null, now: number): HitElsewhere[] {
  const slots = listing.free
    .filter(([start, end, people]) => (asked ?? 0) <= (people ?? Infinity) && windows.some((w) => start < w.end && end > w.start))
    .flatMap(([start, end, people]) => sliceIntoSlots([{ start, end }], listing.slotMinutes * 60_000, now).map((slot): SlotElsewhere => ({ ...slot, people })))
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
      bookingLink: bookingLinkOf(listing, day, first.people === null ? null : asked),
      slots: slots.slice(0, SLOTS_PER_RESULT),
      moreSlots: Math.max(0, slots.length - SLOTS_PER_RESULT),
      times: slots.map(({ start, end }) => ({ start, end })),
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
        (maxPriceCents === null || (listing.priceCents ?? 0) <= maxPriceCents)
    )
    .sort((a, b) => a.km - b.km);

  const hits: HitElsewhere[] = [];
  const from = new Map<string, number>();
  const windowsOf = new Map<string, readonly Slot[]>();
  for (const { state, copy, km } of near) {
    if (hits.length >= MAX_RESULTS) break;
    const owner = `${state.address} ${copy.listing.owner}`;
    const [byOwner, byServer] = [from.get(owner) ?? 0, from.get(state.address) ?? 0];
    if (byOwner >= MAX_PER_OWNER || byServer >= MAX_PER_SERVER) continue;
    const zone = copy.listing.timezone;
    const windows = windowsOf.get(zone) ?? windowsIn(zone, query, now);
    windowsOf.set(zone, windows);
    const found = hit(state, copy, km, windows, people, now);
    if (found.length === 0) continue;
    from.set(owner, byOwner + 1).set(state.address, byServer + 1);
    hits.push(...found);
  }
  return hits;
}
