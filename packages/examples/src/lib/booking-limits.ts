import type { DeltaT } from "@open-deltat/client";
import { isOpaqueRef, type BookingDetailsStore } from "./booking-details";
import { CEILINGS, dayIn, daysBetween, mondayOf, openingOf, plusDays, plural, type Opening, type Refusal } from "./booking-rules";
import { createCalendarWrites, type CalendarWrites } from "./calendar-writes";
import { dayAndTime } from "./describe-time";
import { mostTogetherAt } from "./floor-plan";
import { waitingRequests, type MeetingRequestStore } from "./meeting-requests";
import type { OpenHold, OpenHolds } from "./open-holds";
import { isPlace } from "./place-times";
import { resourceIdsOf, type BookableRecord } from "./public-bookables";
import type { Slot } from "./slots";

// Counting what a calendar's rules limit (booking-rules.ts): how much one person has there, and how
// many bookings a day and a week take. deltat says what is booked, booking-details whose it is, and
// open-holds what is about to be booked. What was booked in one go counts once, by its label.

const DAY_MS = 86_400_000;

const shared = globalThis as typeof globalThis & { __deltatHoldTurns?: CalendarWrites };

/**
 * One hold after the other on a calendar with its tables, from counting to writing the hold down. Of
 * fifty at once each then counts those before it. Not the queue of the owner's changes, which can take
 * a while. Shared through globalThis for the same reason as calendar-writes.ts.
 */
export const inTurn: CalendarWrites = (shared.__deltatHoldTurns ??= createCalendarWrites());

interface Booked extends Slot {
  readonly id: string;
  readonly label: string | null;
}

const groupOf = ({ id, label }: Booked): string => (label !== null && isOpaqueRef(label) ? label : id);
const oncePerGroup = <B extends Booked>(bookings: readonly B[]): B[] => [...new Map(bookings.map((b) => [groupOf(b), b])).values()];

/** The weeks from Monday to Sunday that `span` touches, by the clock there. */
function weeksAround(timezone: string, { start, end }: Slot): Slot {
  const day = dayIn(timezone);
  return daysBetween(mondayOf(day(start)), plusDays(mondayOf(day(end)), 6), timezone);
}

type Limited = Pick<BookableRecord, "rules" | "timezone">;

/** The dates that take no more, of bookings that start at these times. */
export function fullDays({ rules, timezone }: Limited, starts: readonly number[]): string[] {
  const { bookingsPerDay, bookingsPerWeek } = rules;
  const days = starts.map(dayIn(timezone));
  const reached = (groups: ReadonlyMap<string, readonly string[]>, most: number | null) =>
    [...groups].filter(([, bookings]) => most !== null && bookings.length >= most).map(([key]) => key);
  return [
    ...new Set([
      ...reached(Map.groupBy(days, (d) => d), bookingsPerDay),
      ...reached(Map.groupBy(days, mondayOf), bookingsPerWeek).flatMap((monday) => [0, 1, 2, 3, 4, 5, 6].map((n) => plusDays(monday, n))),
    ]),
  ];
}

/**
 * When a calendar can be booked now, with the days that are full: what every list of free times is cut
 * to. `within` spares reading weeks nobody asked about. What is only held does not make a day full
 * here, because most of it is given back within minutes.
 */
export async function openingNow(dt: DeltaT, calendar: BookableRecord, isOwner: boolean, now: number, within?: Slot): Promise<Opening> {
  const opening = openingOf(calendar, isOwner, now);
  return isOwner ? opening : withFullDays(dt, calendar, opening, within);
}

/** The same for a guest, from an opening that is worked out already. */
export async function withFullDays(dt: DeltaT, calendar: BookableRecord, opening: Opening, within?: Slot): Promise<Opening> {
  const asked = { start: Math.max(opening.from, within?.start ?? opening.from), end: Math.min(opening.until, within?.end ?? opening.until) };
  const { bookingsPerDay, bookingsPerWeek } = calendar.rules;
  if ((bookingsPerDay === null && bookingsPerWeek === null) || asked.end <= asked.start) return opening;
  const booked = Object.values(await dt.bookings.getMany(resourceIdsOf(calendar), weeksAround(calendar.timezone, asked))).flat();
  return { ...opening, full: fullDays(calendar, oncePerGroup(booked).map((b) => b.start)) };
}

