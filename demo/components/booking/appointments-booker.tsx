"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { CalendarCheck, Clock, Globe, Loader2, TriangleAlert } from "lucide-react";
import { Calendar } from "@open-deltat/examples/components/ui/calendar";
import { Button } from "@open-deltat/examples/components/ui/button";
import { getListTimes, getPublicOpenTime } from "@open-deltat/examples/actions/public-booking";
import type { RequestView } from "@open-deltat/examples/actions/meeting-requests";
import { askedOf, needsApproval } from "@open-deltat/examples/lib/booking-rules";
import type { RequestContact } from "@open-deltat/examples/lib/meeting-requests";
import { isListed } from "@open-deltat/examples/lib/place-times";
import type { BookableRecord } from "@open-deltat/examples/lib/public-bookables";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { useElsewhere, useLocale } from "@/lib/use-locale";
import type { Slot } from "./slots";
import type { Prefill } from "./prefill";
import { formatPrice, formatPrices } from "./price";
import { BookedNext, type Confirmed } from "./booked-next";
import { HoldForm } from "./hold-form";
import { listDays, type Who } from "./list-days";
import { useHold } from "./use-hold";
import { MyRequests, RequestForm, useMeetingRequests } from "./meeting-requests";
import { dayKeyIn, firstOpenDay, keyOfPickerDate, noFreeTimesMessage, openDays, openingDay, pickerDateOf, type DayKey, type OpenDays } from "./open-days";
import { signInHref, SIGN_IN_TO_BOOK } from "./booker-refusal";
import { WhoPicker } from "./who-picker";

// The prime public booking UI: a month calendar and the selected day's time slots, then hold →
// confirm. Bound to the real calendar's availability (deltat), theme-aware, with the owner's slot
// length and price. This is what anyone — or an AI agent — sees at /b/<id>. A time the owner approves
// themselves is asked for instead of held.
//
// One availability read goes as far ahead as the calendar's rules. The open days in the month and the
// chosen day's slots both come from it, so a day looks open exactly when it has a slot to book.

/** When each one that can be picked is free, and under null when anybody is, or the calendar itself without a list. */
async function readDays(record: BookableRecord): Promise<ReadonlyMap<Who, OpenDays>> {
  if (isListed(record)) return listDays(record, await getListTimes(record.id), Date.now());
  return new Map([[null, openDays(record, await getPublicOpenTime(record.id), Date.now())]]);
}

