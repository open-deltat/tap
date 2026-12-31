"use client";

import { useMemo, useState } from "react";
import type { Prepared } from "@open-deltat/examples/actions/handover";
import { isOpenAt, type BookingMode, type Opening } from "@open-deltat/examples/lib/booking-rules";
import { offeredTimes } from "@open-deltat/examples/lib/offered-times";
import { weekOf } from "@open-deltat/examples/lib/own-hours";
import { isList } from "@open-deltat/examples/lib/people-list";
import { dayKeyIn, pickerDateOf, type DayKey } from "@/components/booking/open-days";
import { formatPrice } from "@/components/booking/price";
import { FloorSurface, ItemShape, MarkShape } from "@/components/floor/floor-drawing";
import { useLocale } from "@/lib/use-locale";
import { cn } from "@/lib/utils";

const DAY_MS = 86_400_000;
const nextWeek = (today: DayKey): DayKey[] => Array.from({ length: 7 }, (_, i) => new Date(Date.parse(today) + (i + 1) * DAY_MS).toISOString().slice(0, 10));

const BY_HAND: Record<BookingMode, string | null> = { instant: null, request: "Each booking is confirmed by hand", soon: "Bookings at short notice are confirmed by hand" };

/** The booking page as its guests will see it: the days, the times and the room, with nothing to book. */
export function PagePreview({ calendar, turnoverMinutes, opening, label }: { calendar: Prepared; turnoverMinutes: number; opening: Opening; label: string }) {
  const { name, timezone, week, slotMinutes, priceCents, currency, bookingMode, floor } = calendar;
  const [today] = useState(() => dayKeyIn(Date.now(), timezone));
  const days = useMemo(() => {
    const isOpen = isOpenAt(opening, timezone);
    // On a list each has the times of their own hours, and a guest without a preference sees all of them.
    const weeks = isList(floor) ? floor.items.map((i) => weekOf({ week, floor }, i.id)) : [week];
    const timesOf = (day: DayKey) => weeks.flatMap((theirs) => offeredTimes({ week: theirs, timezone, slotMinutes, turnoverMinutes, fromDay: day, toDay: day })).filter((t) => isOpen(t.start));
    return nextWeek(today).map((day) => ({ day, times: [...new Map(timesOf(day).map((t) => [t.start, t])).values()].sort((a, b) => a.start - b.start) }));
  }, [today, week, floor, timezone, slotMinutes, turnoverMinutes, opening]);
  const [picked, setPicked] = useState<DayKey | null>(null);
  const open = days.filter((d) => d.times.length > 0);
  const shown = open.find((d) => d.day === picked) ?? open[0];

  const locale = useLocale();
  const clock = new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit", timeZone: timezone });
  const shortDay = new Intl.DateTimeFormat(locale, { weekday: "short" });
  const longDay = new Intl.DateTimeFormat(locale, { weekday: "long", month: "long", day: "numeric" });
  const facts = [`${slotMinutes} min`, floor && !priceCents ? null : formatPrice(priceCents, currency), BY_HAND[bookingMode]];

  return (
    <section aria-label={label} className="min-w-0 overflow-hidden rounded-3xl border border-dt-line bg-dt-surface shadow-dt-surface">
      <p className="border-b border-dt-line bg-dt-held-soft px-5 py-2.5 text-center text-[13px] font-medium text-dt-held-ink">{label}</p>
      <div className="flex flex-col gap-5 p-5 sm:p-6">
        <div>
          <p className="text-xl font-semibold tracking-tight text-balance text-dt-ink [overflow-wrap:anywhere]">{name}</p>
          <p className="mt-1 text-sm text-dt-ink-2">{facts.filter(Boolean).join(" · ")}</p>
        </div>
        {isList(floor) ? (
          <ul aria-label="People or rooms" className="flex flex-wrap gap-1.5">
            {floor.items.map(({ id, name: called }) => (
              <li key={id} className="rounded-full bg-dt-sunken px-3 py-1.5 text-sm font-medium text-dt-ink [overflow-wrap:anywhere]">
                {called}
              </li>
            ))}
          </ul>
        ) : null}
        {shown ? (
          <>
            <div role="group" aria-label="Day" className="grid grid-cols-7 gap-1.5">
              {days.map(({ day, times }) => (
                <button
                  key={day}
                  type="button"
                  aria-pressed={day === shown.day}
                  aria-label={`${longDay.format(pickerDateOf(day))}${times.length === 0 ? ", closed" : ""}`}
                  disabled={times.length === 0}
                  onClick={() => setPicked(day)}
                  className={cn(
                    "flex min-h-14 flex-col items-center justify-center rounded-xl text-[12.5px] outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-dt-ink/30 disabled:text-dt-ink-3 motion-reduce:transition-none",
                    day === shown.day ? "bg-dt-ink text-dt-on-ink" : "enabled:bg-dt-sunken enabled:text-dt-ink enabled:hover:bg-dt-line-strong"
                  )}
                >
                  {shortDay.format(pickerDateOf(day))}
                  <span className="text-[15px] font-semibold tabular-nums">{pickerDateOf(day).getDate()}</span>
                </button>
              ))}
            </div>
            <div>
              <p className="mb-2 text-sm font-medium text-dt-ink">{longDay.format(pickerDateOf(shown.day))}</p>
              <ul className="grid max-h-56 grid-cols-3 gap-2 overflow-y-auto sm:grid-cols-4">
                {shown.times.map((t) => (
                  <li key={t.start} className="rounded-lg border border-dt-line px-2 py-2 text-center text-sm font-medium tabular-nums text-dt-ink">
                    {clock.format(t.start)}
                  </li>
                ))}
              </ul>
            </div>
          </>
        ) : (
          <p className="py-6 text-center text-sm text-dt-ink-2">No opening hours yet.</p>
        )}
        {floor && !isList(floor) ? (
          // Nothing is pressed here, so the whole room fits instead of scrolling.
          <FloorSurface room={floor} drawn={floor} label={`Floor plan of ${name}`} style={{ minWidth: 0 }}>
            {floor.marks.map((mark, i) => (
              <MarkShape key={i} mark={mark} />
            ))}
            {floor.items.map((item) => (
              <ItemShape key={item.id} item={item} tone="free" pressLabel={item.name} />
            ))}
          </FloorSurface>
        ) : null}
      </div>
    </section>
  );
}
