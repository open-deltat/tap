import { expandRecurrence, type DeltaT } from "@open-deltat/client";
import { dateRangeInZone, weekToRanges, type WeekHours } from "../examples/builder/schedule";
import { validateWeek, type Outcome } from "./bookable-service";
import { daysToOpen, type Ruled } from "./booking-rules";
import { freeTime } from "./free-time";
import { openWeek, weekOf, withOwnHours } from "./own-hours";
import { isList } from "./people-list";
import type { BookableRecord } from "./public-bookables";
import type { Slot } from "./slots";

// Writing a calendar's weekly hours into deltat, and those of each person or room on it.
//
// deltat takes hours for somebody only while the calendar above them is free: open, and not closed for
// once. So the calendar gets the hours of all of them together, first. Somebody without hours of their
// own would then be open whenever anybody is, so as soon as one has some, all get theirs written. What
// is closed for once is left out of them, and they are written again when it opens (closed-times.ts).

const AT_ONCE = 5;

/**
 * The open-hour rules a weekly pattern means, from the calendar's today as far ahead as it is booked.
 * The one expansion a save, a change of the booking rules and the daily roll-forward use, so they
 * cannot disagree on what a pattern means. Throws if the recurrence cannot be expanded.
 */
function openHourSegments(week: WeekHours, calendar: Ruled, now: number): Slot[] {
  const timeZone = calendar.timezone;
  const { fromDate, toDate } = dateRangeInZone(now, timeZone, daysToOpen(calendar, now));
  return weekToRanges(week)
    .flatMap(({ dow, startTime, endTime }) => expandRecurrence({ daysOfWeek: [dow], startTime, endTime, fromDate, toDate, timeZone, blocking: false }))
    .map((s) => ({ start: s.start, end: s.end }));
}

const within = (spans: readonly Slot[], limits: readonly Slot[]): Slot[] =>
  spans.flatMap((s) =>
    limits.flatMap((l) => {
      const [start, end] = [Math.max(s.start, l.start), Math.min(s.end, l.end)];
      return end > start ? [{ start, end }] : [];
    })
  );

/** deltat writes one resource's rules one after the other, but several resources' side by side. Not all, which would leave everybody else without a connection. */
async function someAtOnce<T>(items: readonly T[], write: (item: T) => Promise<unknown>): Promise<void> {
  const waiting = [...items];
  const next = async (): Promise<void> => {
    for (let item = waiting.shift(); item !== undefined; item = waiting.shift()) await write(item);
  };
  await Promise.all(Array.from({ length: AT_ONCE }, next));
}

/**
 * The record's hours as open-hour rules in deltat, instead of those there. Never on one that stays
 * closed (notOpenYet). `had` says that somebody on it had hours of their own until now. Only in the
 * calendar's queue (calendar-writes.ts), or something could be closed in between.
 */
export async function writeOpenHours(dt: DeltaT, record: BookableRecord, now: number, had = false): Promise<Outcome<null>> {
  const { id, floor } = record;
  const ofAll = openWeek(record);
  if (weekToRanges(ofAll).length > 0) {
    // Of all together there can be more blocks than one week may have, so each is asked by itself.
    for (const week of withOwnHours(floor) ? floor.items.map((i) => weekOf(record, i.id)) : [record.week]) {
      const checked = validateWeek(week);
      if (!checked.ok) return checked;
    }
  }
  const segmentsOf = (week: WeekHours) => openHourSegments(week, record, now);
  let everybody: Slot[];
  try {
    everybody = segmentsOf(ofAll);
  } catch (err) {
    console.error("open hours expansion failed:", err);
    return { ok: false, error: "Those hours could not be turned into a schedule. Check the times." };
  }
  await dt.rules.replaceOpenHours(id, everybody);
  if (withOwnHours(floor)) {
    const span = { start: Math.min(...everybody.map((s) => s.start)), end: Math.max(...everybody.map((s) => s.end)) };
    const free = everybody.length > 0 ? ((await freeTime(dt, [{ id, capacity: 1, bufferAfter: null }], span, now))[id] ?? []) : [];
    await someAtOnce(floor.items, (item) => dt.rules.replaceOpenHours(item.id, within(segmentsOf(weekOf(record, item.id)), free)));
  } else if (had && isList(floor)) {
    // Without rules of their own they are open when the calendar is.
    await someAtOnce(floor.items, (item) => dt.rules.replaceOpenHours(item.id, []));
  }
  return { ok: true, value: null };
}
