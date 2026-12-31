import type { DeltaT } from "@open-deltat/client";
import { joined } from "./offered-times";
import type { Slot } from "./slots";

// The free time a booking really fits into. deltat's own answer leaves out what is taken and the
// turnover after it. It does not say that a new booking brings a turnover of its own, which may not
// run into the next one: open from 9 with 15 minutes of turnover and booked from 10, a booking has to
// end by 9:45. Asked for 9 to 10, deltat refuses.
//
// The turnover may run past closing, and past a time the owner closed. Only another booking or hold
// is in its way, so that is what is read here, never the opening hours.

/** What deltat keeps about a calendar, table or seat that decides when it can be booked. */
export interface Shape {
  readonly id: string;
  /** How many bookings fit at the same time. */
  readonly capacity: number;
  /** Turnover after each booking, in milliseconds. */
  readonly bufferAfter: number | null;
}

/** When as many are taken as fit, each with its turnover after it. */
function fullTimes(taken: readonly Slot[], { capacity, bufferAfter }: Shape): Slot[] {
  const steps = taken
    .flatMap(({ start, end }) => [
      { at: start, by: 1 },
      { at: end + (bufferAfter ?? 0), by: -1 },
    ])
    // One that ends as the next begins makes room for it.
    .sort((a, b) => a.at - b.at || a.by - b.by);
  const full: Slot[] = [];
  let [count, since] = [0, 0];
  for (const { at, by } of steps) {
    if (by === 1 && count === capacity - 1) since = at;
    if (by === -1 && count === capacity) full.push({ start: since, end: at });
    count += by;
  }
  return full;
}

/** Free spans that end early enough for the turnover to fit before the next full time. */
export function roomForTurnover(free: readonly Slot[], taken: readonly Slot[], shape: Shape): Slot[] {
  const full = fullTimes(taken, shape);
  return free.flatMap(({ start, end }) => {
    const next = Math.min(...full.filter((f) => f.start >= end).map((f) => f.start));
    const last = Math.min(end, next - (shape.bufferAfter ?? 0));
    return last > start ? [{ start, end: last }] : [];
  });
}

/**
 * What deltat would call free if these holds were gone. It leaves out each hold and the turnover after
 * it. Of that turnover only what was open comes back: when free time follows right after it, or when the
 * place closes in it (`hours`).
 */
export function asIfReleased(free: readonly Slot[], holds: readonly Slot[], bufferAfter: number, hours: readonly Slot[]): Slot[] {
  const latestFirst = [...holds].sort((a, b) => b.start - a.start);
  return latestFirst.reduce<Slot[]>((spans, { start, end }) => {
    const after = end + bufferAfter;
    const closes = hours.find((h) => h.start < end && h.end >= end)?.end ?? end;
    const until = spans.some((s) => s.start === after) ? after : closes <= after ? closes : end;
    return joined([...spans, { start, end: until }].sort((a, b) => a.start - b.start));
  }, [...free]);
}

/** The longest span deltat answers for in one question about what is free. */
const MAX_READ_MS = 90 * 86_400_000;

/** For each of these the time between `start` and `end` that a booking can take, by id. */
export async function freeTime(dt: DeltaT, shapes: readonly Shape[], span: Slot, now: number): Promise<Record<string, Slot[]>> {
  const parts = Array.from({ length: Math.ceil((span.end - span.start) / MAX_READ_MS) }, (_, i) => {
    const start = span.start + i * MAX_READ_MS;
    return { start, end: Math.min(span.end, start + MAX_READ_MS) };
  });
  const [first = {}, ...rest] = await Promise.all(parts.map((part) => freeTimeWithin(dt, shapes, part, now)));
  // Free time that runs over where two questions meet is one span again.
  return rest.length === 0 ? first : Object.fromEntries(shapes.map(({ id }) => [id, joined([first, ...rest].flatMap((free) => free[id] ?? []))]));
}

async function freeTimeWithin(dt: DeltaT, shapes: readonly Shape[], { start, end }: Slot, now: number): Promise<Record<string, Slot[]>> {
  const turning = shapes.filter((s) => (s.bufferAfter ?? 0) > 0);
  const ids = turning.map((s) => s.id);
  const longest = Math.max(0, ...turning.map((s) => s.bufferAfter ?? 0));
  const around = { start: start - longest, end: end + longest };
  const free = await dt.availability.getMany({ resourceIds: shapes.map((s) => s.id), start, end });
  if (turning.length === 0) return free;
  // Holds before bookings: a hold that is booked in between is then seen twice, not missed.
  const holds = await dt.holds.getMany(ids, around);
  const bookings = await dt.bookings.getMany(ids, around);
  return {
    ...free,
    ...Object.fromEntries(
      turning.map((shape) => [
        shape.id,
        roomForTurnover(free[shape.id] ?? [], [...(bookings[shape.id] ?? []), ...(holds[shape.id] ?? []).filter((h) => h.expiresAt > now)], shape),
      ])
    ),
  };
}

/** The same for one calendar, read by its id. Nothing is free on one that is gone. */
export async function freeTimeOf(dt: DeltaT, id: string, span: Slot, now: number): Promise<{ turnoverMinutes: number; spans: Slot[] }> {
  const shape = await dt.resources.find(id);
  if (!shape) return { turnoverMinutes: 0, spans: [] };
  const free = await freeTime(dt, [shape], span, now);
  return { turnoverMinutes: Math.round((shape.bufferAfter ?? 0) / 60_000), spans: free[id] ?? [] };
}
