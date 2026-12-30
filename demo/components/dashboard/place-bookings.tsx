"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { getCalendar } from "@open-deltat/examples/actions/my-bookables";
import { Button } from "@open-deltat/examples/components/ui/button";
import { LabeledTimeline } from "@open-deltat/examples/components/labeled-timeline";
import type { FloorItem } from "@open-deltat/examples/lib/floor-plan";
import type { Place } from "@open-deltat/examples/lib/place-times";
import type { HeldSpan } from "@open-deltat/examples/lib/schedule-diff";
import { dayKeyIn, pickerDateOf } from "@/components/booking/open-days";
import { FloorSurface, ItemShape, MarkShape, type ItemTone } from "@/components/floor/floor-drawing";
import { cn } from "@/lib/utils";
import { dayFromToday, dayView, timesOnDay } from "./day-view";
import { liveBooking, type LiveBooking } from "./live-booking";

// The owner's evening: the room at one time with who sits where, and under it the whole day, one row
// for each table.

/** The live bridge follows one resource and a place has hundreds, so this asks instead. */
const REFRESH_MS = 10_000;
/** More rows than this and only those with a booking are listed. */
const MAX_EMPTY_ROWS = 40;

type HeldItem = HeldSpan & { resourceId: string };
type Span = { start: number; end: number };
const during = (a: Span, b: Span) => a.start < b.end && a.end > b.start;

