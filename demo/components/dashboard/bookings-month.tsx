"use client";

import { useMemo } from "react";
import {
  CalendarBody,
  CalendarDate,
  CalendarDatePagination,
  CalendarHeader,
  CalendarLabel,
  CalendarProvider,
  type Feature,
} from "@open-deltat/examples/components/ui/kibo-ui/calendar";
import { dayKeyIn, keyOfPickerDate, pickerDateOf, type DayKey } from "@/components/booking/open-days";
import { useLocale } from "@/lib/use-locale";

// The month overview: every booking as an item in its day cell, Google-Calendar style. Clicking a
// day drops into that day's timeline, so this is the "where is my month at a glance" view and the
// day view stays the detail. Built on the kibo calendar the examples already use.

export interface MonthBooking {
  id: string;
  start: number;
  end: number;
  /** Who booked, from booking-details; null when no one is on record. */
  name: string | null;
}

const BOOKED = { id: "booked", name: "Booked", color: "#10b981" } as const;

export function BookingsMonth({
  bookings,
  timezone,
  onSelectDay,
}: {
  bookings: MonthBooking[];
  timezone: string;
  onSelectDay: (day: DayKey) => void;
}) {
  const locale = useLocale();
  const time = useMemo(
    () => new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit", timeZone: timezone }),
    [locale, timezone]
  );

  const features: Feature[] = useMemo(
    () =>
      // The grid files an item under its date in the browser's zone, so it is given the calendar's
      // date. Sorted here, because every item of a day then has the same date.
      [...bookings]
        .sort((a, b) => a.start - b.start)
        .map((b) => ({
          id: b.id,
          name: `${time.format(b.start)} ${b.name ?? "Booked"}`,
          startAt: pickerDateOf(dayKeyIn(b.start, timezone)),
          endAt: pickerDateOf(dayKeyIn(b.end, timezone)),
          status: BOOKED,
        })),
    [bookings, time, timezone]
  );

  return (
    <CalendarProvider startDay={1} className="rounded-lg border p-3">
      <CalendarDate>
        <CalendarLabel className="text-foreground" />
        <CalendarDatePagination />
      </CalendarDate>
      <CalendarHeader />
      <CalendarBody features={features} onSelectDay={(date) => onSelectDay(keyOfPickerDate(date))}>
        {/* CalendarBody maps over a day's features and calls this without adding a key, so the
            element it returns has to carry one itself. */}
        {({ feature }) => (
          <div key={feature.id} className="flex items-center gap-1.5 truncate text-xs">
            <span className="size-1.5 shrink-0 rounded-full" style={{ backgroundColor: feature.status.color }} />
            <span className="truncate">{feature.name}</span>
          </div>
        )}
      </CalendarBody>
    </CalendarProvider>
  );
}