export function AppointmentsBooker({
  record,
  pickedId,
  prefill,
  signedIn,
  signInOn,
  isOwner,
  contact,
  initialRequests,
  paidIds,
  autoPayCard,
  mailOn,
  under,
}: {
  record: BookableRecord;
  /** The person or room the link was for. */
  pickedId: string | null;
  prefill: Prefill;
  signedIn: boolean;
  /** This site has sign-in set up. */
  signInOn: boolean;
  /** The rules do not bind the owner on their own calendar. */
  isOwner: boolean;
  /** Who asks, where the owner approves a time first. */
  contact: RequestContact | null;
  initialRequests: readonly RequestView[];
  /** What the owner takes card payments for, so that a held time is paid for, not just confirmed. */
  paidIds: readonly string[];
  /** The saved card auto-pay charges, or null when the person pays on Stripe's page. */
  autoPayCard: string | null;
  mailOn: boolean;
  /** The short name whose page this is on. */
  under?: string;
}) {
  const [read, setRead] = useState<{ readonly days: ReadonlyMap<Who, OpenDays>; readonly readAt: number } | null>(null);
  const listed = isListed(record) ? record.floor.items : [];
  const [wanted, setWanted] = useState<Who>(pickedId);
  /** Null where there is nobody to choose from, and for somebody who was taken off the list since. */
  const who = listed.some((i) => i.id === wanted) ? wanted : null;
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
      readDays(record)
        .then((days) => {
          const now = Date.now();
          setLoadFailed(false);
          setRead({ days, readAt: now });
          if (!placed.current) {
            placed.current = true;
            const first = openingDay(days.get(pickedId)?.byDay ?? new Map(), dayKeyIn(now, tz), requestedDay);
            setDay(first);
            if (first) setMonth(pickerDateOf(first));
          }
        })
        // A stranger's first impression must never be a spinner that never resolves; say what happened
        // and give them the one action that helps.
        .catch(() => setLoadFailed(true)),
    [record, tz, requestedDay, pickedId]
  );

  useEffect(() => {
    void load();
  }, [load]);

  const [booked, setBooked] = useState<Confirmed | null>(null);
  const hold = useHold({ pageId: record.id, asked: askedOf(record.rules, isOwner), prefill, reload: load, onBooked: setBooked });
  const { held, signInFor } = hold;

  /** The time being asked for, where the owner approves it first. */
  const [asking, setAsking] = useState<Slot | null>(null);
  const requests = useMeetingRequests({ calendarId: record.id, form: hold.form, initial: initialRequests });
  const isApproved = (slot: Slot, now: number) => !isOwner && needsApproval(record, slot.start, now);
  const pick = (slot: Slot) => {
    if (isApproved(slot, Date.now())) setAsking(slot);
    else hold.pick({ ids: [who ?? record.id], priceOf: ([id]) => ({ amountCents: priceOf(id) ?? 0, currency: record.currency }), ...slot });
  };

  const days = read?.days.get(who);
  const open = read && days ? { ...days, readAt: read.readAt } : null;
  const priceOf = (id: string) => listed.find((i) => i.id === id)?.priceCents ?? record.priceCents;
  const nameOf = (id: string): string | null => listed.find((i) => i.id === id)?.name ?? null;
  /** What it costs, or with nobody picked what it can cost. */
  const price = (who === null ? formatPrices(listed.map((i) => priceOf(i.id) ?? 0), record.currency) : null) ?? formatPrice(priceOf(who ?? record.id), record.currency);
  /** The first time somebody is free, in few words. */
  const nextOf = (one: Who): string | null => {
    const free = read?.days.get(one);
    if (!read || !free) return null;
    const on = firstOpenDay(free.byDay, dayKeyIn(read.readAt, tz));
    const first = on && free.byDay.get(on)?.at(0);
    if (!on || !first) return "nothing free";
    const inDays = Math.round((Date.parse(on) - Date.parse(dayKeyIn(read.readAt, tz))) / 86_400_000);
    const date = new Intl.DateTimeFormat(locale, { weekday: "short", day: "numeric", month: "short" });
    return `Next: ${inDays === 0 ? "today" : inDays === 1 ? "tomorrow" : date.format(pickerDateOf(on))}, ${time(first.start)}`;
  };
  const choices = listed.map((i) => ({
    who: i.id,
    name: i.name,
    about: [i.people > 1 && `for ${i.people}`, i.priceCents !== null && formatPrice(i.priceCents, record.currency)].filter(Boolean).join(", ") || null,
    next: nextOf(i.id),
  }));
  const choose = (next: Who) => {
    hold.letGo();
    setBooked(null);
    setWanted(next);
    const theirs = read?.days.get(next);
    if (!read || !theirs || (day !== null && theirs.byDay.has(day))) return;
    // Not there on the day that is shown: the next one after it, or else their first.
    const today = dayKeyIn(read.readAt, tz);
    const first = firstOpenDay(theirs.byDay, day ?? today) ?? firstOpenDay(theirs.byDay, today);
    setDay(first);
    if (first) setMonth(pickerDateOf(first));
  };

  // A calendar day is a date, not an instant: format its parts as they are, in no zone.
  const dateLabel = day ? new Intl.DateTimeFormat(locale, { weekday: "long", month: "long", day: "numeric" }).format(pickerDateOf(day)) : "";
  const slots = (day && open?.byDay.get(day)) || [];
  const isFull = day !== null && open?.full.has(day) === true;
  /** Whether some of these times book at once and others do not, so that each has to say. */
  const mixed = record.bookingMode === "soon" && !isOwner;
  const whenOf = (ms: number) => `${dateLabel.split(",")[0]} at ${time(ms)}`;

  // Every time on this page is the calendar's local time. Say so when the visitor is somewhere else,
  // otherwise they read "14:00" as their own afternoon and arrive at the wrong hour.
  const tzNote = useElsewhere(tz) ? `Times shown in ${tz.replace(/_/g, " ")}` : null;

  return (
    <div className="flex flex-col gap-6">
    {choices.length > 0 ? (
      <WhoPicker choices={[{ who: null, name: "No preference", about: null, next: nextOf(null) }, ...choices]} chosen={who} disabled={hold.pending} onChoose={choose} />
    ) : null}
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
              setAsking(null);
              setBooked(null);
              // Refresh so the day's times are current, not as old as the page.
              void hold.refresh();
            }}
            month={month}
            onMonthChange={setMonth}
            today={today}
            startMonth={today}
            endMonth={open ? pickerDateOf(dayKeyIn(Math.max(open.until - 1, open.readAt), tz)) : undefined}
            // A day is bookable only when the read has a slot on it. Before the first read, none is. A
            // full day can be looked at, so that it says why.
            disabled={(d) => !open?.byDay.has(keyOfPickerDate(d)) && !open?.full.has(keyOfPickerDate(d))}
            modifiers={{ full: (d) => open?.full.has(keyOfPickerDate(d)) === true }}
            modifiersClassNames={{ full: "[&_button]:line-through [&_button]:text-dt-ink-3" }}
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
                {record.slotMinutes}m · {price}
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
                // Who had no preference learns here who they got.
                title={who === null && nameOf(held.ids[0]) ? "Free at that time. Held for you." : "Holding your slot"}
                name={nameOf(held.ids[0])}
                when={whenOf(held.start)}
                signedIn={signedIn}
                paidByCard={held.ids.some((id) => paidIds.includes(id))}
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
                {nameOf(booked.ids[0]) ? <p className="font-medium text-dt-ink [overflow-wrap:anywhere]">{nameOf(booked.ids[0])}</p> : null}
                <p className="text-sm text-dt-ink-2">
                  {dateLabel} at {time(booked.start)}
                </p>
              </div>
              <BookedNext booked={booked} signedIn={signedIn} onAnother={() => setBooked(null)} />
            </div>
          ) : signInFor && day ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-4 text-center">
              <div className="flex flex-col gap-1">
                <p className="text-dt-ink text-lg font-semibold tabular-nums">{whenOf(signInFor.start)}</p>
                <p className="text-dt-ink-2 text-sm">{SIGN_IN_TO_BOOK}</p>
              </div>
              <div className="flex gap-2">
                <Button asChild>
                  <a href={signInHref(signInFor.ids[0], { day }, under)}>Sign in</a>
                </Button>
                <Button variant="ghost" onClick={hold.letGo}>
                  Back
                </Button>
              </div>
            </div>
          ) : asking && day ? (
            <div className="bg-muted/40 flex flex-1 flex-col justify-center gap-4 rounded-lg border p-6">
              <RequestForm
                requests={requests}
                form={hold.form}
                slot={asking}
                when={whenOf(asking.start)}
                contact={contact}
                cancel={record.rules.cancel}
                signInHref={signedIn || !signInOn ? null : signInHref(record.id, { day }, under)}
                onClose={() => setAsking(null)}
              />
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
          ) : open.byDay.size === 0 ? (
            <p className="text-dt-ink-2 flex flex-1 items-center justify-center text-center text-sm">
              {noFreeTimesMessage(open, tz, locale, open.readAt)}
            </p>
          ) : isFull ? (
            <div className="flex flex-1 items-center justify-center rounded-lg border border-dashed px-4 text-center text-sm text-dt-ink-2">
              This day is full. Pick one that is not crossed out.
            </div>
          ) : slots.length === 0 ? (
            <div className="text-muted-foreground flex flex-1 items-center justify-center rounded-lg border border-dashed text-center text-sm">
              Nothing open this day. Try another.
            </div>
          ) : (
            <div className="grid max-h-96 grid-cols-2 gap-2 overflow-y-auto pr-1 sm:grid-cols-3">
              {slots.map((s) => (
                <button
                  key={s.start}
                  onClick={() => pick(s)}
                  disabled={hold.pending}
                  className="hover:border-primary/40 hover:bg-accent min-h-11 rounded-md border px-3 py-2 text-sm font-medium transition-colors disabled:opacity-50 sm:min-h-9"
                >
                  {time(s.start)}
                  {mixed && isApproved(s, open.readAt) ? <span className="font-normal text-dt-ink-2"> · ask</span> : null}
                </button>
              ))}
            </div>
          )}
        </div>
      </CardContent>
    </Card>
    <MyRequests requests={requests} timezone={tz} locale={locale} />
    </div>
  );
}
