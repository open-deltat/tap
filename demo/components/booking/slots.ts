import type { Slot } from "@open-deltat/examples/lib/slots";

export type { Slot };

/** More times than this in one day are too many to look through at once. Half-hours from 9:00 to 21:00 are not. */
export const MANY_TIMES = 24;

export interface HourOfDay {
  readonly hour: string;
  readonly slots: readonly Slot[];
}

/** A day's times under the hour they start in, in the order of the day. `hourOf` says the hour as the page shows it. */
export function byHour(slots: readonly Slot[], hourOf: (ms: number) => string): readonly HourOfDay[] {
  const hours = new Map<string, Slot[]>();
  for (const slot of slots) {
    const hour = hourOf(slot.start);
    const there = hours.get(hour);
    if (there) there.push(slot);
    else hours.set(hour, [slot]);
  }
  return [...hours].map(([hour, its]) => ({ hour, slots: its }));
}
