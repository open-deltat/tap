"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { CalendarCheck, Clock, Globe, Loader2, TriangleAlert } from "lucide-react";
import { Calendar } from "@open-deltat/examples/components/ui/calendar";
import { Button } from "@open-deltat/examples/components/ui/button";
import { getPublicOpenTime } from "@open-deltat/examples/actions/public-booking";
import type { BookableRecord } from "@open-deltat/examples/lib/public-bookables";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { useElsewhere, useLocale } from "@/lib/use-locale";
import type { Slot } from "./slots";
import type { Prefill } from "./prefill";
import { formatPrice } from "./price";
import { BookedNext, type Confirmed } from "./booked-next";
import { HoldForm } from "./hold-form";
import { useHold } from "./use-hold";
import { dayKeyIn, keyOfPickerDate, noFreeTimesMessage, openingDay, pickerDateOf, slotsByDay, type DayKey } from "./open-days";
import { signInHref, SIGN_IN_TO_BOOK } from "./booker-refusal";

// The prime public booking UI: a month calendar and the selected day's time slots, then hold →
// confirm. Bound to the real calendar's availability (deltat), theme-aware, with the owner's slot
// length and price. This is what anyone — or an AI agent — sees at /b/<id>.
//
// One availability read covers the whole horizon. The open days in the month and the chosen day's
// slots both come from it, so a day looks open exactly when it has a slot to book.

interface OpenTime {
  byDay: ReadonlyMap<DayKey, Slot[]>;
  horizonDays: number;
  lastDay: DayKey;
}

