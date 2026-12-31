"use client";

import { useRef, useState } from "react";
import { ChevronDown, X } from "lucide-react";
import { Button } from "@open-deltat/examples/components/ui/button";
import type { ClosedTime } from "@open-deltat/examples/lib/closed-times";
import { openWeek, weekOf } from "@open-deltat/examples/lib/own-hours";
import type { ListedPlace } from "@open-deltat/examples/lib/place-times";
import { dayKeyIn } from "@/components/booking/open-days";
import { WeekLines } from "@/components/people/week-lines";
import { cn } from "@/lib/utils";
import { BookedList, whoBooked } from "./booked-list";
import { BookingsMonth } from "./bookings-month";
import { ClosedForOnce, during } from "./closed-for-once";
import { DayOrMonth, type ViewMode } from "./day-or-month";
import { DayStep } from "./day-step";
import { dayFromToday, dayView, offsetFromToday, without } from "./day-view";
import type { LiveBooking } from "./live-booking";
import { usePlaceBookings, type HeldItem } from "./use-place-bookings";

// The owner's day where several people or rooms share a calendar: one line for each, with when they
// are there and who comes to them. Pressing one shows only theirs, and closes only them.

interface Box {
  readonly start: number;
  readonly end: number;
  readonly kind: keyof typeof BOX;
  readonly text?: string;
  readonly title?: string;
}
const initialsOf = (name: string): string =>
  name
    .split(" ")
    .slice(0, 2)
    .map((part) => part.slice(0, 1).toUpperCase())
    .join("");
const BOX = {
  open: "border-dt-line-strong bg-dt-surface",
  closed: "border-dt-line-strong bg-[repeating-linear-gradient(135deg,var(--dt-line)_0_1px,transparent_1px_6px)] text-dt-ink-2",
  booked: "border-dt-accent/40 bg-dt-accent-soft text-dt-accent-ink",
  /** Still on although it is closed then. */
  stillOn: "border-2 border-dt-held bg-dt-accent-soft text-dt-accent-ink",
  held: "border-dt-held/50 bg-dt-held-soft text-dt-held-ink",
};

