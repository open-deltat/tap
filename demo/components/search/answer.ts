import type { Metadata } from "next";
import { getSessionPrincipal } from "@open-deltat/examples/lib/auth-session";
import type { SearchHit } from "@open-deltat/examples/lib/calendar-search";
import { callerIp } from "@open-deltat/examples/lib/caller";
import { kindLabel } from "@open-deltat/examples/lib/listings";
import type { HitElsewhere } from "@open-deltat/examples/lib/network-search";
import { perZone } from "@open-deltat/examples/lib/per-zone";
import type { ExampleHit } from "@open-deltat/examples/lib/search-examples";
import type { PageSearch } from "@open-deltat/examples/lib/search-day";
import { exampleHours, searchForPage } from "@open-deltat/examples/lib/search-page-live";
import type { Slot } from "@open-deltat/examples/lib/slots";
import { dayKeyIn } from "@/components/booking/open-days";
import { formatPrice } from "@/components/booking/price";
import { minuteIn } from "@/components/search/clock";
import type { LookProps } from "@/components/search/result-parts";
import type { Row, RowDay } from "@/components/search/rows";
import { askFrom, readForm, type AddressParams, type SearchForm } from "@/components/search/search-request";

export const SEARCH_METADATA: Metadata = {
  title: "Search calendars",
  // Results are names and places other people wrote, so this page stays out of search engines for the
  // same reason the calendars' own pages do.
  robots: { index: false, follow: false },
};

export type Answer =
  | { readonly state: "refused"; readonly error: string }
  | { readonly state: "found"; readonly near: string; readonly rows: readonly Row[]; readonly farther: number; readonly now: number; readonly zone: string };

const dayFormat = perZone("en-GB", { weekday: "short", day: "numeric", month: "short" });
const clockFormat = perZone("en-GB", { hour: "2-digit", minute: "2-digit" });

function daysOf(times: readonly (Slot & { on?: string })[], timeZone: string): RowDay[] {
  return [...Map.groupBy(times, (t) => dayKeyIn(t.start, timeZone))].map(([key, those]) => ({
    key,
    label: dayFormat(timeZone).format(those[0]?.start),
    times: those.map(({ start, on }) => ({ at: start, minute: minuteIn(start, timeZone), ...(on !== undefined && { on }) })),
  }));
}

const priceOf = (cents: number | null, currency: string, differ: boolean) => `${differ ? "from " : ""}${cents ? formatPrice(cents, currency) : "no charge"}`;

export const rowHere = (hit: SearchHit, people: number | null): Row => ({
  key: hit.id,
  name: hit.name,
  place: hit.place,
  km: hit.km,
  kind: kindLabel(hit.kind),
  price: priceOf(hit.priceCents, hit.currency, hit.pricesDiffer),
  minutes: hit.slotMinutes,
  asks: hit.takesRequests ? "every" : hit.slots.some((s) => s.needsApproval) ? "soon" : "none",
  source: { kind: "here" },
  // A place opens on a time, for as many people as were asked for; a calendar on a day.
  page: hit.slots[0]?.spots ? { href: `/b/${hit.id}${people ? `?people=${people}` : ""}`, opens: "time" } : { href: `/b/${hit.id}`, opens: "day" },
  days: daysOf(hit.times, hit.timezone),
});

function rowElsewhere(hit: HitElsewhere): Row {
  const { listing } = hit;
  const page = new URL(hit.bookingLink);
  page.searchParams.delete("day");
  return {
    key: page.href,
    name: listing.name,
    place: listing.place,
    km: hit.km,
    kind: kindLabel(listing.kind),
    price: priceOf(listing.priceCents, listing.currency, listing.pricesDiffer),
    minutes: listing.slotMinutes,
    // What starts too soon to be booked at once is not in a listing (network-publish.ts).
    asks: listing.takesRequests ? "every" : "none",
    source: {
      kind: "elsewhere",
      website: hit.website,
      server: hit.server,
      asOf: clockFormat(listing.timezone).format(listing.signedAt),
    },
    page: { href: page.href, opens: "day" },
    days: daysOf(hit.times, listing.timezone),
  };
}

const rowExample = (hit: ExampleHit, timeZone: string): Row => ({
  key: hit.id,
  name: hit.name,
  place: null,
  km: null,
  kind: kindLabel(hit.kind),
  price: priceOf(hit.priceCents, hit.currency, hit.priceCents !== null),
  minutes: hit.slotMinutes,
  asks: "none",
  source: { kind: "example" },
  page: { href: `/demos/${hit.id}`, opens: "time" },
  days: daysOf(hit.times, timeZone),
});

/** Real places nearest first, or the examples where there are none. */
export const rowsOf = ({ real, examples }: PageSearch, people: number | null, timeZone: string): Row[] => [
  ...[...real.hits.map((hit) => rowHere(hit, people)), ...real.elsewhere.map(rowElsewhere)].sort((a, b) => (a.km ?? 0) - (b.km ?? 0)),
  ...examples.map((hit) => rowExample(hit, timeZone)),
];

/** All a look of the search needs. The answer is not waited for: the form is there first. */
export async function searchPage(page: string, searchParams: Promise<AddressParams>): Promise<LookProps> {
  const initial = readForm(await searchParams);
  const now = Date.now();
  return { page, initial, now, zone: serverZone(), open: exampleHours(now), answer: answerTo(initial) };
}

const serverZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

/** The page's answer to its form, or null where nothing was asked. */
async function answerTo(form: SearchForm): Promise<Answer | null> {
  const ask = askFrom(form);
  if (ask.state === "nothing asked") return null;
  if (ask.state === "unclear") return { state: "refused", error: ask.error };
  const person = await getSessionPrincipal();
  const zone = form.zone || serverZone();
  const found = await searchForPage(person ? { principalId: person.principalId } : { address: await callerIp() }, ask.query, zone);
  if (!found.ok) return { state: "refused", error: found.error };
  return { state: "found", near: ask.near, rows: rowsOf(found.value, ask.query.people, zone), farther: found.value.real.farther, now: Date.now(), zone };
}
