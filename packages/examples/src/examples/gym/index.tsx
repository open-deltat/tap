"use client";

import { useEffect, useMemo, useState } from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Stage } from "../../components/stage";
import { formatTime } from "@open-deltat/shared/time";
import {
  CalendarBody,
  CalendarDate,
  CalendarDatePagination,
  CalendarHeader,
  CalendarLabel,
  CalendarProvider,
  useCalendarMonth,
  useCalendarYear,
  type CalendarState,
  type Feature,
} from "../../components/ui/kibo-ui/calendar";
import { Connected, type FirstView } from "../../components/connected";
import { useAddress, useAsked } from "../../hooks/use-address";
import { useView } from "../../hooks/use-view";
import { getPublicSchedule, bookGymClass } from "./actions";
import type { GymView, PublicClass } from "./read";

// CSS variables rather than hex so the dots follow the light/dark theme: free, nearly full, full.
const OPEN = "var(--dt-accent)";
const FILLING = "var(--dt-held)";
const FULL = "var(--dt-ink-3)";

function colorFor(c: PublicClass): string {
  if (c.full) return FULL;
  if (c.spotsLeft <= 3) return FILLING;
  return OPEN;
}

export default function GymExample({ first }: { first: FirstView<GymView> }) {
  return (
    <Connected first={first}>
      {(view) => (
        <Stage primitive={{ label: "Weekly classes, embeddable and bookable", specId: "EDGE-03" }} title="FitFlow Studio">
          <CalendarProvider startDay={1} className="w-full">
            <GymCalendar first={view} />
          </CalendarProvider>
        </Stage>
      )}
    </Connected>
  );
}

