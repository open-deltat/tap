"use client";

import { useState, useTransition, useMemo } from "react";
import { toast } from "sonner";
import { Calendar } from "../../components/ui/calendar";
import { cn } from "@open-deltat/shared/utils";
import { Stage } from "../../components/stage";
import { BookButton } from "../../components/book-button";
import { PILL_ACTIVE } from "../../lib/accent";
import { BookingConfirmedModal, type BookingResult } from "../../components/booking-confirmed-modal";
import { NextAvailability } from "../../components/next-availability";
import { formatTime, dayBounds } from "@open-deltat/shared/time";
import { formatError } from "../../lib/format-error";
import { within } from "../../lib/today";
import type { AvailabilitySlot } from "../../lib/schemas";

import type { AppointmentsView } from "./read";
import { DAYS_SHOWN, NAME, SLOT_MINUTES } from "./structure";
import { getAvailability } from "../../actions/availability";
import { bookSlot } from "../../actions/bookings";
import { Connected, type FirstView } from "../../components/connected";
import { useAddress, useAsked } from "../../hooks/use-address";
import { useView } from "../../hooks/use-view";
import { useWebSocket } from "../../hooks/use-websocket";

const SLOT_MS = SLOT_MINUTES * 60_000;
const NOON_MS = 12 * 3_600_000;
const midnight = (d: Date) => {
  const x = new Date(d);
  x.setHours(0, 0, 0, 0);
  return x.getTime();
};

/** An open window as the appointments that fit into it. */
const appointmentsIn = ({ start, end }: AvailabilitySlot): AvailabilitySlot[] =>
  Array.from({ length: Math.floor((end - start) / SLOT_MS) }, (_, i) => ({ start: start + i * SLOT_MS, end: start + (i + 1) * SLOT_MS }));

export default function AvailabilityExample({ first }: { first: FirstView<AppointmentsView> }) {
  return <Connected first={first}>{(view) => <Appointments first={view} />}</Connected>;
}

