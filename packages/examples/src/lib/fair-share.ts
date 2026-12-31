import { NOT_HELD_UNSAVED, shareRefusal } from "./book-held";
import type { BookingDetails, Share } from "./booking-details";
import type { CountDeps } from "./booking-limits";
import { CEILINGS, personLimit, plural, type Refusal } from "./booking-rules";
import { waitingRequests } from "./meeting-requests";
import { resourceIdsOf, type BookableRecord, type BookableRegistry } from "./public-bookables";
import { LIMITS } from "./site-limits";

// What one person and one calendar can take: how many bookings somebody has ahead, on one calendar and
// on all of them, and how much of the site's store a calendar and its owner fill (site-limits.ts).
//
// Counting and writing are one step in the database (`alone`), so of two requests at the same moment
// the second counts the first, whichever calendars they are for and whichever process answers them.
// That step cannot wait for deltat, which is the only one to know when a booking is. So every booking
// written down counts as one ahead at first. Only when that is too many is deltat asked, and then it is
// counted again without those that have begun.

export interface ShareDeps extends CountDeps {
  readonly registry: Pick<BookableRegistry, "ownerOf">;
}

/** The shares of the store that a calendar or table counts towards: its calendar's with all tables, and its owner's. */
export function sharesOf(registry: Pick<BookableRegistry, "get" | "ownerOf" | "listOwned">, calendarId: string): Share[] {
  const record = registry.get(calendarId);
  const calendar = record?.partOf ? registry.get(record.partOf) : record;
  const owner = registry.ownerOf(calendarId);
  return [
    { of: "calendar", ids: calendar ? resourceIdsOf(calendar) : [calendarId], most: LIMITS.recordsPerCalendar },
    ...(owner === undefined ? [] : [{ of: "owner", ids: registry.listOwned(owner).flatMap(resourceIdsOf), most: LIMITS.recordsPerOwner } as const]),
  ];
}

/** What is known of a person's bookings, by booking id: the label it has in deltat where it is still ahead, else null. */
type Seen = ReadonlyMap<string, string | null>;

const DAY_MS = 86_400_000;

async function lookAt(deps: ShareDeps, account: string, now: number): Promise<Seen> {
  // Before deltat is asked. One that is being booked just now may not be there yet, and still counts.
  const booking = new Set(deps.openHolds.by(account).map((h) => h.holdId));
  const rows = deps.details.accountRows(account);
  const window = { start: now, end: now + (CEILINGS.daysAhead + 1) * DAY_MS };
  const kept = Object.values(await deps.dt.bookings.getMany([...new Set(rows.map((r) => r.calendarId))], window)).flat();
  const ahead = new Map(kept.filter((b) => b.start > now).map((b) => [b.id, b.label ?? b.id]));
  return new Map(rows.map((r) => [r.bookingId, ahead.get(r.bookingId) ?? (r.holdId !== undefined && booking.has(r.holdId) ? r.holdId : null)]));
}

interface Count {
  readonly booked: number;
  readonly held: number;
  readonly asked: number;
}

/** What somebody has ahead on the calendars that `counts` picks. What was booked in one go is one. */
function countOf(deps: ShareDeps, account: string, now: number, seen: Seen, counts: (calendarId: string) => boolean): Count {
  const held = deps.openHolds.by(account).filter((h) => counts(h.calendarId));
  const holdIds = new Set(held.map((h) => h.holdId));
  // Written down and not booked yet, it is counted as held.
  const rows = deps.details.accountRows(account).filter((r) => counts(r.calendarId) && !(r.holdId !== undefined && holdIds.has(r.holdId)));
  const groupOf = (r: BookingDetails): string[] => {
    const label = seen.get(r.bookingId);
    return label === null ? [] : [label ?? r.holdId ?? r.bookingId];
  };
  return {
    booked: new Set(rows.flatMap(groupOf)).size,
    held: held.length,
    asked: waitingRequests(deps.requests, account, now).filter((r) => counts(r.calendarId)).length,
  };
}

/** Why one more is too many, or null. What is held or asked for counts, because each of it can become a booking. */
function refusalFor({ booked, held, asked }: Count, most: number, { rule, elseDo }: { readonly rule: string; readonly elseDo: string }): Refusal | null {
  if (booked + held + asked + 1 <= most) return null;
  if (booked >= most) return { ok: false, error: `${rule}, and you have ${booked}. Cancel one first, or ${elseDo}.` };
  return asked > 0
    ? { ok: false, error: `${rule}, counting the requests you are waiting for. Withdraw one first, or wait for the answer.` }
    : { ok: false, error: `${rule}, counting the ${held === 1 ? "time" : "times"} you are holding. Book or give up what you hold first.` };
}

function personRefusal(deps: ShareDeps, calendar: BookableRecord, account: string, now: number, seen: Seen): Refusal | null {
  const here = personLimit(calendar.rules);
  const ids = new Set(resourceIdsOf(calendar));
  const onThis = here === null ? null : refusalFor(countOf(deps, account, now, seen, (id) => ids.has(id)), here, { rule: `One person can have ${plural(here, "booking")} ahead here`, elseDo: "ask the owner" });
  // On calendars of their own they book for others, so those are not counted.
  const elsewhere = (id: string) => deps.registry.ownerOf(id) !== account;
  const most = LIMITS.bookingsPerAccount;
  return onThis ?? refusalFor(countOf(deps, account, now, seen, elsewhere), most, { rule: `One account can have ${plural(most, "booking")} ahead on this site`, elseDo: "wait until one is over" });
}

/**
 * Do `write`, which holds or asks for one more time on `calendar`, if there is room for it. `account` is
 * whose bookings are counted: null for a visitor, whom nobody can count, and for the calendar's owner.
 */
export async function withinShares<T>(deps: ShareDeps, calendar: BookableRecord, account: string | null, now: number, write: () => T): Promise<{ readonly ok: true; readonly value: T } | Refusal> {
  // A store makes its table the first time it is asked, once there is a database. Made within the step
  // below, it would go again when that fails.
  deps.details.alone(() => {});
  deps.openHolds.on([]);
  deps.requests.listForRequester("");
  const attempt = (seen: Seen) =>
    deps.details.alone((): { ok: true; value: T } | Refusal => {
      const full = deps.details.fullFor(calendar.id);
      if (full) return shareRefusal(full) ?? NOT_HELD_UNSAVED;
      return (account === null ? null : personRefusal(deps, calendar, account, now, seen)) ?? { ok: true, value: write() };
    });
  const first = attempt(new Map());
  return first.ok || account === null ? first : attempt(await lookAt(deps, account, now));
}
