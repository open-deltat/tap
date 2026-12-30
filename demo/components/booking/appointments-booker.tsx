"use client";

import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { toast } from "sonner";
import { CalendarCheck, Clock, CreditCard, Globe, Loader2, TriangleAlert } from "lucide-react";
import { Calendar } from "@open-deltat/examples/components/ui/calendar";
import { Button } from "@open-deltat/examples/components/ui/button";
import { Input } from "@open-deltat/examples/components/ui/input";
import { Label } from "@open-deltat/examples/components/ui/label";
import {
  commitPublicHold,
  getPublicOpenTime,
  holdPublicSlot,
  releasePublicHold,
} from "@open-deltat/examples/actions/public-booking";
import {
  beaconReleaseHold,
  forgetHold,
  rememberHold,
  takeAbandonedHold,
} from "@open-deltat/examples/lib/hold-release";
import { startPayment } from "@open-deltat/examples/actions/payments";
import { formatMoney } from "@open-deltat/examples/lib/money";
import type { BookableRecord } from "@open-deltat/examples/lib/public-bookables";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import type { Slot } from "./slots";
import type { Prefill } from "./prefill";
import { dayKeyIn, keyOfPickerDate, noFreeTimesMessage, openingDay, pickerDateOf, slotsByDay, type DayKey } from "./open-days";
import { refusalOf, signInHref, SIGN_IN_TO_BOOK } from "./booker-refusal";

// The prime public booking UI: a month calendar and the selected day's time slots, then hold →
// confirm. Bound to the real calendar's availability (deltat), theme-aware, with the owner's slot
// length and price. This is what anyone — or an AI agent — sees at /b/<id>.
//
// One availability read covers the whole horizon. The open days in the month and the chosen day's
// slots both come from it, so a day looks open exactly when it has a slot to book.

interface OpenTime {
  byDay: ReadonlyMap<DayKey, Slot[]>;
  horizonDays: number;
}
interface Held extends Slot {
  holdId: string;
  expiresAt: number;
}

