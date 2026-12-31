import { scheduleOccurrences } from "../actions/schedule-window";
import { isExampleEnabled } from "../examples/config";
import { SERVICE_HOURS } from "../examples/restaurant/structure";
import { SEEDS } from "../examples/seeds";
import type { Outcome } from "./bookable-service";
import { MAX_RESULTS, type SearchQuery } from "./calendar-search";
import { mayAsk, searchEverywhere, TOO_MUCH, type Searcher } from "./calendar-search-live";
import { dt } from "./deltat";
import { ownSite } from "./own-site";
import { allDay, standIns, withTheDay, type PageSearch } from "./search-day";
import { searchExamples, type SearchExampleId } from "./search-examples";
import type { Slot } from "./slots";

// The search as the page asks it: with the rest of the day around the asked hours, and with this
// site's own examples where nothing real matches. Assistants ask searchAs instead, without either.

/** Setting an example up reads all its open hours, so not on every search. */
const LOOK_AGAIN_MS = 10 * 60_000;
const setUp = new Map<SearchExampleId, { readonly at: number; readonly ids: Promise<readonly string[]> }>();

/** One set-up at a time, so that two first visitors do not each build a restaurant. */
function idsOf(id: SearchExampleId): Promise<readonly string[] | null> {
  if (!isExampleEnabled(id)) return Promise.resolve(null);
  const known = setUp.get(id);
  if (known && Date.now() - known.at < LOOK_AGAIN_MS) return known.ids;
  const ids = SEEDS[id]().then((made) => (typeof made === "string" ? [made] : Array.isArray(made) ? made.filter((x) => typeof x === "string") : []));
  setUp.set(id, { at: Date.now(), ids });
  ids.catch(() => setUp.delete(id));
  return ids;
}

/** When something among the examples is open these days: the restaurant, the one that is every day and longest. */
export const exampleHours = (now: number): readonly Slot[] =>
  ownSite() || !isExampleEnabled("restaurant") ? [] : scheduleOccurrences(SERVICE_HOURS, { today: now, coveredThrough: 0, horizonDays: 3 });

export async function searchForPage(who: Searcher, query: SearchQuery, timeZone: string): Promise<Outcome<PageSearch>> {
  if (!mayAsk(who)) return { ok: false, error: TOO_MUCH };
  const wide = allDay(query);
  const [asked, day] = await Promise.all([searchEverywhere(query), wide && searchEverywhere(wide)]);
  if (!asked.ok) return asked;
  const real = day?.ok ? withTheDay(asked.value, day.value, MAX_RESULTS) : asked.value;
  // Somebody's own site shows their places and nothing of ours.
  const examples = async () => (ownSite() ? [] : searchExamples({ dt, idsOf, now: Date.now }, wide ?? query, timeZone));
  return { ok: true, value: await standIns(real, examples) };
}