export function AppointmentsBooker({
  record,
  prefill,
  signedIn,
  paidByCard,
  autoPayCard,
  mailOn,
  under,
}: {
  record: BookableRecord;
  prefill: Prefill;
  signedIn: boolean;
  /** The owner takes card payments here, so a held time is paid for, not just confirmed. */
  paidByCard: boolean;
  /** The saved card auto-pay charges, or null when the person pays on Stripe's page. */
  autoPayCard: string | null;
  mailOn: boolean;
  /** The short name whose page this is on. */
  under?: string;
}) {
  const [open, setOpen] = useState<OpenTime | null>(null);
  const [day, setDay] = useState<DayKey | null>(null);
  const [month, setMonth] = useState<Date>(() => new Date());
  const [loadFailed, setLoadFailed] = useState(false);

  const tz = record.timezone;
  /** The calendar's, which can still be the last day of the visitor's previous month. */
  const [today] = useState<Date>(() => pickerDateOf(dayKeyIn(Date.now(), tz)));
  const locale = useLocale();
  const time = useCallback(
    (ms: number) => new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit", timeZone: tz }).format(ms),
    [locale, tz]
  );

  // The first read opens the page on the day the link names (coming back from sign-in), else on the
  // first day with a free slot, not on a closed today. Later reads keep the visitor's day.
  const requestedDay = useSearchParams().get("day");
  const placed = useRef(false);
  const load = useCallback(
    () =>
      getPublicOpenTime(record.id)
        .then((read) => {
          const now = Date.now();
          const byDay = slotsByDay(record, read, now);
          setLoadFailed(false);
          setOpen({ byDay, horizonDays: read.horizonDays, lastDay: dayKeyIn(now + read.horizonDays * 86_400_000, tz) });
          if (!placed.current) {
            placed.current = true;
            const first = openingDay(byDay, dayKeyIn(now, tz), requestedDay);
            setDay(first);
            if (first) setMonth(pickerDateOf(first));
          }
        })
        // A stranger's first impression must never be a spinner that never resolves; say what happened
        // and give them the one action that helps.
        .catch(() => setLoadFailed(true)),
    [record, tz, requestedDay]
  );

  useEffect(() => {
    void load();
  }, [load]);

  const [booked, setBooked] = useState<Confirmed | null>(null);
  const hold = useHold({ pageId: record.id, prefill, reload: load, onBooked: setBooked });
  const { held, signInFor } = hold;

  // A calendar day is a date, not an instant: format its parts as they are, in no zone.
  const dateLabel = day ? new Intl.DateTimeFormat(locale, { weekday: "long", month: "long", day: "numeric" }).format(pickerDateOf(day)) : "";
  const slots = (day && open?.byDay.get(day)) || [];
  const nothingFree = open !== null && open.byDay.size === 0;

  // Every time on this page is the calendar's local time. Say so when the visitor is somewhere else,
  // otherwise they read "14:00" as their own afternoon and arrive at the wrong hour.
  const tzNote = useElsewhere(tz) ? `Times shown in ${tz.replace(/_/g, " ")}` : null;

  return (
    <Card>
      <CardContent className="grid grid-cols-1 gap-6 sm:grid-cols-[auto_1fr]">
        <div className="sm:border-r sm:pr-6">
          <Calendar
            mode="single"
            selected={day ? pickerDateOf(day) : undefined}
            onSelect={(d) => {
              if (!d) return;
              setDay(keyOfPickerDate(d));
              // Walking to another day abandons the hold as surely as pressing Back does.
              hold.letGo();
              setBooked(null);
              // Refresh so the day's times are current, not as old as the page.
              void hold.refresh();
            }}
            month={month}
            onMonthChange={setMonth}
            today={today}
            startMonth={today}
            endMonth={open ? pickerDateOf(open.lastDay) : undefined}
            // A day is bookable only when the read has a slot on it. Before the first read, none is.
            disabled={(d) => !open?.byDay.has(keyOfPickerDate(d))}
            className="bg-transparent p-0"
          />
        </div>

        <div className="flex min-h-80 flex-col">
          <div className="mb-3 flex flex-col gap-1">
            <div className="flex items-baseline justify-between gap-2">
              <span className="text-sm font-medium" aria-live="polite">
                {dateLabel}
              </span>
              <Badge variant="muted" className="gap-1">
                <Clock className="size-3" />
                {record.slotMinutes}m · {formatPrice(record.priceCents, record.currency)}
              </Badge>
            </div>
            {tzNote ? (
              <span className="text-muted-foreground flex items-center gap-1 text-xs">
                <Globe className="size-3" />
                {tzNote}
              </span>
            ) : null}
          </div>

          {held ? (
            <div className="bg-muted/40 flex flex-1 flex-col justify-center gap-4 rounded-lg border p-6">
              <HoldForm
                hold={hold}
                held={held}
                title="Holding your slot"
                when={`${dateLabel.split(",")[0]} at ${time(held.start)}`}
                paidByCard={paidByCard}
                autoPayCard={autoPayCard}
                mailOn={mailOn}
                autoFocus={prefill.name === ""}
              />
            </div>
          ) : booked ? (
            <div role="status" className="flex flex-1 flex-col justify-center gap-4 rounded-lg border border-dt-line p-6">
              <div className="flex flex-col gap-1">
                <CalendarCheck className="size-6 text-dt-accent" />
                <p className="text-lg font-semibold tracking-tight text-dt-ink">You are booked</p>
                <p className="text-sm text-dt-ink-2">
                  {dateLabel} at {time(booked.start)}
                </p>
              </div>
              <BookedNext booked={booked} signedIn={signedIn} onAnother={() => setBooked(null)} />
            </div>
          ) : signInFor && day ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-4 text-center">
              <div className="flex flex-col gap-1">
                <p className="text-dt-ink text-lg font-semibold tabular-nums">
                  {dateLabel.split(",")[0]} at {time(signInFor.start)}
                </p>
                <p className="text-dt-ink-2 text-sm">{SIGN_IN_TO_BOOK}</p>
              </div>
              <div className="flex gap-2">
                <Button asChild>
                  <a href={signInHref(record.id, { day }, under)}>Sign in</a>
                </Button>
                <Button variant="ghost" onClick={hold.letGo}>
                  Back
                </Button>
              </div>
            </div>
          ) : loadFailed ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-3 rounded-lg border border-dashed p-6 text-center">
              <TriangleAlert className="text-muted-foreground size-5" />
              <p className="text-sm">Could not load times for this day.</p>
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  setLoadFailed(false);
                  void hold.refresh();
                }}
              >
                Try again
              </Button>
            </div>
          ) : open === null ? (
            <div className="text-muted-foreground flex flex-1 items-center justify-center text-sm">
              <Loader2 className="mr-2 size-4 animate-spin" /> Loading…
            </div>
          ) : nothingFree ? (
            <p className="text-dt-ink-2 flex flex-1 items-center justify-center text-center text-sm">
              {noFreeTimesMessage(open.horizonDays)}
            </p>
          ) : slots.length === 0 ? (
            <div className="text-muted-foreground flex flex-1 items-center justify-center rounded-lg border border-dashed text-center text-sm">
              Nothing open this day. Try another.
            </div>
          ) : (
            <div className="grid max-h-96 grid-cols-2 gap-2 overflow-y-auto pr-1 sm:grid-cols-3">
              {slots.map((s) => (
                <button
                  key={s.start}
                  onClick={() => hold.pick({ ids: [record.id], price: { amountCents: record.priceCents ?? 0, currency: record.currency }, ...s })}
                  disabled={hold.pending}
                  className="hover:border-primary/40 hover:bg-accent rounded-md border px-3 py-2 text-sm font-medium transition-colors disabled:opacity-50"
                >
                  {time(s.start)}
                </button>
              ))}
            </div>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
