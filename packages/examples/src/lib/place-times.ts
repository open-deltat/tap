import type { DeltaT } from "@open-deltat/client";
import { dateRangeInZone } from "../examples/builder/schedule";
import type { FloorPlan } from "./floor-plan";
import { offeredTimes } from "./offered-times";
import type { BookableRecord } from "./public-bookables";
import type { Slot } from "./slots";

// Which tables of a place are free when. Every table has the same times (offered-times.ts), so two
// bookings at one table never lie across each other, and a drawing can be coloured for one time.

/** A calendar people pick a table or seat on. */
export type Place = BookableRecord & { readonly floor: FloorPlan };
export const isPlace = (record: BookableRecord | undefined): record is Place => record !== undefined && record.floor !== null;

export const turnoverMs = (place: Place): number => place.floor.turnoverMinutes * 60_000;

const timesOn = (place: Place, fromDay: string, toDay: string): Slot[] =>
  offeredTimes({ week: place.week, timezone: place.timezone, slotMinutes: place.slotMinutes, turnoverMinutes: place.floor.turnoverMinutes, fromDay, toDay });

/** The times that begin from `from` until before `to`. */
export function timesBetween(place: Place, from: number, to: number): Slot[] {
  const dayOf = (at: number) => dateRangeInZone(at, place.timezone, 0).fromDate;
  return timesOn(place, dayOf(from), dayOf(to)).filter((t) => t.start >= from && t.start < to);
}

const covered = (spans: readonly Slot[] | undefined, { start, end }: Slot): boolean =>
  (spans ?? []).some((s) => s.start <= start && s.end >= end);

/** Whether the place offers exactly this time, and deltat has it open. Says nothing about any one table. */
export async function offersTime(dt: DeltaT, place: Place, time: Slot): Promise<boolean> {
  if (!timesBetween(place, time.start, time.start + 1).some((t) => t.end === time.end)) return false;
  return covered(await dt.availability.get({ resourceId: place.id, start: time.start, end: time.end }), time);
}

export interface PlaceTime extends Slot {
  /** The tables or seats that are free then, by id. */
  readonly free: readonly string[];
}

/**
 * Which of `ids` can be held at each of `times`, leaving out the times deltat does not have open.
 * `free` is what deltat says for them and for the place itself, read as far as the turnover after the
 * last time. Nothing is ever booked on the place, so its free time is its opening hours.
 *
 * deltat refuses a booking whose turnover runs into the next one, but lets the turnover run past
 * closing. So a table has to be free for as much of the turnover as the place is open, also when it
 * closes and opens again within it.
 */
export function freeAtEach(place: Place, times: readonly Slot[], ids: readonly string[], free: Readonly<Record<string, readonly Slot[]>>): PlaceTime[] {
  const openHours = free[place.id] ?? [];
  return times
    .filter((time) => covered(openHours, time))
    .map((time) => {
      const until = time.end + turnoverMs(place);
      const needed = openHours
        .filter((o) => o.start < until && o.end > time.start)
        .map((o) => ({ start: Math.max(o.start, time.start), end: Math.min(o.end, until) }));
      return { ...time, free: ids.filter((id) => needed.every((span) => covered(free[id], span))) };
    });
}

/** One day at a place, by the clock there: its times that have not begun, and what is free at each. */
export async function placeDay(dt: DeltaT, place: Place, day: string, now: number): Promise<PlaceTime[]> {
  const times = timesOn(place, day, day).filter((t) => t.start >= now);
  const [first, last] = [times.at(0), times.at(-1)];
  if (!first || !last) return [];
  const ids = place.floor.items.map((i) => i.id);
  const free = await dt.availability.getMany({ resourceIds: [place.id, ...ids], start: first.start, end: last.end + turnoverMs(place) });
  return freeAtEach(place, times, ids, free);
}