export function PlaceBookings({ place, initialBookings, initialHolds }: { place: Place; initialBookings: LiveBooking[]; initialHolds: HeldItem[] }) {
  const { floor, timezone, week } = place;
  const [bookings, setBookings] = useState(initialBookings);
  const [holds, setHolds] = useState(initialHolds);
  const [dayOffset, setDayOffset] = useState(0);
  const [chosen, setChosen] = useState<number | null>(null);
  const [openItem, setOpenItem] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());

  const refresh = useCallback(async () => {
    const fresh = await getCalendar(place.id).catch(() => null); // keep what is shown; the next round asks again
    setNow(Date.now());
    if (!fresh?.ok) return;
    setBookings(fresh.value.bookings.map(liveBooking));
    setHolds(fresh.value.holds);
  }, [place.id]);
  useEffect(() => {
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") void refresh();
    }, REFRESH_MS);
    return () => clearInterval(timer);
  }, [refresh]);

  const day = dayFromToday(now, timezone, dayOffset);
  const times = useMemo(
    () => timesOnDay(day, timezone, week, place.slotMinutes * 60_000, floor.turnoverMinutes * 60_000),
    [day, timezone, week, place.slotMinutes, floor.turnoverMinutes]
  );
  // Without a choice: what is on now, else what comes next, else the day's last.
  const time = times.find((t) => t.start === chosen) ?? times.find((t) => t.end > now) ?? times.at(-1) ?? null;

  const clock = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit", timeZone: timezone });
  const dayLabel = new Intl.DateTimeFormat(undefined, { weekday: "long", day: "numeric", month: "long" }).format(pickerDateOf(day));
  const who = (b: LiveBooking) => b.name ?? "Booked";

  const at = (item: FloorItem): { tone: ItemTone; note: string | null } => {
    if (!time) return { tone: "quiet", note: null };
    const booking = bookings.find((b) => b.resourceId === item.id && during(b, time));
    if (booking) return { tone: "picked", note: who(booking) };
    const held = holds.some((h) => h.resourceId === item.id && h.expiresAt > now && during(h, time));
    return held ? { tone: "held", note: "booking…" } : { tone: "quiet", note: null };
  };
  const states = floor.items.map((item) => ({ item, ...at(item) }));
  const bookedNow = states.filter((s) => s.tone === "picked");
  const guests = bookedNow.reduce((sum, s) => sum + s.item.people, 0);

  const view = dayView(day, timezone, week, bookings, holds);
  const onItem = <T extends { resourceId: string }>(spans: readonly T[], id: string) => spans.filter((s) => s.resourceId === id);
  const rows = floor.items
    .filter((item) => floor.items.length <= MAX_EMPTY_ROWS || onItem(view.bookings, item.id).length > 0)
    .map((item) => ({
      label: item.name,
      boxes: [
        ...onItem(view.bookings, item.id).map((b) => ({ start: b.start, end: b.end, color: "emerald" as const, text: who(b) })),
        ...onItem(view.holds, item.id).map((h) => ({ start: h.start, end: h.end, color: "amber" as const, text: "booking…" })),
      ],
    }));

  const opened = floor.items.find((i) => i.id === openItem);
  const list = opened ? onItem(view.bookings, opened.id).sort((a, b) => a.start - b.start) : [];

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <div className="flex items-center gap-1">
          <Button variant="ghost" size="icon" className="max-sm:size-11" onClick={() => setDayOffset((d) => d - 1)} aria-label="Previous day">
            <ChevronLeft />
          </Button>
          <span className="min-w-44 text-center text-sm font-medium" aria-live="polite">
            {day === dayKeyIn(now, timezone) ? "Today, " : ""}
            {dayLabel}
          </span>
          <Button variant="ghost" size="icon" className="max-sm:size-11" onClick={() => setDayOffset((d) => d + 1)} aria-label="Next day">
            <ChevronRight />
          </Button>
        </div>
        <div role="group" aria-label="Time" className="flex min-w-0 gap-2 overflow-x-auto p-1 [scrollbar-width:none]">
          {times.map((t) => (
            <button
              key={t.start}
              type="button"
              aria-pressed={t === time}
              onClick={() => setChosen(t.start)}
              className={cn(
                "h-11 shrink-0 rounded-md border px-3 text-sm font-medium tabular-nums transition-colors outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 sm:h-9",
                t === time ? "border-dt-ink bg-dt-ink text-dt-on-ink" : "border-dt-line-strong text-dt-ink hover:bg-dt-sunken"
              )}
            >
              {clock.format(t.start)}
            </button>
          ))}
        </div>
      </div>

      {time ? (
        <div className="grid grid-cols-[minmax(0,1fr)] gap-4 lg:grid-cols-[minmax(0,1fr)_17rem] lg:items-start">
          <div className="rounded-2xl border border-dt-line bg-dt-surface p-3 sm:p-5">
            <FloorSurface plan={floor} items={floor.items} label={`${place.name} at ${clock.format(time.start)}`}>
              {floor.marks.map((mark, i) => (
                <MarkShape key={i} mark={mark} />
              ))}
              {states.map(({ item, tone, note }) => (
                <ItemShape
                  key={item.id}
                  item={item}
                  tone={tone}
                  // A seat has no room for a second line.
                  note={Math.min(item.width, item.height) >= 2 ? note : null}
                  ring={item.id === openItem}
                  pressLabel={`${item.name}, ${note ?? "free"}`}
                  onPress={() => setOpenItem((open) => (open === item.id ? null : item.id))}
                />
              ))}
            </FloorSurface>
          </div>
          <div className="flex flex-col gap-3 text-sm" aria-live="polite">
            {opened ? (
              <>
                <h3 className="text-lg font-semibold tracking-tight text-dt-ink">{opened.name}</h3>
                {list.length === 0 ? <p className="text-dt-ink-2">No bookings this day.</p> : null}
                <ul className="flex flex-col gap-3">
                  {list.map((b) => (
                    <li key={b.id} className="[overflow-wrap:anywhere]">
                      <p className="font-medium tabular-nums text-dt-ink">
                        {clock.format(b.start)} to {clock.format(b.end)}
                      </p>
                      <p className="text-dt-ink-2">{who(b)}</p>
                      {b.email ? <p className="text-dt-ink-3">{b.email}</p> : null}
                    </li>
                  ))}
                </ul>
              </>
            ) : (
              <>
                <p className="text-lg font-semibold tracking-tight tabular-nums text-dt-ink">
                  {bookedNow.length} of {floor.items.length} booked at {clock.format(time.start)}
                </p>
                {guests > bookedNow.length ? <p className="text-dt-ink-2">Places for {guests} people</p> : null}
              </>
            )}
          </div>
        </div>
      ) : (
        <p className="rounded-2xl border border-dashed border-dt-line-strong px-4 py-10 text-center text-sm text-dt-ink-2">
          Closed this day. Set open hours in the Availability tab.
        </p>
      )}

      {time && rows.length > 0 ? (
        // Names and hours need their width, so a phone scrolls the timetable sideways.
        <div className="overflow-x-auto">
          <div className="min-w-[36rem]">
            <LabeledTimeline axisStart={view.axisStart} axisEnd={view.axisEnd} rows={rows} ticks={view.ticks} labelWidth={96} />
          </div>
        </div>
      ) : null}
    </div>
  );
}
