import type { DeltaT } from "@open-deltat/client";
import type { FloorPlan } from "./floor-plan";
import { freeTime, type Shape } from "./free-time";
import { covered, offeredTimes, timesIn } from "./offered-times";
import type { BookableRecord } from "./public-bookables";
import type { Slot } from "./slots";

// Which tables of a place are free when. Every table has the same times (offered-times.ts), so two
// bookings at one table never lie across each other, and a drawing can be coloured for one time.

/** A calendar people pick a table or seat on. */
export type Place = BookableRecord & { readonly floor: FloorPlan };
export const isPlace = (record: BookableRecord | undefined): record is Place => record !== undefined && record.floor !== null;

/** The place itself, which nobody books, so its free time is its opening hours. */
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

/** The times a calendar offers from `start` until before `end`, whatever is free at its tables. `free` as from freeTime. */
export function timesOf(record: BookableRecord, shapes: readonly Shape[], free: Readonly<Record<string, readonly Slot[]>>, span: Slot): Slot[] {
  const turnoverMinutes = record.floor?.turnoverMinutes ?? (shapes.find((s) => s.id === record.id)?.bufferAfter ?? 0) / 60_000;
  return timesIn(free[record.id] ?? [], record, turnoverMinutes, span);
}

/** Whether the place offers exactly this time, and deltat has it open. Says nothing about any one table. */
export async function offersTime(dt: DeltaT, place: Place, time: Slot): Promise<boolean> {
  const open = await dt.availability.get({ resourceId: place.id, start: time.start, end: time.end });
  return timesIn(open, place, place.floor.turnoverMinutes, { start: time.start, end: time.start + 1 }).some((t) => t.end === time.end);
}

export interface PlaceTime extends Slot {
  /** The tables or seats that are free then, by id. */
  readonly free: readonly string[];
}

/** Which of `ids` can be held at each of `times`, leaving out the times the place is closed. `free` as from freeTime. */
export function freeAtEach(place: Place, times: readonly Slot[], ids: readonly string[], free: Readonly<Record<string, readonly Slot[]>>): PlaceTime[] {
  return times.filter((time) => covered(free[place.id], time)).map((time) => ({ ...time, free: ids.filter((id) => covered(free[id], time)) }));
}

/** One day at a place, by the clock there: its times that have not begun, and what is free at each. */
export async function placeDay(dt: DeltaT, place: Place, day: string, now: number): Promise<PlaceTime[]> {
  const { week, timezone, slotMinutes, floor } = place;
  const times = offeredTimes({ week, timezone, slotMinutes, turnoverMinutes: floor.turnoverMinutes, fromDay: day, toDay: day }).filter((t) => t.start >= now);
  const [first, last] = [times.at(0), times.at(-1)];
  if (!first || !last) return [];
  const ids = floor.items.map((i) => i.id);
  return freeAtEach(place, times, ids, await freeTime(dt, placeShapes(place, ids), { start: first.start, end: last.end }, now));
}
