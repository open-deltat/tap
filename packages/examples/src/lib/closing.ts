import type { DeltaT } from "@open-deltat/client";
import type { BookingDetailsStore } from "./booking-details";
import { overlaps, type Span } from "./import/timeline";
import type { BookableRegistry } from "./public-bookables";

// Taking a table or a calendar away while strangers are booking it. deltat has no step that says
// "delete this unless somebody holds it", so the two sides watch out for each other:
//
//   the owner's side marks it as closing, then looks for holds and bookings, then takes it away;
//   the booking side places its hold, then looks whether it is closing or gone, and gives the hold back.
//
// Whichever comes second sees the other. Both may give up, but nobody keeps a hold or a booking on
// something that is gone.
//
// Shared through globalThis for the same reason as calendar-writes.ts.

const shared = globalThis as typeof globalThis & { __deltatClosing?: Map<string, number> };
/** How many are at work on each: a cancel can fall into a deletion, and the first to finish doesn't open it for both. */
const closing: Map<string, number> = (shared.__deltatClosing ??= new Map());

/** Do `work` while nobody can get a new hold on these. Two that change the same thing also need a queue (calendar-writes.ts). */
export async function whileClosing<T>(ids: readonly string[], work: () => Promise<T>): Promise<T> {
  ids.forEach((id) => closing.set(id, (closing.get(id) ?? 0) + 1));
  try {
    return await work();
  } finally {
    for (const id of ids) {
      const others = (closing.get(id) ?? 1) - 1;
      if (others > 0) closing.set(id, others);
      else closing.delete(id);
    }
  }
}

/**
 * Asked right after placing a hold: whether it has to be given back, because the owner took one of
 * `ids` away or drew a plan on it, it is not open for booking yet, or an entry of the old calendar is
 * waiting for that time (OldEntry). The last is asked on every hold, so it doesn't matter how the time
 * came free.
 */
export async function takenAway(deps: { readonly registry: Pick<BookableRegistry, "get">; readonly details: Pick<BookingDetailsStore, "forCalendars"> }, ids: readonly string[], time: Span): Promise<boolean> {
  const isClosed = (id: string): boolean => {
    const record = deps.registry.get(id);
    return !record || record.floor !== null || record.notOpenYet !== null || closing.has(id);
  };
  // An entry from before there was a plan waits on the calendar itself, and then none of its tables is free.
  const asked = [...new Set([...ids, ...ids.flatMap((id) => deps.registry.get(id)?.partOf ?? [])])];
  const isWaitedFor = (await deps.details.forCalendars(asked)).some((d) => d.oldEntry?.lacks.some((lack) => overlaps(lack, time)));
  // Last, because the answer above takes a moment.
  return isWaitedFor || ids.some(isClosed);
}

export interface InUse {
  readonly id: string;
  readonly why: "held" | "booked";
}

/** Whether somebody is booking it right now. */
export const isHeld = async (dt: DeltaT, id: string, now: number): Promise<boolean> => (await dt.holds.get(id)).some((h) => h.expiresAt > now);

/** The first of these with a booking still to come, or else a hold. Held is read before booked: a hold that becomes a booking in between is still seen. */
export async function inUse(dt: DeltaT, ids: readonly string[], now: number): Promise<InUse | null> {
  if (ids.length === 0) return null;
  const holds = await dt.holds.getMany([...ids]);
  const bookings = await dt.bookings.getMany([...ids]);
  const booked = ids.find((id) => (bookings[id] ?? []).some((b) => b.end > now));
  if (booked) return { id: booked, why: "booked" };
  const held = ids.find((id) => (holds[id] ?? []).some((h) => h.expiresAt > now));
  return held ? { id: held, why: "held" } : null;
}