function Appointments({ first }: { first: AppointmentsView }) {
  const asked = useAsked();
  const [{ id: resourceId, open }, refresh] = useView(first, async (now) => ({
    ...now,
    open: await getAvailability(now.id, now.span.start, now.span.end),
  }));
  // Today, unless a link asked for another day. If it has nothing open, the slot panel shows an
  // explicit "next opening" action rather than silently moving the date.
  const [date, setDate] = useState<Date>(() => new Date(midnight(new Date(Math.max(asked.at ?? 0, Date.now())))));
  // Controlled calendar month, so jumping to a future opening also moves the visible month.
  const [month, setMonth] = useState<Date>(date);
  const [pickedStart, setPickedStart] = useState(asked.at);
  const [isPending, startTransition] = useTransition();
  const [result, setResult] = useState<BookingResult | null>(null);

  const { windowStart, windowEnd } = useMemo(() => {
    const start = new Date();
    start.setHours(0, 0, 0, 0);
    const end = new Date(start);
    end.setDate(end.getDate() + DAYS_SHOWN - 1);
    return { windowStart: start, windowEnd: end };
  }, []);
  const windowStartMs = windowStart.getTime();
  const windowEndMs = windowEnd.getTime() + 86_400_000;

  const bookable = useMemo(
    () => within(open, { start: windowStartMs, end: windowEndMs }).filter((s) => s.end - s.start >= SLOT_MS),
    [open, windowStartMs, windowEndMs]
  );
  // Which days across the window have any bookable slot, used to grey out empty days (weekends,
  // blocked days) in the picker so you can't land on a day with nothing open.
  const availableDays = useMemo(() => new Set(bookable.map((s) => midnight(new Date(s.start)))), [bookable]);

  const { dayStart, dayEnd } = dayBounds(date);
  const slots = useMemo(() => within(open, { start: dayStart, end: dayEnd }).flatMap(appointmentsIn), [open, dayStart, dayEnd]);
  // Without a pick the first slot, so the day never reads as empty.
  const selected = slots.find((s) => s.start === pickedStart) ?? slots[0] ?? null;
  // A day without an open time is named by its noon, which is the same day in most time zones.
  const isPicked = selected?.start === pickedStart || dayStart !== windowStartMs;
  useAddress({ at: isPicked ? (selected?.start ?? dayStart + NOON_MS) : null });

  useWebSocket({ type: "subscribe", resourceId, onChange: () => void refresh() });

  const isDayDisabled = (day: Date) => {
    const m = midnight(day);
    if (m < windowStartMs || m >= windowEndMs) return true;
    return availableDays.size > 0 && !availableDays.has(m);
  };

  function confirm() {
    if (!selected) return;
    startTransition(async () => {
      try {
        const booking = await bookSlot({
          resourceId,
          start: selected.start,
          end: selected.end,
          label: "Appointment",
        });
        setResult({
          title: `Appointment · ${NAME}`,
          subtitle: `${formatTime(selected.start)} to ${formatTime(selected.end)}`,
          bookings: [booking],
          resources: [{ id: resourceId, name: NAME, capacity: 1, bufferMinutes: 0 }],
        });
        await refresh();
      } catch (err) {
        toast.error(formatError(err instanceof Error ? err.message : String(err)));
        await refresh();
      }
    });
  }

  const dateLabel = date.toLocaleDateString(undefined, {
    weekday: "long",
    month: "long",
    day: "numeric",
  });

  const tray = selected ? (
    <div className="flex items-center justify-between gap-3">
      <div className="min-w-0">
        <div className="truncate text-[12.5px] text-dt-ink-3">{dateLabel}</div>
        <div className="text-[15px] font-semibold tabular-nums text-dt-ink">
          {formatTime(selected.start)} to {formatTime(selected.end)}
        </div>
      </div>
      <BookButton onClick={confirm} loading={isPending}>
        Book appointment
      </BookButton>
    </div>
  ) : undefined;

  return (
    <>
      <Stage primitive={{ label: "Free time is open hours minus what is booked, computed on every read.", specId: "AVAIL-01" }} title={NAME} tray={tray}>
        <div className="grid grid-cols-1 gap-6 sm:grid-cols-[auto_1fr]">
          {/* Date picker: greyed days have nothing open */}
          <div className="flex justify-center sm:border-r sm:border-dt-line sm:pr-6">
            <Calendar
              mode="single"
              required
              selected={date}
              onSelect={(d) => {
                if (!d) return;
                const next = new Date(d);
                next.setHours(0, 0, 0, 0);
                setDate(next);
              }}
              month={month}
              onMonthChange={setMonth}
              startMonth={windowStart}
              disabled={isDayDisabled}
              className="bg-transparent text-dt-ink"
            />
          </div>

          {/* That day's 30-min slots */}
          <div className="flex min-h-[24rem] flex-col">
            <div className="mb-4 flex items-baseline justify-between">
              <div className="text-[15px] font-semibold tracking-tight text-dt-ink">{dateLabel}</div>
              {slots.length > 0 && (
                <div className="flex items-center gap-1.5 text-[12.5px] tabular-nums text-dt-ink-3">
                  <span className="dt-breathe h-1.5 w-1.5 rounded-full bg-dt-accent" />
                  {slots.length} open
                </div>
              )}
            </div>

            <div className="relative flex-1">
              {slots.length === 0 ? (
                <NextAvailability
                  // Only among the days the calendar lets you pick, so a jump never lands on a greyed-out one.
                  next={bookable.find((s) => s.start >= dayEnd) ?? null}
                  title="Dr. Chen has nothing open today."
                  horizonDays={Math.max(1, Math.ceil((windowEndMs - date.getTime()) / 86_400_000))}
                  onJump={(o) => {
                    const d = new Date(o.start);
                    d.setHours(0, 0, 0, 0);
                    setDate(d);
                    setMonth(d);
                  }}
                />
              ) : (
                <div className="grid max-h-[22rem] grid-cols-2 gap-2 overflow-y-auto pr-1 sm:grid-cols-3">
                  {slots.map((s) => {
                    const active = selected?.start === s.start;
                    return (
                      <button
                        key={s.start}
                        aria-pressed={active}
                        onClick={() => setPickedStart(s.start)}
                        className={cn(
                          "h-11 rounded-xl border text-[14px] font-medium tabular-nums transition-[background-color,border-color,color,transform] duration-150 active:scale-[0.97]",
                          active
                            ? PILL_ACTIVE
                            : "border-dt-line bg-dt-surface text-dt-ink hover:border-dt-ink/40"
                        )}
                      >
                        {formatTime(s.start)}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </div>
      </Stage>

      <BookingConfirmedModal
        result={result}
        onClose={() => setResult(null)}
        onBookAnother={() => setResult(null)}
      />
    </>
  );
}