/**
 * Each calendar with when a guest can book it, without its full days. For whoever reads many: one whose
 * days cannot be worked out is left out and logged, so that it never takes the others with it.
 */
export const withOpenings = <T>(all: readonly T[], calendarOf: (one: T) => BookableRecord, now: number): { readonly one: T; readonly opening: Opening }[] =>
  all.flatMap((one) => {
    const calendar = calendarOf(one);
    try {
      return [{ one, opening: openingOf(calendar, false, now) }];
    } catch (err) {
      console.error(`calendar ${calendar.id} is left out, because its days cannot be worked out:`, err);
      return [];
    }
  });

export interface CountDeps {
  readonly dt: DeltaT;
  readonly details: BookingDetailsStore;
  readonly openHolds: Pick<OpenHolds, "on">;
  readonly requests: Pick<MeetingRequestStore, "listForRequester">;
}

/** What somebody wants there: the time, for whom, on how many tables, and its label if they hold it already. */
type Wanted = Pick<OpenHold, "account" | "start" | "end" | "more"> & { readonly label?: string };

/**
 * What counts against a calendar's limits when somebody wants this there, or null where it has none.
 *
 * Against one person's limit counts what they hold as well, because each of it can become a booking.
 * Against a day or a week only what is booked counts, so whoever books first has the place: one person
 * could otherwise close a day by holding it, also for somebody who began before them. The exception is a
 * hold that is being paid for. Its place must not go to somebody else while the card is charged.
 *
 * Open holds are read first. One that is booked meanwhile is then still among them, and its label
 * says which booking it became. One that was closed before has its booking and whose it is written
 * down already, because a hold is closed last. So nothing is missed, and nothing is counted twice.
 */
async function counted(deps: Omit<CountDeps, "requests">, calendar: BookableRecord, hold: Wanted, now: number) {
  const { bookingsPerPerson, bookingsPerDay, bookingsPerWeek } = calendar.rules;
  const perPerson = hold.account !== null && bookingsPerPerson !== null;
  const perDate = bookingsPerDay !== null || bookingsPerWeek !== null;
  if (!perPerson && !perDate && (hold.account === null || !isPlace(calendar))) return null;

  const ids = resourceIdsOf(calendar);
  const held = deps.openHolds.on(ids).filter((h) => h.label !== hold.label);
  const mine = held.filter((h) => h.account !== null && h.account === hold.account);
  const myLabels = new Set(mine.map((h) => h.label));
  const theirs = new Set(hold.account === null ? [] : (await deps.details.forAccount(hold.account)).filter((d) => ids.includes(d.calendarId)).map((d) => d.bookingId));
  const week = weeksAround(calendar.timezone, hold);
  const window = { start: Math.min(now, week.start), end: perPerson ? Math.max(week.end, now + (CEILINGS.daysAhead + 1) * DAY_MS) : week.end };
  // Who has booked nothing there is spared the read, unless everybody's bookings count.
  const read = theirs.size > 0 || perDate ? Object.values(await deps.dt.bookings.getMany(ids, window)).flat() : [];
  // Confirmed a second time after a lost answer, the hold may be booked already. It does not stand in its own way.
  const booked = read.filter((b) => b.label === null || b.label !== hold.label);
  const bookedLabels = new Set(booked.map((b) => b.label));
  const myBooked = booked.filter((b) => theirs.has(b.id) && (b.label === null || !myLabels.has(b.label)));
  const day = dayIn(calendar.timezone);
  const starts = oncePerGroup(booked).map((b) => b.start);
  return {
    mine,
    myBooked,
    /** When the times begin that somebody is paying for. */
    paying: held.filter((h) => h.isPaying && !bookedLabels.has(h.label)).map((h) => h.start),
    /** Their bookings that have not begun. */
    ahead: oncePerGroup(myBooked).filter((b) => b.start > now).length,
    /** When everybody's bookings begin, and how many of them on that day and in that week. */
    starts,
    thatDay: starts.filter((start) => day(start) === day(hold.start)).length,
    thatWeek: starts.filter((start) => mondayOf(day(start)) === mondayOf(day(hold.start))).length,
  };
}

/**
 * How approving this takes the calendar past its owner's own limits, for the owner to read. What others
 * only hold is not there yet, so it does not count.
 */
