import { expandRecurrence, type DeltaT } from "@open-deltat/client";
import { sliceIntoSlots, slotReadStart, type Slot } from "./slots";
import type { FloorPlan } from "./floor-plan";
import type { BookableRecord } from "./public-bookables";

// When the tables of a place can be booked. Every table has the same times, counted from when the
// place opens, one booking and its turnover after the other. So two bookings at one table never lie
// across each other, and a drawing can be coloured for one time.

/** A calendar people pick a table or seat on. */
export type Place = BookableRecord & { readonly floor: FloorPlan };
export const isPlace = (record: BookableRecord | undefined): record is Place => record !== undefined && record.floor !== null;

/** The times inside the place's open hours, not before `notBefore`. Read the hours from slotReadStart on. */
export const cutPlaceTimes = (place: Place, openHours: readonly Slot[], notBefore: number): Slot[] =>
  sliceIntoSlots(openHours, place.slotMinutes * 60_000, notBefore, place.floor.turnoverMinutes * 60_000);

/** The times a place offers that begin in [from, to). Nothing is ever booked on the place itself, so its free time is its opening hours. */
export async function placeTimes(dt: DeltaT, place: Place, from: number, to: number): Promise<Slot[]> {
  const openHours = await dt.availability.get({
    resourceId: place.id,
    start: slotReadStart(from),
    end: to + place.slotMinutes * 60_000,
  });
  return cutPlaceTimes(place, openHours, from).filter((t) => t.start < to);
}

export interface PlaceTime extends Slot {
  /** The tables or seats that are free then, by id. */
  readonly free: readonly string[];
}

/** Which of `ids` are free for the whole of each time. */
export const freeAtEach = (times: readonly Slot[], ids: readonly string[], free: Readonly<Record<string, readonly Slot[]>>): PlaceTime[] =>
  times.map((t) => ({ ...t, free: ids.filter((id) => (free[id] ?? []).some((f) => f.start <= t.start && f.end >= t.end)) }));

/** One day at a place, by the clock there: its times that have not begun, and what is free at each. */
export async function placeDay(dt: DeltaT, place: Place, day: string, now: number): Promise<PlaceTime[]> {
  const [whole] = expandRecurrence({
    daysOfWeek: [0, 1, 2, 3, 4, 5, 6],
    startTime: "00:00",
    endTime: "24:00",
    fromDate: day,
    toDate: day,
    timeZone: place.timezone,
  });
  if (!whole || whole.end <= now) return [];
  const times = await placeTimes(dt, place, Math.max(whole.start, now), whole.end);
  const [first, last] = [times.at(0), times.at(-1)];
  if (!first || !last) return [];
  const ids = place.floor.items.map((i) => i.id);
  return freeAtEach(times, ids, await dt.availability.getMany({ resourceIds: ids, start: first.start, end: last.end }));
}