export function PeopleBookings({
  place,
  initialBookings,
  initialHolds,
  initialClosed,
  initialTime,
  initialName,
  mailOn,
}: {
  place: ListedPlace;
  initialBookings: LiveBooking[];
  initialHolds: HeldItem[];
  initialClosed: ClosedTime[];
  /** A time on the day to show first. Null shows today. */
  initialTime: number | null;
  /** Whose bookings are shown from the start. */
  initialName: string | undefined;
  /** This site sends messages to guests. */
  mailOn: boolean;
}) {
  const { floor, timezone } = place;
  const { bookings, holds, closed, now, refresh } = usePlaceBookings(place.id, { bookings: initialBookings, holds: initialHolds, closed: initialClosed });
  const [dayOffset, setDayOffset] = useState(() => (initialTime === null ? 0 : offsetFromToday(Date.now(), timezone, dayKeyIn(initialTime, timezone))));
  const [mode, setMode] = useState<ViewMode>("day");
  const [chosenId, setChosenId] = useState<string | null>(() => floor.items.find((i) => i.name === initialName)?.id ?? null);
  const chosen = floor.items.find((i) => i.id === chosenId) ?? null;

  // With many on the list, what a press shows is below the edge of the screen.
  const detail = useRef<HTMLDivElement>(null);
  const choose = (id: string | null) => {
    setChosenId(id);
    if (id !== null) requestAnimationFrame(() => detail.current?.scrollIntoView({ block: "nearest" }));
  };

  const day = dayFromToday(now, timezone, dayOffset);
  const view = dayView(day, timezone, openWeek(place), bookings, holds);
  const axis = { start: view.axisStart, end: view.axisEnd };
  /** Whether a name fits. What doesn't has its initials here and stands in full in the list below. */
  const isWide = (s: { start: number; end: number }) => (s.end - s.start) / (axis.end - axis.start) > 0.075;
  const clock = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: timezone });
  const rows = floor.items.map((item) => {
    const shut = closed.filter((c) => (c.resourceId === place.id || c.resourceId === item.id) && during(c, axis));
    const there = dayView(day, timezone, weekOf(place, item.id), [], []).open;
    const theirs = view.bookings.filter((b) => b.resourceId === item.id);
    // Only where they would have been there, as closing a day off says nothing, and around who still comes.
    const closedThen = without(
      there.flatMap((s) => shut.filter((c) => during(c, s)).map((c) => ({ start: Math.max(c.start, s.start), end: Math.min(c.end, s.end) }))),
      theirs
    );
    const widest = closedThen.filter(isWide).sort((a, b) => b.end - b.start - (a.end - a.start)).at(0);
    const boxes: Box[] = [
      ...without(there, shut).map((s) => ({ ...s, kind: "open" as const })),
      ...closedThen.map((s) => ({ ...s, kind: "closed" as const, text: s === widest ? "Closed" : undefined })),
      ...theirs
        .filter((b) => b.drawn)
        .map((b) => ({
          start: b.start,
          end: b.end,
          kind: shut.some((c) => during(c, b)) ? ("stillOn" as const) : ("booked" as const),
          text: isWide(b) ? whoBooked(b) : initialsOf(whoBooked(b)),
          title: whoBooked(b),
        })),
      ...view.holds.filter((h) => h.resourceId === item.id && h.expiresAt > now).map((h) => ({ start: h.start, end: h.end, kind: "held" as const, text: "booking…" })),
    ];
    return { item, boxes, from: without(there, shut).at(0)?.start ?? null, isThere: there.length > 0, count: theirs.filter((b) => b.listed).length };
  });

  const onDay = view.bookings.filter((b) => b.listed && (chosen === null || b.resourceId === chosen.id)).sort((a, b) => a.start - b.start);
  const isThere = rows.some((r) => r.isThere && (chosen === null || r.item.id === chosen.id));
  /** Closing keeps what is booked, which is easy to miss. */
  const stillComing = onDay.filter((b) => b.end > now && closed.some((c) => (c.resourceId === place.id || c.resourceId === b.resourceId) && during(c, b))).length;
  const share = (at: number) => `${((Math.min(Math.max(at, axis.start), axis.end) - axis.start) / (axis.end - axis.start)) * 100}%`;
  const width = (s: { start: number; end: number }) => `calc(${share(s.end)} - ${share(s.start)})`;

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
      </div>

      {/* A day needs its width, so a phone scrolls it sideways under the names, and its edge fades to say so. */}
      <div className="overflow-x-auto rounded-2xl border border-dt-line bg-dt-surface [scrollbar-width:thin] max-sm:[mask-image:linear-gradient(to_left,transparent,black_2.5rem)]">
        <div className="min-w-[44rem]">
          <div aria-hidden className="flex h-8 items-end">
            <span className="sticky left-0 z-10 w-28 shrink-0 self-stretch bg-dt-surface sm:w-40" />
            <div className="relative mr-4 h-4 flex-1">
              {view.ticks.map((t) => (
                <span key={t.value} className="absolute -translate-x-1/2 text-xs tabular-nums text-dt-ink-3" style={{ left: share(t.value) }}>
                  {t.label.padStart(5, "0")}
                </span>
              ))}
            </div>
          </div>
          {rows.map(({ item, boxes, from, isThere, count }) => (
            <button
              key={item.id}
              type="button"
              aria-pressed={item.id === chosenId}
              aria-label={`${item.name}, ${isThere || count > 0 ? `${count} ${count === 1 ? "booking" : "bookings"}` : "no hours this day"}`}
              onClick={(e) => {
                // On a phone somebody who is only there in the afternoon is off to the right.
                e.currentTarget.querySelector("[data-box]")?.scrollIntoView({ block: "nearest", inline: "nearest" });
                choose(item.id === chosenId ? null : item.id);
              }}
              className="group flex min-h-14 w-full items-center border-t border-dt-line text-left outline-none first-of-type:border-t-0 focus-visible:ring-[3px] focus-visible:ring-dt-ink/25 focus-visible:ring-inset"
            >
              <span
                className={cn(
                  "sticky left-0 z-10 flex w-28 shrink-0 items-center gap-1 self-stretch bg-dt-surface pr-2 pl-4 text-sm leading-tight font-medium transition-colors group-hover:bg-dt-sunken sm:w-40",
                  item.id === chosenId ? "text-dt-ink shadow-[inset_3px_0_0_var(--dt-ink)]" : chosen ? "text-dt-ink-2" : "text-dt-ink"
                )}
              >
                <span className="min-w-0 flex-1">
                  <span className="line-clamp-2 [overflow-wrap:anywhere]">{item.name}</span>
                  {/* On a phone an afternoon is past the edge of the screen. */}
                  {isThere ? <span className="block text-xs font-normal tabular-nums text-dt-ink-2 sm:hidden">{from === null ? "closed" : `from ${clock.format(from)}`}</span> : null}
                </span>
                <ChevronDown className="size-3.5 shrink-0 text-dt-ink-3" />
              </span>
              <span className="relative mr-4 h-9 flex-1 rounded-md bg-dt-taken/60">
                {/* Beside the name also when a phone has scrolled the day on. */}
                {boxes.length === 0 ? <span className="sticky left-31 inline-flex h-9 items-center px-3 text-xs text-dt-ink-2 sm:left-43">No hours this day</span> : null}
                {boxes.map((b) => (
                  <span
                    key={`${b.kind}-${b.start}`}
                    data-box
                    title={b.title}
                    className={cn("absolute inset-y-0 flex scroll-ml-32 scroll-mr-4 items-center justify-center overflow-hidden rounded-md border text-xs font-medium", BOX[b.kind])}
                    style={{ left: share(b.start), width: width(b) }}
                  >
                    <span className="truncate px-0.5">{b.text}</span>
                  </span>
                ))}
              </span>
            </button>
          ))}
        </div>
      </div>

      <div className="grid grid-cols-[minmax(0,1fr)] gap-5 lg:grid-cols-[minmax(0,1fr)_19rem] lg:items-start lg:gap-10">
        <div ref={detail} className="flex scroll-my-4 flex-col gap-3 text-sm lg:order-2" aria-live="polite">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h3 className="text-lg font-semibold tracking-tight text-dt-ink">{chosen?.name ?? "Close for everybody"}</h3>
              {chosen ? (
                <p className="text-dt-ink-2">
                  <WeekLines week={weekOf(place, chosen.id)} />
                </p>
              ) : null}
            </div>
            {chosen ? (
              <Button variant="ghost" size="icon" className="-mt-1 -mr-1 max-sm:size-11" aria-label="Back to everybody" onClick={() => choose(null)}>
                <X />
              </Button>
            ) : null}
          </div>
          {isThere ? (
            <ClosedForOnce key={`${chosen?.id ?? place.id} ${day}`} calendarId={place.id} timezone={timezone} item={chosen} day={day} time={null} closed={closed} onChanged={refresh} />
          ) : (
            <p className="text-dt-ink-2">No hours this day.</p>
          )}
          {stillComing > 0 ? (
            <p className="text-pretty text-dt-held-ink">
              {stillComing === 1 ? "1 booking is" : `${stillComing} bookings are`} still on for the closed time. Cancel {stillComing === 1 ? "it" : "them"} in the list, or open again.
            </p>
          ) : null}
        </div>
        {onDay.length > 0 ? (
          <BookedList place={place} shown={onDay} all={bookings} named={chosen === null} mailOn={mailOn} onCancelled={refresh} />
        ) : (
          <p className="border-t border-dt-line pt-3 text-sm text-dt-ink-2">No bookings this day.</p>
        )}
      </div>
    </div>
  );
}
