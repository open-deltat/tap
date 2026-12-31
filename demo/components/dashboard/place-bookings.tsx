"use client";

import { useEffect, useMemo, useState } from "react";
import { X } from "lucide-react";
import { Button } from "@open-deltat/examples/components/ui/button";
import { LabeledTimeline } from "@open-deltat/examples/components/labeled-timeline";
import type { ClosedTime } from "@open-deltat/examples/lib/closed-times";
import type { FloorItem } from "@open-deltat/examples/lib/floor-plan";
import { offeredTimes } from "@open-deltat/examples/lib/offered-times";
import type { DrawnPlace } from "@open-deltat/examples/lib/place-times";
import { dayKeyIn } from "@/components/booking/open-days";
import { FloorSurface, ItemShape, MarkShape, type ItemTone } from "@/components/floor/floor-drawing";
import { PHONE_SHEET, keepInView } from "@/components/floor/phone-sheet";
import { useLocale } from "@/lib/use-locale";
import { cn } from "@/lib/utils";
import { BEFORE_PLAN, BookedList, whoBooked } from "./booked-list";
import { BookingsMonth } from "./bookings-month";
import { ClosedForOnce, during } from "./closed-for-once";
import { DayOrMonth, type ViewMode } from "./day-or-month";
import { DayStep } from "./day-step";
import { dayFromToday, dayView, offsetFromToday } from "./day-view";
import type { LiveBooking } from "./live-booking";
import { usePlaceBookings, type HeldItem } from "./use-place-bookings";

// The owner's evening: the room at one time with who sits where, and under it the whole day, one row
// for each table.

/** More rows than this and only those with a booking are listed. */
const MAX_EMPTY_ROWS = 40;

type Span = { start: number; end: number };

