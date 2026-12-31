import { expandRecurrence } from "@open-deltat/client";
import { dt } from "./deltat";

/**
 * Replace the open hours of a demo calendar: every rule that opens time goes, and the ranges of each
 * weekday are written out between the two dates. Closed times and bookings stay.
 */
export async function setWeeklyAvailability(input: {
  resourceId: string;
  ranges: readonly { dow: number; startTime: string; endTime: string }[];
  fromDate: string;
  toDate: string;
}): Promise<number> {
  const segments = input.ranges.flatMap((range) =>
    expandRecurrence({
      daysOfWeek: [range.dow],
      startTime: range.startTime,
      endTime: range.endTime,
      fromDate: input.fromDate,
      toDate: input.toDate,
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      blocking: false,
    })
  );
  return (await dt.rules.replaceOpenHours(input.resourceId, segments)).length;
}
