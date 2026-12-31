"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { ChevronLeft, ChevronRight, X } from "lucide-react";
import { getCalendar } from "@open-deltat/examples/actions/my-bookables";
import { Button } from "@open-deltat/examples/components/ui/button";
import { LabeledTimeline } from "@open-deltat/examples/components/labeled-timeline";
import type { ClosedTime } from "@open-deltat/examples/lib/closed-times";
import type { FloorItem } from "@open-deltat/examples/lib/floor-plan";
import { offeredTimes } from "@open-deltat/examples/lib/offered-times";
import type { Place } from "@open-deltat/examples/lib/place-times";
import type { HeldSpan } from "@open-deltat/examples/lib/schedule-diff";
import { Answers } from "@/components/answers";
import { dayKeyIn, pickerDateOf } from "@/components/booking/open-days";
import { FloorSurface, ItemShape, MarkShape, type ItemTone } from "@/components/floor/floor-drawing";
import { PHONE_SHEET, keepInView } from "@/components/floor/phone-sheet";
import { useLocale } from "@/lib/use-locale";
import { cn } from "@/lib/utils";
import { BookingsMonth } from "./bookings-month";
import { CancelBooking } from "./cancel-booking";
import { ClosedForOnce, during } from "./closed-for-once";
import { DayOrMonth, type ViewMode } from "./day-or-month";
import { dayFromToday, dayView, offsetFromToday, sayTimes } from "./day-view";
import { atTheSameTime, liveBookings, type LiveBooking } from "./live-booking";

// The owner's evening: the room at one time with who sits where, and under it the whole day, one row
// for each table.

/** The live bridge follows one resource and a place has hundreds, so this asks instead. */
const REFRESH_MS = 10_000;
/** More rows than this and only those with a booking are listed. */
const MAX_EMPTY_ROWS = 40;

/** What the colour of a table says, in words. */
const STATE: Record<ItemTone, string> = { picked: "Booked", held: "Being booked", taken: "Closed", quiet: "Free", free: "Free" };

