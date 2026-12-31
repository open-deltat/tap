import { DOW_ORDER, minutesOf, type TimeRange, type WeekHours } from "../examples/builder/schedule";

// Opening hours the way an owner thinks of them, and the steps the hours editor offers. deltat's week
// ends every range at midnight, so a bar open until two is two ranges on two days there; here it is one.

/** Minutes after midnight of the day it opens. `to` is past 24 * 60 when it closes the next morning. */
export interface Hours {
  readonly from: number;
  readonly to: number;
}
/** 0 = Sunday, as in WeekHours. */
export type DayHours = Readonly<Record<number, readonly Hours[]>>;

const HOUR = 60;
export const DAY = 24 * HOUR;
export const ALL_DAY: Hours = { from: 0, to: DAY };
/** Where a night ends: what opens at midnight and goes on after this is a day of its own. */
const LATEST_NIGHT = 12 * HOUR;
const STEP = 15;
/** Shorter than this, two halves with an hour between them are not worth offering. */
const WORTH_A_BREAK = 3 * HOUR;

const OFFICE: Hours = { from: 9 * HOUR, to: 17 * HOUR };

export const nextDay = (dow: number) => (dow + 1) % 7;
const dayBefore = (dow: number) => (dow + 6) % 7;
export const hoursOf = (days: DayHours, dow: number): readonly Hours[] => days[dow] ?? [];

const pad = (n: number) => String(n).padStart(2, "0");
/** 1320 as "22:00", the end of the day as "24:00", and 1560 as "02:00". */
export const clockOf = (minutes: number): string => {
  const ofDay = minutes > DAY ? minutes - DAY : minutes;
  return `${pad(Math.floor(ofDay / HOUR))}:${pad(ofDay % HOUR)}`;
};

const sorted = (hours: readonly Hours[]) => [...hours].sort((a, b) => a.from - b.from);

function readRange({ start, end }: TimeRange): Hours[] {
  const from = minutesOf(start);
  const to = minutesOf(end);
  // A range that is empty is closed for everybody who books, so it is not shown as open.
  if (from === null || to === null || from === to) return [];
  return [{ from, to: to < from ? to + DAY : to }];
}

export function readWeek(week: WeekHours): DayHours {
  const days = DOW_ORDER.map((dow) => [dow, sorted((week[dow] ?? []).flatMap(readRange))] as const);
  const read = new Map(days);
  /** The hours after midnight that belong to the evening before. */
  const nightOf = (dow: number): Hours | undefined => {
    const evening = read.get(dow)?.at(-1);
    const night = read.get(nextDay(dow))?.[0];
    return evening?.to === DAY && evening.from > 0 && night?.from === 0 && night.to < evening.from && night.to <= LATEST_NIGHT ? night : undefined;
  };
  return Object.fromEntries(
    days.map(([dow, hours]) => {
      const night = nightOf(dow);
      const own = nightOf(dayBefore(dow)) ? hours.slice(1) : hours;
      return [dow, night ? own.map((h) => (h.to === DAY ? { from: h.from, to: DAY + night.to } : h)) : own];
    })
  );
}

/** Ranges that overlap are one. Two that only touch stay two, as they were entered. */
const joined = (hours: readonly Hours[]): readonly Hours[] =>
  sorted(hours).reduce<readonly Hours[]>((before, h) => {
    const last = before.at(-1);
    return last && h.from < last.to ? [...before.slice(0, -1), { from: last.from, to: Math.max(last.to, h.to) }] : [...before, h];
  }, []);

/** As deltat keeps it: what goes past midnight is cut there, and the rest is on the next day. */
export function writeWeek(days: DayHours): WeekHours {
  return Object.fromEntries(
    DOW_ORDER.map((dow) => {
      const nights = hoursOf(days, dayBefore(dow)).flatMap((h) => (h.to > DAY ? [{ from: 0, to: h.to - DAY }] : []));
      const own = hoursOf(days, dow).map((h) => ({ from: h.from, to: Math.min(h.to, DAY) }));
      return [dow, joined([...nights, ...own]).map((h) => ({ start: clockOf(h.from), end: clockOf(h.to) }))];
    })
  );
}

/** What a range can fill without running into the ones around it. */
function room(days: DayHours, dow: number, i: number): Hours {
  const hours = hoursOf(days, dow);
  const nightBefore = Math.max(0, (hoursOf(days, dayBefore(dow)).at(-1)?.to ?? 0) - DAY);
  return {
    from: hours[i - 1]?.to ?? nightBefore,
    to: hours[i + 1]?.from ?? DAY + Math.min(LATEST_NIGHT, hoursOf(days, nextDay(dow))[0]?.from ?? LATEST_NIGHT),
  };
}

