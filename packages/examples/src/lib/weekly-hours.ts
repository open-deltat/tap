import { DOW_LABEL, DOW_ORDER, weekToRanges, type WeekHours } from "../examples/builder/schedule";

// The week as create_calendar takes it, by the names of the days, to and from the week the site keeps
// (0 = Sunday), and the week in words. Pure, so the browser can ask too.

export const DAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"] as const;

export type NamedWeek = { [Day in (typeof DAYS)[number]]?: { from: string; to: string }[] };

export const toWeek = (hours: NamedWeek): WeekHours =>
  Object.fromEntries(
    DAYS.flatMap((day, dow) => {
      const blocks = hours[day];
      return blocks ? [[dow, blocks.map((b) => ({ start: b.from, end: b.to }))]] : [];
    })
  );

/** Closed days are left out, as somebody writes it. */
export const fromWeek = (week: WeekHours): NamedWeek =>
  Object.fromEntries(
    DAYS.flatMap((day, dow) => {
      const blocks = week[dow];
      return blocks?.length ? [[day, blocks.map((b) => ({ from: b.start, to: b.end }))]] : [];
    })
  );

/** "Mon to Fri 09:00 to 17:00, Sat 10:00 to 12:00", or that it is never open. */
export const weekInWords = (week: WeekHours): string => weekLines(week).join(", ");

/** The same with the days that share their hours apart, for a line each. */
export function weekLines(week: WeekHours): string[] {
  const open = weekToRanges(week);
  const days = DOW_ORDER.flatMap((dow) => {
    const blocks = open.filter((r) => r.dow === dow).map((r) => `${r.startTime} to ${r.endTime}`);
    return blocks.length > 0 ? [{ dow, hours: blocks.join(" and ") }] : [];
  });
  const sameHours = [...new Set(days.map((d) => d.hours))].map((hours) => ({ hours, dows: days.filter((d) => d.hours === hours).map((d) => d.dow) }));
  if (sameHours.length === 0) return ["Closed all week"];
  return sameHours.map(({ hours, dows }) => `${daysInWords(dows)} ${hours === "00:00 to 24:00" ? "around the clock" : hours}`);
}

function daysInWords(dows: readonly number[]): string {
  if (dows.length === DOW_ORDER.length) return "Every day";
  const places = dows.map((dow) => DOW_ORDER.indexOf(dow));
  const [first = 0] = places;
  const inARow = places.every((place, i) => place === first + i);
  const names = dows.map((dow) => DOW_LABEL[dow]);
  return inARow && names.length > 2 ? `${names[0]} to ${names.at(-1)}` : new Intl.ListFormat("en-GB").format(names);
}