type HeldItem = HeldSpan & { resourceId: string };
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
  place: Place;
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
  const [bookings, setBookings] = useState(initialBookings);
  const [holds, setHolds] = useState(initialHolds);
  const [closed, setClosed] = useState(initialClosed);
  const [dayOffset, setDayOffset] = useState(() => (initialTime === null ? 0 : offsetFromToday(Date.now(), timezone, dayKeyIn(initialTime, timezone))));
  const [mode, setMode] = useState<ViewMode>("day");
  const [chosen, setChosen] = useState(initialTime);
  const [openItem, setOpenItem] = useState<string | null>(() => floor.items.find((i) => i.name === initialTable)?.id ?? null);
  const [now, setNow] = useState(() => Date.now());

  const refresh = useCallback(async () => {
    const fresh = await getCalendar(place.id).catch(() => null); // keep what is shown; the next round asks again
    setNow(Date.now());
    if (!fresh?.ok) return;
    setBookings(liveBookings(fresh.value));
    setHolds(fresh.value.holds);
    setClosed(fresh.value.closed);
  }, [place.id]);
  useEffect(() => {
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") void refresh();
    }, REFRESH_MS);
    return () => clearInterval(timer);
  }, [refresh]);

  const day = dayFromToday(now, timezone, dayOffset);
  const times = useMemo(
    () => offeredTimes({ week, timezone, slotMinutes: place.slotMinutes, turnoverMinutes: floor.turnoverMinutes, fromDay: day, toDay: day }),
    [day, timezone, week, place.slotMinutes, floor.turnoverMinutes]
  );
  // Without a choice: what is on now, else what comes next, else the day's last.
  const time = times.find((t) => t.start === chosen) ?? times.find((t) => t.end > now) ?? times.at(-1) ?? null;

  const locale = useLocale();
  const clock = new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: timezone });
  const dayLabel = new Intl.DateTimeFormat(locale, { weekday: "long", day: "numeric", month: "long" }).format(pickerDateOf(day));
  const who = (b: LiveBooking) => b.name ?? "Booked";

  /** Closed for once at that time: everything, or this one table. */
  const isClosed = (span: Span, itemId?: string) => closed.some((c) => (c.resourceId === place.id || c.resourceId === itemId) && during(c, span));

  const at = (item: FloorItem): { tone: ItemTone; note: string | null } => {
    if (!time) return { tone: "quiet", note: null };
    const booking = bookings.find((b) => b.drawn && b.resourceId === item.id && during(b, time));
    if (booking) return { tone: "picked", note: who(booking) };
    const held = holds.some((h) => h.resourceId === item.id && h.expiresAt > now && during(h, time));
    if (held) return { tone: "held", note: "booking…" };
    return isClosed(time, item.id) ? { tone: "taken", note: "closed" } : { tone: "quiet", note: null };
  };
  const states = floor.items.map((item) => ({ item, ...at(item) }));
  const bookedAt = (span: Span) => floor.items.filter((item) => bookings.some((b) => b.drawn && b.resourceId === item.id && during(b, span))).length;
  const bookedNow = states.filter((s) => s.tone === "picked");
  const guests = bookedNow.reduce((sum, s) => sum + s.item.people, 0);

  const view = dayView(day, timezone, week, bookings, holds);
  const onItem = <T extends { resourceId: string }>(spans: readonly T[], id: string) => spans.filter((s) => s.resourceId === id);
  const rows = floor.items
    .filter((item) => floor.items.length <= MAX_EMPTY_ROWS || onItem(view.bookings, item.id).length > 0)
    .map((item) => ({
      label: item.name,
      boxes: [
        ...closed
          .filter((c) => (c.resourceId === place.id || c.resourceId === item.id) && during(c, { start: view.axisStart, end: view.axisEnd }))
          .map((c) => ({ start: Math.max(c.start, view.axisStart), end: Math.min(c.end, view.axisEnd), color: "zinc" as const, text: "closed" })),
        ...onItem(view.bookings, item.id).filter((b) => b.drawn).map((b) => ({ start: b.start, end: b.end, color: "emerald" as const, text: who(b) })),
        ...onItem(view.holds, item.id).map((h) => ({ start: h.start, end: h.end, color: "amber" as const, text: "booking…" })),
      ],
    }));

  const opened = floor.items.find((i) => i.id === openItem);
  const openedNow = opened && at(opened);
  const onDay = view.bookings.filter((b) => b.listed).sort((a, b) => a.start - b.start);
  const list = opened ? onItem(onDay, opened.id) : [];
  const nameOf = new Map(floor.items.map((i) => [i.id, i.name]));
  const namesOf = (ids: readonly string[]) => ids.map((id) => nameOf.get(id) ?? "").join(", ");
  const others = (b: LiveBooking) => atTheSameTime(b, bookings).map((o) => `${who(o)}, ${sayTimes(o, timezone, locale)}`).join("; ");
  const listed = (some: readonly LiveBooking[], { named }: { named: boolean }) => (
    <ul className="flex flex-col gap-3 text-sm">
      {/* A group is one line, under the first of its tables. */}
      {some.filter((b, i) => !some.slice(0, i).some((o) => o.start === b.start && o.alongWith.includes(b.resourceId))).map((b) => (
        <li key={b.id} className="flex flex-col gap-2 border-t border-dt-line pt-3">
          <div className="[overflow-wrap:anywhere]">
            <p className="font-medium tabular-nums text-dt-ink">
              {named ? `${namesOf([b.resourceId, ...b.alongWith])}, ` : ""}
              {sayTimes(b, timezone, locale)}
            </p>
            <p className="text-dt-ink-2">{who(b)}</p>
            {!named && b.alongWith.length > 0 ? <p className="text-dt-ink-2">Together with {namesOf(b.alongWith)}</p> : null}
            {b.email ? <p className="text-dt-ink-3">{b.email}</p> : null}
            <Answers answers={b.answers} />
            {others(b) ? <p className="text-dt-ink-2">At the same time: {others(b)}</p> : null}
          </div>
          <CancelBooking calendarId={place.id} bookingId={b.id} alongWith={namesOf(b.alongWith)} stays={others(b)} tells={mailOn && !b.guestUntold ? b.email : null} onCancelled={refresh} />
        </li>
      ))}
    </ul>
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
                      {opened.people > 1 ? `Seats ${opened.people}. ` : ""}
                      {STATE[openedNow?.tone ?? "quiet"]} at {clock.format(time.start)}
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
                {isClosed(time) ? listed(onDay.filter((b) => during(b, time)), { named: true }) : null}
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
