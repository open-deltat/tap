import { DOW_LABEL, DOW_ORDER, type WeekHours } from "@open-deltat/examples/builder/schedule";

/** "Mon to Fri, 09:00 to 17:00". Days in a row with the same hours are said once. */
export const sayWeek = (week: WeekHours): string => {
  const days = DOW_ORDER.map((d) => ({ day: DOW_LABEL[d], hours: (week[d] ?? []).map((r) => `${r.start} to ${r.end}`).join(", ") })).filter((d) => d.hours !== "");
  const runs = days.reduce<{ first: string; last: string; hours: string }[]>((all, d) => {
    const run = all.at(-1);
    return run?.hours === d.hours ? [...all.slice(0, -1), { ...run, last: d.day }] : [...all, { first: d.day, last: d.day, hours: d.hours }];
  }, []);
  return runs.length === 0 ? "Closed every day" : runs.map((r) => `${r.first === r.last ? r.first : `${r.first} to ${r.last}`}, ${r.hours}`).join("; ");
};
