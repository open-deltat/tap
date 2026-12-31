"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { getCalendar } from "@open-deltat/examples/actions/my-bookables";
import type { ClosedTime } from "@open-deltat/examples/lib/closed-times";
import {
  scheduleChanges,
  type HeldSpan,
  type ScheduleChange,
  type ScheduleSnapshot,
} from "@open-deltat/examples/lib/schedule-diff";
import { useWebSocket, type StreamStatus } from "@open-deltat/examples/hooks/use-websocket";
import {
  LabeledTimeline,
  type TimelineRow,
} from "@open-deltat/examples/components/labeled-timeline";
import type { WeekHours } from "@open-deltat/examples/builder";
import { ChevronLeft, ChevronRight, Radio } from "lucide-react";
import { Answers } from "@/components/answers";
import { Badge } from "@/components/ui/badge";
import { Button } from "@open-deltat/examples/components/ui/button";
import { pickerDateOf } from "@/components/booking/open-days";
import { BookingsMonth } from "@/components/dashboard/bookings-month";
import { CancelBooking } from "@/components/dashboard/cancel-booking";
import { ClosedForOnce } from "@/components/dashboard/closed-for-once";
import { DayOrMonth, type ViewMode } from "@/components/dashboard/day-or-month";
import { dayFromToday, dayView, offsetFromToday, sayTimes, without } from "@/components/dashboard/day-view";
import { atTheSameTime, liveBookings, type LiveBooking } from "@/components/dashboard/live-booking";
import { useLocale } from "@/lib/use-locale";

// The daily view, the thing an operator actually looks at: a live day schedule showing open hours
// (grey), bookings (green), and active holds (amber) on an hour axis, plus a real-time activity
// log. The demo WebSocket bridge (deltat LISTEN/NOTIFY) ticks on every change and this reads the
// calendar again, so a booking by a human or an AI agent appears within a moment. The tick carries
// nothing: kernel payloads hold hold ids, which are authority, so the log is built from the reads.

type Person = Pick<LiveBooking, "name" | "email">;

interface LogLine {
  key: string;
  at: number;
  kind: string;
  tone: "book" | "cancel" | "hold" | "release" | "other";
  detail: string;
  /** The booker's name is looked up when shown, never copied into the log. */
  bookingId?: string;
}

const STATUS: Record<StreamStatus, { label: string; variant: "success" | "muted" | "secondary" }> = {
  live: { label: "Live", variant: "success" },
  connecting: { label: "Connecting…", variant: "muted" },
  expiring: { label: "Pausing soon", variant: "secondary" },
  paused: { label: "Paused", variant: "muted" },
};

const WINDOWS = [
  { label: "10m", ms: 10 * 60_000 },
  { label: "1h", ms: 3_600_000 },
  { label: "All", ms: Number.POSITIVE_INFINITY },
] as const;

const TONES = [
  { label: "All", value: "all" },
  { label: "Bookings", value: "book" },
  { label: "Holds", value: "hold" },
] as const;

type ToneFilter = (typeof TONES)[number]["value"];

// Per-calendar so a busy month-view calendar and a quiet day-view one can differ. Storage is a
// nicety, never a correctness input: any failure (private mode, disabled storage, a stale value
// from an older build) falls back to the default rather than throwing.
const modeKey = (calendarId: string) => `deltat:cal:${calendarId}:view`;

function readMode(calendarId: string): ViewMode {
  try {
    return localStorage.getItem(modeKey(calendarId)) === "month" ? "month" : "day";
  } catch {
    return "day";
  }
}

function writeMode(calendarId: string, mode: ViewMode): void {
  try {
    localStorage.setItem(modeKey(calendarId), mode);
  } catch {
    /* storage unavailable; the choice simply does not persist */
  }
}

let seq = 0;