/** Every quarter of an hour, and the time that is set now, which can be any minute when an agent set it. */
const steps = (from: number, to: number, now: number): readonly number[] => {
  const first = Math.ceil(from / STEP) * STEP;
  const quarters = Array.from({ length: Math.max(0, Math.floor((to - first) / STEP) + 1) }, (_, i) => first + i * STEP);
  return quarters.includes(now) ? quarters : [...quarters, now].sort((a, b) => a - b);
};

export function openingTimes(days: DayHours, dow: number, i: number): readonly number[] {
  const { from, to } = room(days, dow, i);
  return steps(from, Math.min(to, DAY) - STEP, hoursOf(days, dow)[i]?.from ?? from);
}

/** All day from midnight, or until just before it opens again: 11:00 to 11:00 would read as nothing. */
const longest = (from: number) => (from === 0 ? DAY : from + DAY - STEP);

export function closingTimes(days: DayHours, dow: number, i: number): readonly number[] {
  const range = hoursOf(days, dow)[i];
  if (!range) return [];
  return steps(range.from + 1, Math.min(room(days, dow, i).to, longest(range.from)), range.to);
}

/** The only range of a day, with no night running into it, can be all of it. */
export const canBeAllDay = (days: DayHours, dow: number): boolean => hoursOf(days, dow).length === 1 && room(days, dow, 0).from === 0;

export const withDay = (days: DayHours, dow: number, hours: readonly Hours[]): DayHours => ({ ...days, [dow]: hours });

const withRange = (days: DayHours, dow: number, i: number, range: Hours) => withDay(days, dow, hoursOf(days, dow).with(i, range));

/** Opening after it closes moves the closing along, by as much as it was open before. */
export function openAt(days: DayHours, dow: number, i: number, from: number): DayHours {
  const range = hoursOf(days, dow)[i];
  if (!range) return days;
  const to = range.to > from ? range.to : Math.min(from + range.to - range.from, room(days, dow, i).to);
  return withRange(days, dow, i, { from, to: Math.min(to, longest(from)) });
}

export function closeAt(days: DayHours, dow: number, i: number, to: number): DayHours {
  const range = hoursOf(days, dow)[i];
  return range ? withRange(days, dow, i, { from: range.from, to }) : days;
}

export const removeRange = (days: DayHours, dow: number, i: number): DayHours => withDay(days, dow, hoursOf(days, dow).toSpliced(i, 1));

/** A closed day opens as the open day before it does. */
export function openLikeOthers(days: DayHours, dow: number): readonly Hours[] {
  const before = Array.from({ length: 6 }, (_, i) => hoursOf(days, (dow + 6 - i) % 7)).find((hours) => hours.length > 0);
  return before ?? [OFFICE];
}

/**
 * A second range on a day. Whoever wants one mostly closes over lunch or in the afternoon, so the
 * longest range gets an hour's break in its middle. A short day gets an hour more later on instead.
 */
export function addRange(days: DayHours, dow: number): { days: DayHours; adds: "break" | "hours" } | null {
  const hours = hoursOf(days, dow);
  const widest = hours.reduce<Hours | null>((best, h) => (best && best.to - best.from >= h.to - h.from ? best : h), null);
  const last = hours.at(-1);
  if (!widest || !last) return null;
  const pause = Math.floor(((widest.from + widest.to) / 2 - HOUR / 2) / HOUR) * HOUR;
  if (widest.to - widest.from >= WORTH_A_BREAK && pause + HOUR < DAY) {
    const halves = [{ from: widest.from, to: pause }, { from: pause + HOUR, to: widest.to }];
    return { days: withDay(days, dow, hours.flatMap((h) => (h === widest ? halves : [h]))), adds: "break" };
  }
  const later = { from: last.to + HOUR, to: last.to + 2 * HOUR };
  if (later.to > DAY) return null;
  return { days: withDay(days, dow, [...hours, later]), adds: "hours" };
}

/** The same hours on other days. Written and read again, so that a night that runs into the next morning joins it. */
export const copyDay = (days: DayHours, from: number, to: readonly number[]): DayHours =>
  readWeek(writeWeek({ ...days, ...Object.fromEntries(to.map((dow) => [dow, hoursOf(days, from)])) }));

/** Times for the picker, an hour to a row. `morning` is said above those after midnight. */
export const timeOptions = (times: readonly number[], morning: string) =>
  times.map((m) => ({ value: m, label: clockOf(m), column: Math.floor((m % HOUR) / STEP), group: m > DAY ? morning : undefined }));

export const sameHours = (a: readonly Hours[], b: readonly Hours[]): boolean =>
  a.length === b.length && a.every((h, i) => h.from === b[i]?.from && h.to === b[i]?.to);