export function AppointmentsBooker({
  record,
  prefill,
  signedIn,
  paidByCard,
  autoPayCard,
}: {
  record: BookableRecord;
  prefill: Prefill;
  signedIn: boolean;
  /** The owner takes card payments here, so a held time is paid for, not just confirmed. */
  paidByCard: boolean;
  /** The saved card auto-pay charges, or null when the person pays on Stripe's page. */
  autoPayCard: string | null;
}) {
  const router = useRouter();
  const slotMs = record.slotMinutes * 60_000;
  const [open, setOpen] = useState<OpenTime | null>(null);
  const [day, setDay] = useState<DayKey | null>(null);
  const [month, setMonth] = useState<Date>(() => new Date());
  const [loadFailed, setLoadFailed] = useState(false);
  const [held, setHeld] = useState<Held | null>(null);
  /** The time a signed-out visitor picked on a calendar that books only for signed-in people. */
  const [signInFor, setSignInFor] = useState<Slot | null>(null);
  /** Seconds left on the current hold, so the visitor can see their time running out. */
  const [secondsLeft, setSecondsLeft] = useState(0);
  const [name, setName] = useState(prefill.name);
  /** Optional. Kept app-side for the owner (booking-details), never in deltat, never shown publicly. */
  const [email, setEmail] = useState(prefill.email);
  const resetForm = useCallback(() => {
    setName(prefill.name);
    setEmail(prefill.email);
  }, [prefill.name, prefill.email]);
  const [pending, start] = useTransition();

  // The hold that still owes a release, in a ref rather than state so the teardown listener and the
  // unmount cleanup read the current value instead of the one captured when they were registered.
  const outstanding = useRef<string | null>(null);
  /** The held time now belongs to a payment, and this page is on its way to Stripe. */
  const paying = useRef(false);

  const tz = record.timezone;
  /** The calendar's, which can still be the last day of the visitor's previous month. */
  const [today] = useState<Date>(() => pickerDateOf(dayKeyIn(Date.now(), tz)));
  const time = useCallback(
    (ms: number) => new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit", timeZone: tz }).format(ms),
    [tz]
  );
  const priceLabel = record.priceCents === null ? "Free" : formatMoney(record.priceCents, record.currency);

  // The first read opens the page on the day the link names (coming back from sign-in), else on the
  // first day with a free slot, not on a closed today. Later reads keep the visitor's day.
  const requestedDay = useSearchParams().get("day");
  const placed = useRef(false);
  const load = useCallback(async () => {
    // The address already is the payment's page, and an action sent from there finds no booker.
    if (paying.current) return;
    setLoadFailed(false);
    try {
      const { horizonDays, spans } = await getPublicOpenTime(record.id);
      const now = Date.now();
      const byDay = slotsByDay(spans, slotMs, now, tz);
      setOpen({ byDay, horizonDays });
      if (!placed.current) {
        placed.current = true;
        const first = openingDay(byDay, dayKeyIn(now, tz), requestedDay);
        setDay(first);
        if (first) setMonth(pickerDateOf(first));
      }
    } catch {
      // A stranger's first impression must never be a spinner that never resolves; say what happened
      // and give them the one action that helps.
      setLoadFailed(true);
    }
  }, [record.id, slotMs, tz, requestedDay]);

  useEffect(() => {
    void load();
  }, [load]);

  /** Stop tracking a hold without touching it. For an id that is already spent or already gone. */
  const dropHold = useCallback(() => {
    outstanding.current = null;
    forgetHold(record.id);
  }, [record.id]);

  /** Hand the slot back now rather than at the TTL. Safe to call with nothing outstanding. */
  const releaseOutstanding = useCallback(() => {
    const holdId = outstanding.current;
    dropHold();
    if (holdId) void releasePublicHold(record.id, holdId);
  }, [dropHold, record.id]);

  // The in-app path, unchanged in effect: React really does unmount on a client-side navigation, so
  // the action has a live document to run in and the slot comes back in milliseconds.
  useEffect(() => releaseOutstanding, [releaseOutstanding]);

  // Tick the hold down. Without this the visitor types their name against a silent deadline and
  // discovers it passed only when confirming fails. On expiry the server has already dropped the
  // hold, so this only catches the UI up: forget the id (releasing it would be a wasted call) and
  // reload so the slot reappears for whoever wants it next.
  useEffect(() => {
    if (!held) {
      setSecondsLeft(0);
      return;
    }
    const tick = () => {
      const remaining = Math.max(0, Math.ceil((held.expiresAt - Date.now()) / 1000));
      setSecondsLeft(remaining);
      if (remaining === 0) {
        dropHold();
        setHeld(null);
        resetForm();
        toast.info("That hold expired. Pick a time again.");
        void load();
      }
    };
    tick();
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [held, dropHold, load, resetForm]);

  // A hold this tab placed before a reload or a crash. The teardown beacon below usually got there
  // first and release is idempotent, so this costs a round trip in the common case and is the only
  // thing that works at all when the tab was killed without running any handler. Releasing then
  // reloading, so the visitor sees the slot they just gave back rather than their own ghost.
  //
  // Guarded to one sweep per bookable: `load` is in the deps so the reload is never stale, but that
  // makes the effect re-run whenever the date changes, and a sweep at that point could take the note
  // for a hold placed seconds ago rather than one left by a dead document.
  const swept = useRef<string | null>(null);
  useEffect(() => {
    if (swept.current === record.id) return;
    swept.current = record.id;
    const abandoned = takeAbandonedHold(record.id);
    if (!abandoned) return;
    void releasePublicHold(record.id, abandoned).then(load);
  }, [record.id, load]);

  useEffect(() => {
    // `pagehide` is the last event a document gets before a reload, a close, or a navigation away.
    // `visibilitychange` would also fire on a plain tab switch, which must NOT release: a hold is
    // sized to survive someone leaving to check with a colleague.
    const onPageHide = () => {
      const holdId = outstanding.current;
      // The note in sessionStorage deliberately stays put. sendBeacon reports that the browser
      // accepted the beacon, never that it arrived, so the next mount's sweep is still the backstop.
      if (holdId) beaconReleaseHold(record.id, holdId);
    };
    // Coming back through bfcache restores the live page with its hold state intact, but the hold
    // itself went out with the beacon. Drop it so the UI stops claiming a slot we no longer have.
    const onPageShow = (event: PageTransitionEvent) => {
      if (!event.persisted) return;
      // Back from Stripe. The address is the payment's page by now, which knows how it stands.
      if (paying.current) {
        window.location.reload();
        return;
      }
      dropHold();
      setHeld(null);
      void load();
    };
    window.addEventListener("pagehide", onPageHide);
    window.addEventListener("pageshow", onPageShow);
    return () => {
      window.removeEventListener("pagehide", onPageHide);
      window.removeEventListener("pageshow", onPageShow);
    };
  }, [record.id, dropHold, load]);

  const pickSlot = (slot: Slot) => {
    start(async () => {
      const result = await holdPublicSlot(record.id, slot.start, slot.end);
      if (!result.ok) {
        const refused = refusalOf(result.error);
        // Signing in is a way forward, so it is shown in place of the slots, not flashed as a toast.
        if (refused.kind === "sign-in") {
          setSignInFor(slot);
          return;
        }
        toast.error(refused.text);
        void load();
        return;
      }
      const { holdId, expiresAt } = result.value;
      // Recorded before the render, so a teardown one tick later already finds it.
      outstanding.current = holdId;
      rememberHold(record.id, { holdId, expiresAt });
      setHeld({ ...slot, holdId, expiresAt });
    });
  };

  const confirm = () => {
    if (!held) return;
    start(async () => {
      const result = await commitPublicHold(record.id, held.holdId, name.trim(), email.trim() || null);
      if (!result.ok) {
        const refused = refusalOf(result.error);
        toast.error(refused.kind === "message" ? refused.text : SIGN_IN_TO_BOOK);
        return;
      }
      // Only an account's booking is on that page; a visitor's belongs to nobody.
      toast.success(
        "Booked! You're confirmed.",
        signedIn ? { action: { label: "Your bookings", onClick: () => router.push("/dashboard/bookings") } } : undefined
      );
      // Drop, never release: committing spends the hold id, so anything that swept it later would
      // be a round trip that can only fail.
      dropHold();
      setHeld(null);
      resetForm();
      void load();
    });
  };

  const pay = () => {
    if (!held) return;
    start(async () => {
      const agreed = autoPayCard !== null && record.priceCents !== null ? { amountCents: record.priceCents, currency: record.currency } : null;
      const result = await startPayment(record.id, held.holdId, name.trim(), email.trim() || null, agreed).catch(
        () => ({ ok: false, error: "No answer, so we can't tell if it went through. Press again: you never pay twice for this time." }) as const
      );
      if (!result.ok) {
        const refused = refusalOf(result.error);
        toast.error(refused.kind === "message" ? refused.text : SIGN_IN_TO_BOOK);
        return;
      }
      // Leaving this page gives a held time back, and this one has to outlive it.
      dropHold();
      paying.current = true;
      // So that Back from Stripe lands on the payment, not on a calendar where the time looks taken.
      window.history.replaceState(null, "", `/b/${record.id}/payment/${held.holdId}`);
      window.location.assign(result.value.url);
    });
  };

  const cancelHold = () => {
    releaseOutstanding();
    setHeld(null);
    resetForm();
  };

  // A calendar day is a date, not an instant: format its parts as they are, in no zone.
  const dateLabel = day ? new Intl.DateTimeFormat(undefined, { weekday: "long", month: "long", day: "numeric" }).format(pickerDateOf(day)) : "";
  const slots = (day && open?.byDay.get(day)) || [];
  const nothingFree = open !== null && open.byDay.size === 0;

  // Every time on this page is the calendar's local time. Say so when the visitor is somewhere else,
  // otherwise they read "14:00" as their own afternoon and arrive at the wrong hour.
  const viewerTz = typeof Intl === "undefined" ? tz : Intl.DateTimeFormat().resolvedOptions().timeZone;
  const tzNote = viewerTz === tz ? null : `Times shown in ${tz.replace(/_/g, " ")}`;

  const mmss = `${Math.floor(secondsLeft / 60)}:${String(secondsLeft % 60).padStart(2, "0")}`;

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
              releaseOutstanding();
              setHeld(null);
              setSignInFor(null);
              // Refresh so the day's times are current, not as old as the page.
              void load();
            }}
            month={month}
            onMonthChange={setMonth}
            today={today}
            startMonth={today}
            endMonth={open ? pickerDateOf(dayKeyIn(Date.now() + open.horizonDays * 86_400_000, tz)) : undefined}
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
                {record.slotMinutes}m · {priceLabel}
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
              <div className="flex flex-col items-center gap-1 text-center">
                <p className="text-muted-foreground text-sm">Holding your slot</p>
                <p className="text-lg font-semibold">
                  {dateLabel.split(",")[0]} at {time(held.start)}
                </p>
                <p className="text-muted-foreground text-xs">{priceLabel}</p>
                <Badge variant={secondsLeft <= 60 ? "destructive" : "secondary"} className="mt-1 gap-1 tabular-nums">
                  <Clock className="size-3" />
                  {mmss} left
                </Badge>
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="booker-name">Your name</Label>
                <Input
                  id="booker-name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="So they know who is coming"
                  maxLength={60}
                  autoComplete="name"
                  autoFocus={prefill.name === ""}
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="booker-email">Email (optional)</Label>
                <Input
                  id="booker-email"
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="Only the owner sees it"
                  maxLength={254}
                  autoComplete="email"
                />
              </div>
              <div className="flex gap-2">
                {paidByCard ? (
                  <Button onClick={pay} disabled={pending} className="flex-1">
                    {pending ? <Loader2 className="animate-spin" /> : <CreditCard />}
                    {autoPayCard === null ? "Pay" : "Book and pay"} {priceLabel}
                  </Button>
                ) : (
                  <Button onClick={confirm} disabled={pending} className="flex-1">
                    {pending ? <Loader2 className="animate-spin" /> : <CalendarCheck />}
                    Confirm booking
                  </Button>
                )}
                <Button variant="ghost" onClick={cancelHold} disabled={pending}>
                  Back
                </Button>
              </div>
              {paidByCard ? (
                <p className="text-muted-foreground text-center text-xs">
                  {autoPayCard === null ? "You pay on Stripe's page." : `Auto-pay charges ${autoPayCard}.`} Cancel before it starts and you get everything back.
                </p>
              ) : null}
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
                  <a href={signInHref(record.id, day)}>Sign in</a>
                </Button>
                <Button variant="ghost" onClick={() => setSignInFor(null)}>
                  Back
                </Button>
              </div>
            </div>
          ) : loadFailed ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-3 rounded-lg border border-dashed p-6 text-center">
              <TriangleAlert className="text-muted-foreground size-5" />
              <p className="text-sm">Could not load times for this day.</p>
              <Button variant="outline" size="sm" onClick={() => void load()}>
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
                  onClick={() => pickSlot(s)}
                  disabled={pending}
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
