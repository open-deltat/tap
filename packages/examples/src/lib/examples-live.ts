import { bookingDetails } from "./booking-details-live";
import { searchCalendars, type SearchHit } from "./calendar-search";
import { dtPublic } from "./deltat";
import { exampleListing } from "./example-business";
import { createExamples, type Examples } from "./example-service";
import { meetings } from "./meetings";
import { myCalendars } from "./my-calendars-live";
import type { BookableRecord } from "./public-bookables";
import { publicRegistry } from "./public-registry";

// Everything it needs is one per process already, and so is the queue that keeps two presses apart.
export const examples: Examples = createExamples({ dt: dtPublic, registry: publicRegistry, details: bookingDetails, calendars: myCalendars, meetings });

/** How search would show this one calendar, worked out by the search itself. Null when nothing is free soon. */
export async function exampleHit(record: BookableRecord): Promise<SearchHit | null> {
  const onlyThis = { listedNear: () => [{ record, listing: exampleListing(record), km: 0.4 }] };
  const everything = { lat: 0, lon: 0, km: 1, kind: null, maxPriceCents: null, day: null, days: 3, from: "00:00", to: "24:00" };
  const found = await searchCalendars({ dt: dtPublic, registry: onlyThis, now: Date.now }, everything);
  return found.ok ? (found.value.hits[0] ?? null) : null;
}