export async function limitsPassed(deps: CountDeps, calendar: BookableRecord, wanted: Wanted, who: string, now: number): Promise<string[]> {
  const { bookingsPerPerson, bookingsPerDay, bookingsPerWeek } = calendar.rules;
  const count = await counted(deps, calendar, wanted, now);
  if (!count) return [];
  const { day } = dayAndTime(wanted.start, calendar.timezone);
  const passed = (before: number, most: number | null) => most !== null && before >= most;
  return [
    ...(passed(count.ahead, bookingsPerPerson) ? [`${who} now has ${plural(count.ahead + 1, "booking")} ahead here. Your limit for one person is ${bookingsPerPerson}.`] : []),
    ...(passed(count.thatDay, bookingsPerDay) ? [`${day} now has ${plural(count.thatDay + 1, "booking")}. Your limit for a day is ${bookingsPerDay}.`] : []),
    ...(passed(count.thatWeek, bookingsPerWeek) ? [`The week of ${day} now has ${plural(count.thatWeek + 1, "booking")}. Your limit for a week is ${bookingsPerWeek}.`] : []),
  ];
}

/**
 * Why this hold or request would be one too many on its calendar, or null. Only in the calendar's turn
 * (inTurn). A person's waiting requests count like holds, whichever came first, because each of them
 * can become a booking.
 */
export async function limitRefusal(deps: CountDeps, calendar: BookableRecord, hold: Wanted, now: number): Promise<Refusal | null> {
  const count = await counted(deps, calendar, hold, now);
  if (!count) return null;
  const { bookingsPerPerson } = calendar.rules;
  const { mine, myBooked, ahead } = count;

  if (hold.account !== null && isPlace(calendar)) {
    const atOnce = mostTogetherAt(calendar);
    const then = (one: Slot) => one.start < hold.end && one.end > hold.start;
    const tables = [hold, ...mine.filter(then)].reduce((n, h) => n + 1 + h.more.length, 0) + myBooked.filter(then).length;
    if (tables > atOnce) {
      return { ok: false, error: `One person can have ${atOnce} here at the same time, counting what you have booked. Pick fewer, or ask the owner.` };
    }
  }
  if (hold.account !== null && bookingsPerPerson !== null) {
    const asked = waitingRequests(deps.requests, hold.account, now).filter((r) => r.calendarId === calendar.id).length;
    if (ahead + mine.length + asked + 1 > bookingsPerPerson) {
      const most = `One person can have ${plural(bookingsPerPerson, "booking")} ahead here`;
      if (ahead >= bookingsPerPerson) return { ok: false, error: `${most}, and you have ${ahead}. Cancel one first, or ask the owner.` };
      return asked > 0
        ? { ok: false, error: `${most}, counting the requests you are waiting for. Withdraw one first, or wait for the answer.` }
        : { ok: false, error: `${most}, counting the ${mine.length === 1 ? "time" : "times"} you are holding. Book or give up what you hold first.` };
    }
  }
  return dayRefusal(calendar, count, hold.start);
}

/**
 * Why a time that is held cannot be booked any more, or null: others booked the last place on its day or
 * in its week meanwhile. Only in the calendar's turn, and that turn lasts until it is booked or being paid for.
 */
export async function fullMeanwhile(deps: Omit<CountDeps, "requests">, calendar: BookableRecord, hold: OpenHold, now: number): Promise<Refusal | null> {
  const count = await counted(deps, calendar, { ...hold, account: null }, now);
  return count && dayRefusal(calendar, count, hold.start);
}

function dayRefusal(calendar: Limited, { starts, thatDay, paying }: NonNullable<Awaited<ReturnType<typeof counted>>>, start: number): Refusal | null {
  const { timezone } = calendar;
  const { bookingsPerDay, bookingsPerWeek } = calendar.rules;
  const day = dayIn(timezone)(start);
  if (fullDays(calendar, starts).includes(day)) {
    const byDay = bookingsPerDay !== null && thatDay >= bookingsPerDay;
    const when = dayAndTime(start, timezone).day;
    return {
      ok: false,
      error: byDay
        ? `${when} is full: this calendar takes ${plural(bookingsPerDay, "booking")} a day. Pick another day.`
        : `The week of ${when} is full: this calendar takes ${plural(bookingsPerWeek ?? 0, "booking")} a week. Pick another week.`,
    };
  }
  if (fullDays(calendar, [...starts, ...paying]).includes(day)) {
    return { ok: false, error: "Somebody is paying for the last place on that day right now. Pick another day, or try again in a few minutes." };
  }
  return null;
}
