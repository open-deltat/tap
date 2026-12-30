import type { Place } from "./name-wire";
import type { BookableRecord } from "./public-bookables";

// Which calendars the page of a name shows: those in search, which everybody can find already, and those
// whose owner put them there. Any other is known only to people who were given its link, and a page that
// anybody can guess must not give it away. One that is still moving over from an old calendar exists only
// for its owner (getPublicBookable).

export const showsUnderName = (record: Pick<BookableRecord, "listing" | "underName" | "notOpenYet">): boolean => record.notOpenYet === null && (record.listing !== null || record.underName);

export const placeOf = ({ id, name, slotMinutes, priceCents, currency, listing }: BookableRecord): Place => ({
  ...{ id, name, slotMinutes, priceCents, currency },
  place: listing?.place ?? null,
  kind: listing?.kind ?? null,
});
