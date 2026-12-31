import { weekOf } from "@open-deltat/examples/lib/own-hours";
import type { ListedPlace } from "@open-deltat/examples/lib/place-times";
import { openDays, type DayKey, type OpenDays } from "./open-days";
import type { Slot } from "./slots";

/** Who the visitor wants: the id of one on the list, or null for whoever is free. */
export type Who = string | null;

/** The days of each one on a list of people or rooms, from one read, and under null those on which anybody is free. */
export function listDays(
  place: Pick<ListedPlace, "floor" | "week" | "timezone" | "slotMinutes">,
  { free, ...read }: { readonly free: Readonly<Record<string, readonly Slot[]>> } & Omit<Parameters<typeof openDays>[1], "spans">,
  now: number
): ReadonlyMap<Who, OpenDays> {
  const each = place.floor.items.map(({ id }) => [id, openDays({ ...place, week: weekOf(place, id) }, { ...read, spans: free[id] ?? [] }, now)] as const);
  const days = [...new Set(each.flatMap(([, d]) => [...d.byDay.keys()]))].sort();
  /** Everybody's times on a day, each once. */
  const anyoneOn = (day: DayKey): Slot[] => [...new Map(each.flatMap(([, d]) => (d.byDay.get(day) ?? []).map((slot) => [slot.start, slot]))).values()].sort((a, b) => a.start - b.start);
  const anyone: OpenDays = {
    byDay: new Map(days.map((day) => [day, anyoneOn(day)])),
    full: new Set(each.flatMap(([, d]) => [...d.full])),
    from: read.opening.from,
    until: read.opening.until,
  };
  return new Map<Who, OpenDays>([[null, anyone], ...each]);
}
