import type { DeltaT } from "@open-deltat/client";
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

const shared = globalThis as typeof globalThis & { __deltatClosing?: Set<string> };
const closing: Set<string> = (shared.__deltatClosing ??= new Set());

/** Do `work` while nobody can get a new hold on these. Only inside the calendar's queue (calendar-writes.ts). */
export async function whileClosing<T>(ids: readonly string[], work: () => Promise<T>): Promise<T> {
  ids.forEach((id) => closing.add(id));
  try {
    return await work();
  } finally {
    ids.forEach((id) => closing.delete(id));
  }
}

/** Asked right after placing a hold on `id`: whether it has to be given back, because its owner took it away or drew a plan on it, or it is not open for booking yet. */
export function takenAway(registry: Pick<BookableRegistry, "get">, id: string): boolean {
  const record = registry.get(id);
  return !record || record.floor !== null || record.notOpenYet !== null || closing.has(id);
}

export interface InUse {
  readonly id: string;
  readonly why: "held" | "booked";
}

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
