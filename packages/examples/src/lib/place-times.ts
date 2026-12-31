import type { DeltaT } from "@open-deltat/client";
import type { FloorPlan } from "./floor-plan";
import { freeTime, freeTimeOf, type Shape } from "./free-time";
import { covered, keepsHours, offeredTimes, timesIn, type Timetable } from "./offered-times";
import { weekOf } from "./own-hours";
import { isList, itemsOf, type PeopleList, type Plan } from "./people-list";
import type { BookableRecord } from "./public-bookables";
import { slotReadStart, type Slot } from "./slots";

// Which tables of a place are free when. Every table has the same times (offered-times.ts), so two
// bookings at one table never lie across each other, and a drawing can be coloured for one time. On a
// list of people or rooms each has the times of its own hours.

/** A calendar people pick a table, seat, person or room on. */
export type Place = BookableRecord & { readonly floor: Plan };
export const isPlace = (record: BookableRecord | undefined): record is Place => record !== undefined && record.floor !== null;
/** One with a floor plan, and one with a list of people or rooms. */
export type DrawnPlace = BookableRecord & { readonly floor: FloorPlan };
export type ListedPlace = BookableRecord & { readonly floor: PeopleList };
export const isDrawn = (record: BookableRecord | undefined): record is DrawnPlace => isPlace(record) && !isList(record.floor);
export const isListed = (record: BookableRecord | undefined): record is ListedPlace => isPlace(record) && isList(record.floor);

/** The place itself, which nobody books. Its free time is its opening hours without what was booked on it before it had a plan. */
const placeShape = (place: Place): Shape => ({ id: place.id, capacity: 1, bufferAfter: null });
/** The place and these of its tables, to read their free time. */
export const placeShapes = (place: Place, ids: readonly string[]): Shape[] => [
  placeShape(place),
  ...ids.map((id): Shape => ({ id, capacity: 1, bufferAfter: place.floor.turnoverMinutes * 60_000 })),
];

/** The same for any calendar, of which only a place has tables. Nothing for one that is gone. */
export async function shapesOf(dt: DeltaT, record: BookableRecord, tables: readonly string[]): Promise<Shape[]> {
  if (isPlace(record)) return placeShapes(record, tables);
  const shape = await dt.resources.find(record.id);
  return shape ? [shape] : [];
}

type Free = Readonly<Record<string, readonly Slot[]>>;

/** The times a calendar without a plan offers from `start` until before `end`. `free` as from freeTime. */
export const timesOf = (record: BookableRecord, shapes: readonly Shape[], free: Free, span: Slot): Slot[] =>
  timesIn(free[record.id] ?? [], record, (shapes.find((s) => s.id === record.id)?.bufferAfter ?? 0) / 60_000, span);

/**
 * Whether the calendar offers exactly this time, and each of `asked` too, which are on it. Whether one
 * of them is taken then, deltat says when it is held.
 */
export async function offersTime(dt: DeltaT, record: BookableRecord, asked: readonly BookableRecord[], time: Slot, now: number): Promise<boolean> {
  const among = (open: readonly Slot[], timetable: Timetable, turnoverMinutes: number) =>
    timesIn(open, timetable, turnoverMinutes, { start: time.start, end: time.start + 1 }).some((t) => t.end === time.end);
  if (isPlace(record)) {
    const open = await dt.availability.get({ resourceId: record.id, start: time.start, end: time.end });
    return asked.every((one) => among(open, one, record.floor.turnoverMinutes));
  }
  if (keepsHours(record)) return among([time], record, ((await dt.resources.find(record.id))?.bufferAfter ?? 0) / 60_000);
  // Its times are counted from its free time, so it has to be read from where the booking page reads it.
  const { spans, turnoverMinutes } = await freeTimeOf(dt, record.id, { start: slotReadStart(now), end: time.end }, now);
  return among(spans, record, turnoverMinutes);
}

export interface PlaceTime extends Slot {
  /** The tables or seats that are free then, by id. */
  readonly free: readonly string[];
}

/** The times of `each`, one after the other, with who has which. */
function together(each: readonly { readonly id: string; readonly times: readonly Slot[] }[]): PlaceTime[] {
  const all = each.flatMap(({ id, times }) => times.map((time) => ({ id, time })));
  return [...Map.groupBy(all, ({ time }) => `${time.start} ${time.end}`).values()]
    .flatMap((same) => same.slice(0, 1).map(({ time }) => ({ start: time.start, end: time.end, free: same.map((s) => s.id) })))
    .sort((a, b) => a.start - b.start || a.end - b.end);
}

/**
 * The times a place offers from `start` until before `end`, with which of `ids` can be held at each.
 * `free` as from freeTime. A time when it is closed is left out, and on a list also one when nobody is free.
 */
export function placeTimes(place: Place, ids: readonly string[], free: Free, span: Slot): PlaceTime[] {
  const { turnoverMinutes } = place.floor;
  if (isList(place.floor)) return together(ids.map((id) => ({ id, times: timesIn(free[id] ?? [], { ...place, week: weekOf(place, id) }, turnoverMinutes, span) })));
  return timesIn(free[place.id] ?? [], place, turnoverMinutes, span).map((time) => ({ ...time, free: ids.filter((id) => covered(free[id], time)) }));
}

/** One day at a place, by the clock there: its times that can be booked by its rules (booking-rules.ts isOpenAt), and what is free at each. */
export async function placeDay(dt: DeltaT, place: Place, day: string, now: number, isOpen: (start: number) => boolean): Promise<PlaceTime[]> {
  const { timezone, slotMinutes, floor } = place;
  const ids = itemsOf(floor).map((i) => i.id);
  const each = (isList(floor) ? ids : [place.id]).map((id) => ({
    id,
    times: offeredTimes({ week: weekOf(place, id), timezone, slotMinutes, turnoverMinutes: floor.turnoverMinutes, fromDay: day, toDay: day }).filter((t) => isOpen(t.start)),
  }));
  const all = each.flatMap(({ times }) => times);
  if (all.length === 0) return [];
  const span = { start: Math.min(...all.map((t) => t.start)), end: Math.max(...all.map((t) => t.end)) };
  const free = await freeTime(dt, placeShapes(place, ids), span, now);
  if (isList(floor)) return together(each.map(({ id, times }) => ({ id, times: times.filter((t) => covered(free[id], t)) })));
  return all.filter((time) => covered(free[place.id], time)).map((time) => ({ ...time, free: ids.filter((id) => covered(free[id], time)) }));
}
