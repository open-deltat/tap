import { minutesOf, type TimeRange, type WeekHours } from "../examples/builder/schedule";
import { wholeDay } from "./offered-times";
import { isList, type PeopleList, type Plan } from "./people-list";
import type { Slot } from "./slots";

// Whose hours count when: a calendar has its own, and on a list each person or room can have others,
// also outside the calendar's. Pure, so the browser can ask too.

/** The hours of a calendar and of those on it. */
export interface Hours {
  readonly week: WeekHours;
  readonly timezone: string;
  readonly floor: Plan | null;
}

export const withOwnHours = (floor: Plan | null): floor is PeopleList => isList(floor) && floor.items.some((i) => i.week !== null);

/** The hours of one of them, by id: its own, or the calendar's. */
export const weekOf = ({ week, floor }: Pick<Hours, "week" | "floor">, id: string): WeekHours => (isList(floor) ? floor.items.find((i) => i.id === id)?.week : null) ?? week;

/** Blocks that touch or overlap as one. */
function merged(blocks: readonly TimeRange[]): TimeRange[] {
  const at = (time: string) => minutesOf(time) ?? 0;
  return blocks
    .toSorted((a, b) => at(a.start) - at(b.start))
    .reduce<TimeRange[]>((done, block) => {
      const last = done.at(-1);
      if (!last || at(block.start) > at(last.end)) return [...done, block];
      return [...done.slice(0, -1), { start: last.start, end: at(block.end) > at(last.end) ? block.end : last.end }];
    }, []);
}

export const weeksTogether = (weeks: readonly WeekHours[]): WeekHours =>
  Object.fromEntries([0, 1, 2, 3, 4, 5, 6].map((dow) => [dow, merged(weeks.flatMap((w) => w[dow] ?? []))]));

/** When anybody can be booked: the calendar's hours and everybody's own, together. */
export const openWeek = ({ week, floor }: Pick<Hours, "week" | "floor">): WeekHours =>
  withOwnHours(floor) ? weeksTogether([week, ...floor.items.flatMap((i) => (i.week ? [i.week] : []))]) : week;

/**
 * All of one day for one of them, or with the calendar's own id for everybody: from when the first
 * one's day begins to when the last one's ends (wholeDay). Null when the day is not a date.
 */
export function dayAt(hours: Hours & { readonly id: string }, id: string, day: string): Slot | null {
  const { timezone, floor } = hours;
  const weeks = id !== hours.id ? [weekOf(hours, id)] : withOwnHours(floor) ? [hours.week, ...floor.items.flatMap((i) => (i.week ? [i.week] : []))] : [hours.week];
  const days = weeks.map((week) => wholeDay({ week, timezone }, day)).filter((d) => d !== null);
  return days.length > 0 ? { start: Math.min(...days.map((d) => d.start)), end: Math.max(...days.map((d) => d.end)) } : null;
}