export function LiveSchedule({
  calendarId,
  timezone,
  week,
  initialBookings,
  initialHolds,
  initialClosed,
  mailOn,
  opens,
}: {
  calendarId: string;
  /** People can book. Before that nobody but its owner changes anything, and the bridge doesn't serve it. "example": nobody ever will. */
  opens: "open" | "later" | "example";
  timezone: string;
  week: WeekHours;
  initialBookings: LiveBooking[];
  initialHolds: HeldSpan[];
  initialClosed: ClosedTime[];
  /** This site sends messages to guests. */
  mailOn: boolean;
}) {
  const open = opens === "open";
  const [bookings, setBookings] = useState<LiveBooking[]>(initialBookings);
  const [holds, setHolds] = useState<HeldSpan[]>(initialHolds);
  const [closed, setClosed] = useState<ClosedTime[]>(initialClosed);
  const [log, setLog] = useState<LogLine[]>([]);
  const [dayOffset, setDayOffset] = useState(0);
  const [windowMs, setWindowMs] = useState<number>(WINDOWS[1].ms);
  const [tone, setTone] = useState<ToneFilter>("all");
  const [mode, setMode] = useState<ViewMode>("day");

  // Remember day-vs-month per calendar: an operator who lives in the month view should not have to
  // re-pick it on every visit. Read on mount rather than in useState's initializer, because
  // localStorage does not exist during the server render.
  useEffect(() => {
    setMode(readMode(calendarId));
  }, [calendarId]);

  const chooseMode = useCallback(
    (next: ViewMode) => {
      setMode(next);
      writeMode(calendarId, next);
    },
    [calendarId]
  );

  const locale = useLocale();
  const clock = useCallback(
    (ms: number) => {
      try {
        return new Intl.DateTimeFormat(locale, { timeStyle: "medium", timeZone: timezone }).format(ms);
      } catch {
        return new Date(ms).toISOString();
      }
    },
    [locale, timezone]
  );
  const timeOnly = useCallback(
    (ms: number) => new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit", timeZone: timezone }).format(ms),
    [locale, timezone]
  );

  const push = useCallback((line: Omit<LogLine, "key" | "at">) => {
    seq += 1;
    // Made here and not in the update: React runs those later and together, when `seq` is the last one's for all.
    const logged: LogLine = { ...line, key: String(seq), at: Date.now() };
    setLog((prev) => [logged, ...prev].slice(0, 60));
  }, []);

  // Who booked comes only from the owner's read (booking-details; the kernel holds time only). A
  // booking's person never changes, so every reply adds to this, and a log line keeps its name after
  // the booking is cancelled.
  const [people, setPeople] = useState<ReadonlyMap<string, Person>>(
    () => new Map(initialBookings.map((b) => [b.id, { name: b.name, email: b.email }]))
  );

  const logChange = useCallback(
    (change: ScheduleChange) => {
      switch (change.kind) {
        case "booked":
          return push({ kind: "Booking confirmed", tone: "book", detail: timeOnly(change.start), bookingId: change.bookingId });
        case "cancelled":
          return push({ kind: "Booking cancelled", tone: "cancel", detail: `#${change.bookingId.slice(-6)}` });
        case "held":
          return push({ kind: "Hold placed", tone: "hold", detail: `${timeOnly(change.start)} · expires ${clock(change.expiresAt)}` });
        case "released":
          return push({ kind: "Hold released", tone: "release", detail: timeOnly(change.start) });
      }
    },
    [push, timeOnly, clock]
  );

  // Each tick asks for a read. A read goes out at most 200 ms after the first tick of a burst, so
  // steady traffic cannot starve it. Its result lands only if no tick came in after it was sent, so
  // a slow reply cannot undo a later change; that tick has already asked for the next read. The log
  // is the difference from the last read that landed.
  const shownSnapshot = useRef<ScheduleSnapshot>({ bookings: initialBookings.filter((b) => b.drawn), holds: initialHolds });
  const changes = useRef(0);
  const readTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const reread = useCallback(() => {
    changes.current += 1;
    if (readTimer.current !== undefined) return;
    readTimer.current = setTimeout(() => {
      readTimer.current = undefined;
      const asked = changes.current;
      getCalendar(calendarId)
        .then((fresh) => {
          if (!fresh.ok) return;
          const nextBookings = liveBookings(fresh.value);
          const nextHolds = fresh.value.holds;
          setPeople((prev) => new Map([...prev, ...nextBookings.map((b) => [b.id, { name: b.name, email: b.email }] as const)]));
          if (asked !== changes.current) return;
          const next = { bookings: nextBookings.filter((b) => b.drawn), holds: nextHolds };
          scheduleChanges(shownSnapshot.current, next).forEach(logChange);
          shownSnapshot.current = next;
          setBookings(nextBookings);
          setHolds(nextHolds);
          setClosed(fresh.value.closed);
        })
        .catch(() => {}); // keep what is shown; the next tick reads again
    }, 200);
  }, [calendarId, logChange]);
  useEffect(
    () => () => {
      clearTimeout(readTimer.current);
      readTimer.current = undefined;
      changes.current += 1; // a reply still in flight belongs to the calendar being left
    },
    [calendarId]
  );

  const router = useRouter();
  /** The page too, because a cancelled meeting also changes what the Requests tab says. */
  const cancelled = () => {
    reread();
    router.refresh();
  };

  // Owned calendars live in the public tenant; tell the bridge so it LISTENs on the right one.
  const { status } = useWebSocket(open ? { type: "subscribe", resourceId: calendarId, database: "public", onChange: reread } : null);
  const badge = STATUS[status];

  // Connecting (on mount, back from another tab, after a reconnect) means changes may have been
  // missed while away, so read.
  useEffect(() => {
    if (status === "live") reread();
  }, [status, reread]);

  const shown = useMemo(() => bookings.map((b) => ({ ...b, ...(people.get(b.id) ?? { name: null, email: null }) })), [bookings, people]);

  // Filtering is derived, never a second copy of the log: one source of truth, two views of it.
  const visibleLog = useMemo(() => {
    const cutoff = Number.isFinite(windowMs) ? Date.now() - windowMs : 0;
    return log.filter((l) => {
      if (l.at < cutoff) return false;
      if (tone === "all") return true;
      if (tone === "book") return l.tone === "book" || l.tone === "cancel";
      return l.tone === "hold" || l.tone === "release";
    });
  }, [log, windowMs, tone]);

  // The selected day, and everything on it, in the calendar's timezone.
  const day = dayFromToday(Date.now(), timezone, dayOffset);
  // A date, not an instant: its parts are formatted as they are, in no zone.
  const dayLabel = new Intl.DateTimeFormat(locale, { weekday: "long", month: "short", day: "numeric" }).format(pickerDateOf(day));

  const view = useMemo(() => {
    const { axisStart, axisEnd, ticks, open, bookings: dayBookings, holds: dayHolds } = dayView(day, timezone, week, shown, holds);

    const rows: TimelineRow[] = [];
    rows.push({ label: "Open", boxes: without(open, closed).map((r) => ({ start: r.start, end: r.end, color: "zinc" as const })) });
    rows.push({
      label: "Booked",
      // A class has many bookings on one time. Their names stand in the list below, not on top of each other.
      boxes: [...Map.groupBy(dayBookings.filter((b) => b.drawn), (b) => `${b.start}-${b.end}`).values()].flatMap(([b, ...more]) =>
        b
          ? [
              {
                start: b.start,
                end: b.end,
                color: "emerald" as const,
                // The owner's own dashboard: the only place the booker's email is shown.
                text: more.length > 0 ? `${more.length + 1} booked` : b.name ? (b.email ? `${b.name} · ${b.email}` : b.name) : "Booked",
              },
            ]
          : []
      ),
    });
    // Always present, even with no holds: a row that appears and disappears makes the timeline jump
    // under the cursor exactly when someone is watching a hold land.
    rows.push({
      label: "Holds",
      boxes: dayHolds.map((h) => ({
        start: h.start,
        end: h.end,
        color: "amber" as const,
        text: "hold",
      })),
    });

    return { axisStart, axisEnd, rows, ticks, bookings: dayBookings.filter((b) => b.listed).sort((a, b) => a.start - b.start), open: open.length > 0 };
  }, [week, shown, holds, closed, day, timezone]);

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-1">
          {mode === "day" ? (
            <>
              <Button variant="ghost" size="icon-sm" onClick={() => setDayOffset((d) => d - 1)} aria-label="Previous day">
                <ChevronLeft />
              </Button>
              <span className="min-w-40 text-center text-sm font-medium">
                {dayOffset === 0 ? "Today · " : ""}
                {dayLabel}
              </span>
              <Button variant="ghost" size="icon-sm" onClick={() => setDayOffset((d) => d + 1)} aria-label="Next day">
                <ChevronRight />
              </Button>
            </>
          ) : (
            <span className="text-sm font-medium">Month overview</span>
          )}
        </div>
        <div className="flex items-center gap-2">
          <DayOrMonth mode={mode} onChoose={chooseMode} />
          {open ? (
            <Badge variant={badge.variant} className="gap-1.5">
              <Radio className="size-3" />
              {badge.label}
            </Badge>
          ) : null}
        </div>
      </div>

      {mode === "month" ? (
        <BookingsMonth
          bookings={shown.filter((b) => b.listed)}
          timezone={timezone}
          onSelectDay={(d) => {
            // Jump into that day's detail.
            setDayOffset(offsetFromToday(Date.now(), timezone, d));
            chooseMode("day");
          }}
        />
      ) : (
        <>
          {view.open || view.bookings.length > 0 ? (
            <LabeledTimeline axisStart={view.axisStart} axisEnd={view.axisEnd} rows={view.rows} ticks={view.ticks} labelWidth={56} />
          ) : (
            <div className="text-muted-foreground rounded-lg border border-dashed px-4 py-10 text-center text-sm">
              Closed this day. Set open hours in the Availability tab.
            </div>
          )}

          <div className="text-muted-foreground flex items-center gap-4 text-xs">
            <span className="flex items-center gap-1.5"><i className="size-2.5 rounded-sm bg-dt-taken ring-1 ring-dt-line-strong" /> Open</span>
            <span className="flex items-center gap-1.5"><i className="size-2.5 rounded-sm bg-dt-accent" /> Booked</span>
            <span className="flex items-center gap-1.5"><i className="size-2.5 rounded-sm bg-dt-held" /> Hold</span>
          </div>

          {view.bookings.length > 0 ? (
            <ul aria-label={`Bookings on ${dayLabel}`} className="divide-y divide-dt-line border-y border-dt-line text-sm">
              {view.bookings.map((b) => {
                const others = atTheSameTime(b, shown).map((o) => `${o.name ?? "Booked"}, ${sayTimes(o, timezone, locale)}`).join("; ");
                return (
                  <li key={b.id} className="flex flex-col gap-2 py-3 sm:flex-row sm:items-start sm:justify-between sm:gap-6">
                    <div className="min-w-0 [overflow-wrap:anywhere]">
                      <p className="font-medium tabular-nums text-dt-ink">
                        {sayTimes(b, timezone, locale)}
                      </p>
                      <p className="text-dt-ink-2">{[b.name ?? "Booked", b.email].filter(Boolean).join(" · ")}</p>
                      <Answers answers={b.answers} />
                      {others ? <p className="text-dt-ink-2">At the same time: {others}</p> : null}
                    </div>
                    <CancelBooking calendarId={calendarId} bookingId={b.id} stays={others} tells={mailOn && !b.guestUntold ? b.email : null} onCancelled={cancelled} />
                  </li>
                );
              })}
            </ul>
          ) : null}

          {view.open ? (
            <ClosedForOnce key={day} calendarId={calendarId} timezone={timezone} item={null} day={day} time={null} closed={closed} onChanged={reread} />
          ) : null}
        </>
      )}

      {/* Observability: a rolling, real-time log of every hold, booking, and cancellation.
          deltat's event stream is a live tick, not a queryable history, so this starts at the
          moment the page connects; a durable log is the change-feed/cursor work. */}
      <div className={opens === "example" ? "hidden" : "flex flex-col gap-2"}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-muted-foreground text-xs font-medium tracking-wide uppercase">Activity</span>
          <div className="flex items-center gap-1">
            {WINDOWS.map((w) => (
              <button
                key={w.label}
                type="button"
                onClick={() => setWindowMs(w.ms)}
                className={`rounded-md px-2 py-1 text-xs transition-colors ${
                  windowMs === w.ms ? "bg-accent text-foreground font-medium" : "text-muted-foreground hover:text-foreground"
                }`}
              >
                {w.label}
              </button>
            ))}
            <span className="bg-border mx-1 h-4 w-px" />
            {TONES.map((t) => (
              <button
                key={t.value}
                type="button"
                onClick={() => setTone(t.value)}
                className={`rounded-md px-2 py-1 text-xs transition-colors ${
                  tone === t.value ? "bg-accent text-foreground font-medium" : "text-muted-foreground hover:text-foreground"
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>
        </div>
        <div className="bg-muted/40 h-80 overflow-y-auto rounded-lg border font-mono text-xs">
          {visibleLog.length === 0 ? (
            <p className="text-muted-foreground p-3">
              {!open
                ? "Holds, bookings and cancellations appear here once the calendar is open."
                : log.length === 0
                ? "Watching… holds, bookings, and cancellations appear here the moment they happen."
                : "Nothing in this window. Widen the time range or clear the filter."}
            </p>
          ) : (
            <ul className="divide-border/60 divide-y">
              {visibleLog.map((l) => (
                <li key={l.key} className="flex items-start gap-2 px-3 py-1.5">
                  <span className="text-muted-foreground tabular-nums">{clock(l.at)}</span>
                  <span className={`mt-1 size-1.5 shrink-0 rounded-full ${dotColor(l.tone)}`} aria-hidden />
                  <span className="text-foreground">{l.kind}</span>
                  {l.detail ? (
                    <span className="text-muted-foreground truncate">
                      {l.detail}
                      {l.bookingId && people.get(l.bookingId)?.name ? ` · ${people.get(l.bookingId)?.name}` : null}
                    </span>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}

function dotColor(tone: LogLine["tone"]): string {
  return tone === "book"
    ? "bg-dt-accent"
    : tone === "cancel"
      ? "bg-destructive"
      : tone === "hold"
        ? "bg-dt-held"
        : tone === "release"
          ? "bg-muted-foreground"
          : "bg-dt-ink-3";
}
