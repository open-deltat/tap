"use server";

import { dt } from "../../lib/deltat";
import { createVenue, findRootByName, baseMs, coveredThrough } from "../../actions/seed-helpers";
import { setWeeklyAvailability } from "../../lib/demo-hours";
import { DemoWeek, readDemo } from "../../lib/demo-limits";
import { spendDemo } from "../../lib/spend-demo";
import { weekProblem, weekToRanges, builderDateRange, type WeekHours } from "./schedule";
import { BUFFER_MINUTES, DEFAULT_WEEK, NAME, SLOT_MINUTES } from "./structure";

// One calendar the builder edits. Starts with the default weekday 9-to-5 schedule so the page has
// something real to show on first load; saving in the UI replaces it with whatever you set.
export async function ensureBuilderCalendar(): Promise<string> {
  const existing = await findRootByName(NAME);
  const id = existing ?? (await createVenue(NAME, { slotMinutes: SLOT_MINUTES, bufferMinutes: BUFFER_MINUTES })).id;

  // These hours are the one thing on the site a visitor is invited to overwrite, so topping them
  // up would clobber whatever they just saved. Step in only once the window has lapsed entirely,
  // where there is no edit left to preserve and the page would otherwise render nothing.
  if (existing && coveredThrough(await dt.rules.get(id)) > baseMs()) return id;

  const { fromDate, toDate } = builderDateRange();
  await setWeeklyAvailability({ resourceId: id, ranges: weekToRanges(DEFAULT_WEEK), fromDate, toDate });
  return id;
}

/** Saves a visitor's week on the builder's own calendar, for the next four weeks. Returns how many rules that made. */
export async function saveBuilderWeek(input: WeekHours): Promise<number> {
  const week = readDemo(DemoWeek, input);
  const problem = weekProblem(week);
  if (problem !== null) throw new Error(problem);
  const ranges = weekToRanges(week);
  await spendDemo(Math.max(1, ranges.length));
  return setWeeklyAvailability({ resourceId: await ensureBuilderCalendar(), ranges, ...builderDateRange() });
}