export function PlaceBookings({
  place,
  initialBookings,
  initialHolds,
  initialClosed,
  initialTime,
  initialTable,
  mailOn,
}: {
  place: DrawnPlace;
  /** When the time to show first begins. Null shows what is on now. */
  initialTime: number | null;
  /** The name of the table that is open from the start. */
  initialTable: string | undefined;
  initialBookings: LiveBooking[];
  initialHolds: HeldItem[];
  initialClosed: ClosedTime[];
  /** This site sends messages to guests. */
  mailOn: boolean;
}) {
  const { floor, timezone, week } = place;
  const { bookings, holds, closed, now, refresh } = usePlaceBookings(place.id, { bookings: initialBookings, holds: initialHolds, closed: initialClosed });
  const [dayOffset, setDayOffset] = useState(() => (initialTime === null ? 0 : offsetFromToday(Date.now(), timezone, dayKeyIn(initialTime, timezone))));
  const [mode, setMode] = useState<ViewMode>("day");
  const [chosen, setChosen] = useState(initialTime);
  const [openItem, setOpenItem] = useState<string | null>(() => floor.items.find((i) => i.name === initialTable)?.id ?? null);

  const day = dayFromToday(now, timezone, dayOffset);
  const times = useMemo(
    () => offeredTimes({ week, timezone, slotMinutes: place.slotMinutes, turnoverMinutes: floor.turnoverMinutes, fromDay: day, toDay: day }),
    [day, timezone, week, place.slotMinutes, floor.turnoverMinutes]
  );
  // Without a choice: what is on now, else what comes next, else the day's last.
  const time = times.find((t) => t.start === chosen) ?? times.find((t) => t.end > now) ?? times.at(-1) ?? null;

  const locale = useLocale();
  const clock = new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: timezone });

  /** Closed for once at that time: everything, or this one table. */
  const isClosed = (span: Span, itemId?: string) => closed.some((c) => (c.resourceId === place.id || c.resourceId === itemId) && during(c, span));

  /** Booked on the calendar itself, which keeps that time from everything drawn. */
  const isFromBefore =(b: LiveBooking) => b.resourceId === place.id;

  /** Its colour, what is written on it, and the same in words. */
  const at = (item: FloorItem): { tone: ItemTone; note: string | null; state: string } => {
    const free = { tone: "quiet", note: null, state: "Free" } as const;
    if (!time) return free;
    const booking = bookings.find((b) => b.drawn && b.resourceId === item.id && during(b, time));
    if (booking) return { tone: "picked", note: whoBooked(booking), state: "Booked" };
    const held = holds.some((h) => h.resourceId === item.id && h.expiresAt > now && during(h, time));
    if (held) return { tone: "held", note: "booking…", state: "Being booked" };
    if (isClosed(time, item.id)) return { tone: "taken", note: "closed", state: "Closed" };
    return bookings.some((b) => b.drawn && isFromBefore(b) && during(b, time)) ? { tone: "taken", note: "not offered", state: "Not offered" } : free;
  };
  const states = floor.items.map((item) => ({ item, ...at(item) }));
  const bookedAt = (span: Span) => floor.items.filter((item) => bookings.some((b) => b.drawn && b.resourceId === item.id && during(b, span))).length;
  const bookedNow = states.filter((s) => s.tone === "picked");
  const guests = bookedNow.reduce((sum, s) => sum + s.item.people, 0);

  const view = dayView(day, timezone, week, bookings, holds);
  const onItem = <T extends { resourceId: string }>(spans: readonly T[], id: string) => spans.filter((s) => s.resourceId === id);
  const before = view.bookings.some(isFromBefore) ? [{ id: place.id, name: BEFORE_PLAN }] : [];
  const rows = [...before, ...floor.items]
    .filter((item) => floor.items.length <= MAX_EMPTY_ROWS || onItem(view.bookings, item.id).length > 0)
    .map((item) => ({
      label: item.name,
      boxes: [
        ...closed
          .filter((c) => (c.resourceId === place.id || c.resourceId === item.id) && during(c, { start: view.axisStart, end: view.axisEnd }))
          .map((c) => ({ start: Math.max(c.start, view.axisStart), end: Math.min(c.end, view.axisEnd), color: "zinc" as const, text: "closed" })),
        ...onItem(view.bookings, item.id).filter((b) => b.drawn).map((b) => ({ start: b.start, end: b.end, color: "emerald" as const, text: whoBooked(b) })),
        ...onItem(view.holds, item.id).map((h) => ({ start: h.start, end: h.end, color: "amber" as const, text: "booking…" })),
      ],
    }));

  const opened = floor.items.find((i) => i.id === openItem);
  const openedNow = opened && at(opened);
  const onDay = view.bookings.filter((b) => b.listed).sort((a, b) => a.start - b.start);
  const list = opened ? onItem(onDay, opened.id) : [];
  const listed = (some: readonly LiveBooking[], { named }: { named: boolean }) => (
    <BookedList place={place} shown={some} all={bookings} named={named} mailOn={mailOn} onCancelled={refresh} />
  );
  const closing = (item: FloorItem | null) => (
    <ClosedForOnce
      key={item?.id ?? place.id}
      calendarId={place.id}
      timezone={timezone}
      item={item}
      day={day}
      time={time}
      closed={closed}
      onChanged={refresh}
    />
  );
  const openedName = opened?.name;
  useEffect(() => {
    if (openedName !== undefined) keepInView(openedName);
  }, [openedName]);

  if (mode === "month") {
    return (
      <div className="flex flex-col gap-5">
        <div className="flex">
          <DayOrMonth mode={mode} onChoose={setMode} />
        </div>
        <BookingsMonth
          bookings={bookings.filter((b) => b.listed)}
          timezone={timezone}
          onSelectDay={(d) => {
            setDayOffset(offsetFromToday(now, timezone, d));
            setMode("day");
          }}
        />
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <DayOrMonth mode={mode} onChoose={setMode} />
        <DayStep day={day} now={now} timezone={timezone} onStep={(days) => setDayOffset((d) => d + days)} />
        <div role="group" aria-label="Time" className="flex min-w-0 gap-2 overflow-x-auto p-1 [scrollbar-width:none]">
          {times.map((t) => (
            <button
              key={t.start}
              type="button"
              aria-pressed={t === time}
              aria-label={`${clock.format(t.start)}, ${isClosed(t) ? "closed" : `${bookedAt(t)} of ${floor.items.length} booked`}`}
              onClick={() => setChosen(t.start)}
              className={cn(
                "relative h-11 shrink-0 overflow-hidden rounded-md border px-2 text-sm sm:px-3 font-medium tabular-nums transition-colors outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 sm:h-9",
                isClosed(t) && "line-through",
                t === time ? "border-dt-ink bg-dt-ink text-dt-on-ink" : "border-dt-line-strong text-dt-ink hover:bg-dt-sunken"
              )}
            >
              {clock.format(t.start)}
              {/* How full that time is, so the busy hours show before one is opened. */}
              <span
                aria-hidden
                className="absolute inset-x-0 bottom-0 h-1 origin-left bg-dt-accent"
                style={{ transform: `scaleX(${bookedAt(t) / Math.max(1, floor.items.length)})` }}
              />
            </button>
          ))}
        </div>
      </div>

      {time ? (
        <div className="grid grid-cols-[minmax(0,1fr)] gap-4 lg:grid-cols-[minmax(0,1fr)_17rem] lg:items-start">
          <div className="rounded-2xl border border-dt-line bg-dt-surface p-3 sm:p-5">
            <FloorSurface room={floor} drawn={floor} label={`${place.name} at ${clock.format(time.start)}`}>
              {floor.marks.map((mark, i) => (
                <MarkShape key={i} mark={mark} />
              ))}
              {states.map(({ item, tone, note }) => (
                <ItemShape
                  key={item.id}
                  item={item}
                  tone={tone}
                  // On anything smaller a second line is too small to read.
                  note={Math.min(item.width, item.height) >= 4 ? note : null}
                  ring={item.id === openItem}
                  pressLabel={`${item.name}, ${note ?? "free"}`}
                  onPress={() => setOpenItem((open) => (open === item.id ? null : item.id))}
                />
              ))}
            </FloorSurface>
          </div>
          <div className={cn("flex flex-col gap-3 text-sm", opened && PHONE_SHEET, "lg:bg-transparent")} aria-live="polite">
            {opened ? (
              <>
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <h3 className="text-lg font-semibold tracking-tight text-dt-ink">{opened.name}</h3>
                    <p className="tabular-nums text-dt-ink-2">
                      {opened.people > 1 ? `For ${opened.people}. ` : ""}
                      {openedNow?.state} at {clock.format(time.start)}
                    </p>
                  </div>
                  <Button variant="ghost" size="icon" className="-mt-1 -mr-1 max-sm:size-11" aria-label="Back to the whole plan" onClick={() => setOpenItem(null)}>
                    <X />
                  </Button>
                </div>
                {listed(list, { named: false })}
                {closing(opened)}
              </>
            ) : (
              <>
                <p className="text-lg font-semibold tracking-tight tabular-nums text-dt-ink">
                  {bookedNow.length} of {floor.items.length} booked at {clock.format(time.start)}
                </p>
                {guests > bookedNow.length ? <p className="text-dt-ink-2">Places for {guests} people</p> : null}
                {closing(null)}
                {/* Closing cancels nothing, so whoever booked before is here to be told or cancelled. */}
                {listed(onDay.filter((b) => isFromBefore(b) || (isClosed(time) && during(b, time))), { named: true })}
                {onDay.some(isFromBefore) ? <p className="text-pretty text-dt-ink-2">While somebody comes who booked before there was a plan, nothing on it is offered.</p> : null}
              </>
            )}
          </div>
        </div>
      ) : (
        <>
          <p className="rounded-2xl border border-dashed border-dt-line-strong px-4 py-10 text-center text-sm text-dt-ink-2">
            {onDay.length === 0
              ? "Closed this day. Set open hours in the Availability tab."
              : `Closed this day, but ${onDay.length === 1 ? "1 booking still stands" : `${onDay.length} bookings still stand`}.`}
          </p>
          {/* Bookings outlive the hours they were made in. */}
          {listed(onDay, { named: true })}
        </>
      )}

      {time && rows.length > 0 ? (
        // Names and hours need their width, so a phone scrolls the timetable sideways.
        <div className="dt-scroll-hint overflow-x-auto">
          <div className="min-w-[36rem]">
            <LabeledTimeline axisStart={view.axisStart} axisEnd={view.axisEnd} rows={rows} ticks={view.ticks} labelWidth={96} roomy />
          </div>
        </div>
      ) : null}
    </div>
  );
}