function GymCalendar({ first }: { first: GymView }) {
  const [month, setMonth] = useCalendarMonth();
  const [year, setYear] = useCalendarYear();

  const asked = useAsked();
  /** Some moment in the day that was picked. */
  const [picked, setPicked] = useState(asked.at);
  const [bookingId, setBookingId] = useState<string | null>(null);

  const { windowStart, windowEnd } = useMemo(
    () => ({
      windowStart: new Date(year, month, 1).getTime(),
      windowEnd: new Date(year, month + 1, 1).getTime(),
    }),
    [year, month]
  );

  const [{ schedule }, refresh] = useView(first, async (now) => ({
    ...now,
    schedule: await getPublicSchedule(windowStart, windowEnd),
  }));
  const loading = schedule.start > windowStart || schedule.end < windowEnd;
  useEffect(() => {
    if (loading) void refresh();
  }, [loading, windowStart, refresh]);
  const classes = useMemo(
    () => (loading ? [] : schedule.classes.filter((c) => c.start < windowEnd && c.end > windowStart)),
    [loading, schedule, windowStart, windowEnd]
  );

  // Clamp navigation to the months the seed actually covers, so the pager can never land on an empty
  // grid (the seeded window is fixed; "today" floats).
  const { coverage } = first;
  const nav = useMemo(() => {
    const s = new Date(coverage.start);
    const e = new Date(coverage.end - 1);
    return {
      min: new Date(s.getFullYear(), s.getMonth(), 1),
      max: new Date(e.getFullYear(), e.getMonth(), 1),
    };
  }, [coverage]);

  // On load, show the month a link asks for, else this one, snapped into the seeded range: today may
  // sit outside it on a long-lived deployment. The month is in shared calendar state, so it can
  // also be a stale one.
  useEffect(() => {
    const shown = new Date(Math.min(Math.max(asked.at ?? Date.now(), nav.min.getTime()), nav.max.getTime()));
    setYear(shown.getFullYear());
    setMonth(shown.getMonth() as CalendarState["month"]);
  }, [asked, nav, setYear, setMonth]);

  // Without a pick in the month in view it is today, if that is in it.
  const inView = (at: number) => at >= windowStart && at < windowEnd;
  const shownDay = [picked, Date.now()].find((at) => at !== null && inView(at)) ?? null;
  const selectedDay = shownDay === null ? null : new Date(shownDay).getDate();
  useAddress({ at: picked !== null && inView(picked) ? picked : null });

  const features: Feature[] = useMemo(
    () =>
      classes.map((c) => ({
        id: c.id,
        name: `${formatTime(c.start)} · ${c.title}`,
        startAt: new Date(c.start),
        endAt: new Date(c.end),
        status: { id: c.id, name: c.title, color: colorFor(c) },
      })),
    [classes]
  );

  const byId = useMemo(() => new Map(classes.map((c) => [c.id, c])), [classes]);

  const selectedClasses = useMemo(() => {
    if (selectedDay === null) return [];
    return classes
      .filter((c) => new Date(c.start).getDate() === selectedDay)
      .sort((a, b) => a.start - b.start);
  }, [classes, selectedDay]);

  const selectedLabel =
    selectedDay !== null
      ? new Date(year, month, selectedDay).toLocaleDateString(undefined, {
          weekday: "long",
          month: "long",
          day: "numeric",
        })
      : null;

  async function book(ruleId: string) {
    setBookingId(ruleId);
    try {
      await bookGymClass(ruleId);
      toast.success("Booked. See you in class.");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not book.");
    } finally {
      // Refresh either way: on success spots drop, on a "just filled up" error the count corrects.
      await refresh();
      setBookingId(null);
    }
  }

  return (
    <div className="relative">
      <CalendarDate>
        <CalendarLabel />
        <CalendarDatePagination min={nav.min} max={nav.max} />
      </CalendarDate>

      {/* The grid's own lines do the separating; no box around the month. */}
      <div className="border-y border-dt-line">
        <CalendarHeader />
        <div className="relative">
          {loading && (
            <div className="absolute inset-0 z-10 flex items-center justify-center bg-dt-surface/60 text-xs text-dt-ink-3 backdrop-blur-[2px]">
              <Loader2 className="mr-2 h-3.5 w-3.5 animate-spin" />
              Loading…
            </div>
          )}
          <CalendarBody
            features={features}
            max={3}
            // Its noon, which is the same day in most time zones.
            onSelectDay={(date) => setPicked(new Date(date).setHours(12, 0, 0, 0))}
          >
            {({ feature }) => {
              const c = byId.get(feature.id);
              return (
                <div key={feature.id} className="flex items-center gap-1.5 text-[11px]">
                  <span
                    className="h-1.5 w-1.5 shrink-0 rounded-full"
                    style={{ backgroundColor: feature.status.color }}
                  />
                  <span className="truncate tabular-nums text-dt-ink-2">{feature.name}</span>
                  {c && (
                    <span className="ml-auto shrink-0 text-[10px] tabular-nums text-dt-ink-3">
                      {c.full ? "full" : c.spotsLeft}
                    </span>
                  )}
                </div>
              );
            }}
          </CalendarBody>
        </div>
      </div>

      {/* Reserved so day-select and month navigation swap content in place instead of growing. */}
      <div className="mt-5 min-h-[16rem]">
        {selectedLabel ? (
          <>
            <div className="mb-3 text-[15px] font-semibold tracking-tight text-dt-ink">{selectedLabel}</div>
            {selectedClasses.length === 0 ? (
              <div className="text-sm text-dt-ink-3">No classes scheduled.</div>
            ) : (
              <ul className="max-h-[16rem] divide-y divide-dt-line overflow-y-auto border-t border-dt-line">
                {selectedClasses.map((c) => (
                <li key={c.id} className="flex items-start gap-3 py-3">
                  <span
                    className="mt-1.5 h-2 w-2 shrink-0 rounded-full"
                    style={{ backgroundColor: colorFor(c) }}
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="text-sm font-medium text-dt-ink">{c.title}</span>
                      <span className="shrink-0 text-xs tabular-nums text-dt-ink-3">
                        {formatTime(c.start)} – {formatTime(c.end)}
                      </span>
                    </div>
                    <div className="mt-0.5 text-xs tabular-nums">
                      {c.full ? (
                        <span className="text-dt-ink-3">Full</span>
                      ) : (
                        <span className={c.spotsLeft <= 3 ? "text-dt-held-ink" : "text-dt-accent-ink"}>
                          {c.spotsLeft} {c.spotsLeft === 1 ? "spot" : "spots"} left
                        </span>
                      )}
                    </div>
                  </div>
                  {!c.full && (
                    <button
                      type="button"
                      onClick={() => book(c.id)}
                      disabled={bookingId !== null}
                      className="inline-flex h-10 min-w-[4.5rem] shrink-0 items-center justify-center gap-1 self-center rounded-full bg-dt-ink px-4 text-[13px] font-semibold text-dt-on-ink transition-[transform,background-color,opacity] duration-150 hover:bg-dt-ink/85 active:scale-[0.97] disabled:opacity-50 sm:h-9"
                    >
                      {bookingId === c.id ? <Loader2 className="h-3 w-3 animate-spin" /> : "Book"}
                    </button>
                  )}
                </li>
              ))}
              </ul>
            )}
          </>
        ) : (
          <div className="flex min-h-[16rem] items-center justify-center text-sm text-dt-ink-3">
            Pick a day to see classes
          </div>
        )}
      </div>
    </div>
  );
}
