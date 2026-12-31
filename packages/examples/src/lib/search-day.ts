import type { SearchQuery } from "./calendar-search";
import type { SearchEverywhere } from "./calendar-search-live";
import type { ExampleHit } from "./search-examples";

// What the search page shows: the places that match, each with all its free times of that day and not
// only the asked hours, so that a person sees what an hour more would open up. Plain data and no
// server imports.

export interface PageSearch {
  /** Nearest first. Those without a time in the asked hours have one at another time of that day. */
  readonly real: SearchEverywhere;
  /** Empty as soon as anything real matches. */
  readonly examples: readonly ExampleHit[];
}

const LAST = "24:00";

/** The same search at any hour of its days, or null where it already is. */
export const allDay = (query: SearchQuery): SearchQuery | null =>
  query.from === "00:00" && query.to === LAST ? null : { ...query, from: "00:00", to: LAST };

/** One list: what is free in the asked hours, then what is free that day, as many as a search shows, nearest first. */
function together<T extends { readonly km: number }>(asked: readonly T[], day: readonly T[], idOf: (hit: T) => string, most: number): T[] {
  const byId = new Map(day.map((hit) => [idOf(hit), hit]));
  const inHours = asked.map((hit) => byId.get(idOf(hit)) ?? hit);
  const ids = new Set(inHours.map(idOf));
  const others = day.filter((hit) => !ids.has(idOf(hit)));
  return [...inHours, ...others.slice(0, Math.max(0, most - inHours.length))].sort((a, b) => a.km - b.km);
}

/** `asked` is the answer to the hours, `day` to the whole of that day. */
export const withTheDay = (asked: SearchEverywhere, day: SearchEverywhere, most: number): SearchEverywhere => ({
  hits: together(asked.hits, day.hits, (h) => h.id, most),
  elsewhere: together(asked.elsewhere, day.elsewhere, (h) => h.bookingLink.split("?")[0] ?? h.bookingLink, most),
  farther: asked.farther,
});

/** Examples stand in only while there is nothing real to show, so the two are never on one page. */
export const standIns = async (real: SearchEverywhere, examples: () => Promise<readonly ExampleHit[]>): Promise<PageSearch> => ({
  real,
  examples: real.hits.length + real.elsewhere.length > 0 ? [] : await examples(),
});
