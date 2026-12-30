import type { DeltaT } from "@open-deltat/client";
import { isOpaqueRef, type BookingDetailsStore } from "./booking-details";
import { CEILINGS, dayIn, daysBetween, mondayOf, openingOf, plusDays, plural, type Opening, type Refusal } from "./booking-rules";
import { createCalendarWrites, type CalendarWrites } from "./calendar-writes";
import { dayAndTime } from "./describe-time";
import { mostTogetherAt } from "./floor-plan";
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
  const asked = { start: Math.max(opening.from, within?.start ?? opening.from), end: Math.min(opening.until, within?.end ?? opening.until) };
  const { bookingsPerDay, bookingsPerWeek } = calendar.rules;
  if (isOwner || (bookingsPerDay === null && bookingsPerWeek === null) || asked.end <= asked.start) return opening;
  const booked = Object.values(await dt.bookings.getMany(resourceIdsOf(calendar), weeksAround(calendar.timezone, asked))).flat();
  return { ...opening, full: fullDays(calendar, oncePerGroup(booked).map((b) => b.start)) };
}

export interface CountDeps {
  readonly dt: DeltaT;
  readonly details: BookingDetailsStore;
  readonly openHolds: Pick<OpenHolds, "on">;
}

/** What somebody wants there: the time, for whom, and on how many tables. */
type Wanted = Pick<OpenHold, "account" | "start" | "end" | "more">;

/**
 * Why this hold would be one too many on its calendar, or null. Only in the calendar's turn (inTurn).
 * `asked` is how many meeting requests of theirs wait there, for somebody who asks for one more.
 *
 * Open holds are read first. One that is booked meanwhile is then still among them, and its label
 * says which booking it became. One that was closed before has its booking and whose it is written
 * down already, because a hold is closed last. So nothing is missed, and nothing is counted twice.
 */
export async function limitRefusal(deps: CountDeps, calendar: BookableRecord, hold: Wanted, now: number, asked = 0): Promise<Refusal | null> {
  const { rules, timezone } = calendar;
  const { bookingsPerPerson, bookingsPerDay, bookingsPerWeek } = rules;
  const perPerson = hold.account !== null && bookingsPerPerson !== null;
  const atOnce = hold.account !== null && isPlace(calendar) ? mostTogetherAt(calendar) : null;
  const perDate = bookingsPerDay !== null || bookingsPerWeek !== null;
  if (!perPerson && atOnce === null && !perDate) return null;

  const ids = resourceIdsOf(calendar);
  const held = deps.openHolds.on(ids);
  const heldLabels = new Set(held.map((h) => h.label));
  const theirs = new Set(hold.account === null ? [] : (await deps.details.forAccount(hold.account)).filter((d) => ids.includes(d.calendarId)).map((d) => d.bookingId));
  const week = weeksAround(timezone, hold);
  const window = { start: Math.min(now, week.start), end: perPerson ? Math.max(week.end, now + (CEILINGS.daysAhead + 1) * DAY_MS) : week.end };
  // Who has booked nothing there is spared the read, unless everybody's bookings count.
  const read = theirs.size > 0 || perDate ? Object.values(await deps.dt.bookings.getMany(ids, window)).flat() : [];
  const booked = read.filter((b) => b.label === null || !heldLabels.has(b.label));

  const mine = held.filter((h) => h.account !== null && h.account === hold.account);
  const myBooked = booked.filter((b) => theirs.has(b.id));

  if (atOnce !== null) {
    const then = (one: Slot) => one.start < hold.end && one.end > hold.start;
    const tables = [hold, ...mine.filter(then)].reduce((n, h) => n + 1 + h.more.length, 0) + myBooked.filter(then).length;
    if (tables > atOnce) {
      return { ok: false, error: `One person can have ${atOnce} here at the same time, counting what you have booked. Pick fewer, or ask the owner.` };
    }
  }
  if (perPerson) {
    const ahead = oncePerGroup(myBooked).filter((b) => b.start > now).length;
    if (ahead + mine.length + asked + 1 > bookingsPerPerson) {
      const most = `One person can have ${plural(bookingsPerPerson, "booking")} ahead here`;
      if (ahead >= bookingsPerPerson) return { ok: false, error: `${most}, and you have ${ahead}. Cancel one first, or ask the owner.` };
      return asked > 0
        ? { ok: false, error: `${most}, counting the requests you are waiting for. Withdraw one first, or wait for the answer.` }
        : { ok: false, error: `${most}, counting the ${mine.length === 1 ? "time" : "times"} you are holding. Book or give up what you hold first.` };
    }
  }
  if (perDate) {
    const day = dayIn(timezone)(hold.start);
    const bookings = oncePerGroup(booked).map((b) => b.start);
    if (fullDays(calendar, bookings).includes(day)) {
      const byDay = bookingsPerDay !== null && bookings.map(dayIn(timezone)).filter((d) => d === day).length >= bookingsPerDay;
      const when = dayAndTime(hold.start, timezone).day;
      return {
        ok: false,
        error: byDay
          ? `${when} is full: this calendar takes ${plural(bookingsPerDay, "booking")} a day. Pick another day.`
          : `The week of ${when} is full: this calendar takes ${plural(bookingsPerWeek ?? 0, "booking")} a week. Pick another week.`,
      };
    }
    if (fullDays(calendar, [...bookings, ...held.map((h) => h.start)]).includes(day)) {
      return { ok: false, error: "Somebody is booking the last place on that day right now. Pick another day, or try again in a few minutes." };
    }
  }
  return null;
}
