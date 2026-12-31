"use client";

import { useCallback, useEffect, useMemo, useState, useTransition } from "react";
import { Minus, Plus } from "lucide-react";
import { toast } from "sonner";
import { formatTime } from "@open-deltat/shared/time";
import { cn } from "@open-deltat/shared/utils";
import { BookingConfirmedModal, type BookingResult } from "../../components/booking-confirmed-modal";
import { Days } from "../../components/days";
import { LiveLine } from "../../components/live-line";
import { useAddress, useAsked } from "../../hooks/use-address";
import { useHold, type LostHold } from "../../hooks/use-hold";
import { useKept } from "../../hooks/use-kept";
import { useLiveChanges } from "../../hooks/use-live-changes";
import { useView } from "../../hooks/use-view";
import { useWebSocket } from "../../hooks/use-websocket";
import { formatError } from "../../lib/format-error";
import { newsOf } from "../../lib/live-news";
import { BAND } from "../../lib/accent";
import { daysFrom, within } from "../../lib/today";
import { Evening } from "./evening";
import { readService, type RestaurantView } from "./read";
import { busynessOf, closest, hasRoom, largestGroup, openNear, placeFor, seatingsOf, type Place } from "./seatings";
import { GUEST_DAYS } from "./structure";
import { Ticket } from "./ticket";

/** What most people want. The page opens on the free time closest to it. */
const DINNER = 19;
const USUAL_GUESTS = 2;
const MINUTE_MS = 60_000;

const count = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;
const someOf = (n: number, one: string) => (n === 1 ? `a ${one}` : `${n} ${one}s`);

export function RestaurantReservation({ first }: { first: RestaurantView }) {
  const { from } = first;
  const asked = useAsked();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), MINUTE_MS);
    return () => clearInterval(timer);
  }, []);
  const most = Math.max(1, largestGroup(first.tables));
  const [guests, setGuests] = useState(Math.min(asked.people ?? USUAL_GUESTS, most));

  const [view, refresh] = useView(first, async (shown) => ({
    ...shown,
    service: await readService(
      shown.id,
      shown.tables.map((t) => t.id),
      shown.bar?.id ?? null,
      from,
      page
    ),
  }));
  const { id: restaurantId, tables, bar, service } = view;
  const [bounds] = useState(() => daysFrom(from, GUEST_DAYS));
  const days = useMemo(
    () =>
      bounds.map(({ dayStart, dayEnd }) => {
        const seatings = seatingsOf(within(service.hours, { start: dayStart, end: dayEnd }), tables, bar, service);
        return { start: dayStart, seatings, busy: busynessOf(seatings), hasRoom: openNear(seatings, guests, dayStart, now).length > 0 };
      }),
    [bounds, service, tables, bar, guests, now]
  );

  const [askedDay] = useState(() => bounds.find((b) => asked.at !== null && asked.at >= b.dayStart && asked.at < b.dayEnd));
  // Late in the evening there is nothing left to book today, so the page opens on tomorrow.
  const [firstDay] = useState(() => (openNear(days[0].seatings, 1, now, now).length > 0 ? days[0] : days[1]).start);
  const [pickedDay, setPickedDay] = useState<number | null>(askedDay?.dayStart ?? null);
  const { start: dayStart, seatings } = days.find((d) => d.start === (pickedDay ?? firstDay)) ?? days[0];
  // From midnight, so that another day keeps the time.
  const [pickedTime, setPickedTime] = useState<number | null>(askedDay && asked.at !== null ? asked.at - askedDay.dayStart : null);
  const wanted = pickedTime === null ? null : (seatings.find((s) => s.start - dayStart === pickedTime && s.start > now) ?? null);
  const dinner = new Date(dayStart).setHours(DINNER);
  const near = openNear(seatings, guests, wanted?.start ?? dinner, now);
  const keptStart = useKept(`${dayStart} ${guests}`, near[0]?.start ?? null, (start) => near.some((s) => s.start === start));
  // A day without room for so many still shows how full it is.
  const seating = wanted ?? near.find((s) => s.start === keptStart) ?? closest(seatings.filter((s) => s.start > now), dinner)[0] ?? null;
  useAddress({
    at: pickedDay === null && pickedTime === null ? null : (seating?.start ?? dinner),
    people: guests === USUAL_GUESTS ? null : guests,
  });

  const place = useKept<Place | null>(`${seating?.start} ${guests}`, seating && placeFor(guests, seating), (kept) => {
    if (!kept || !seating) return false;
    return kept.kind === "bar" ? seating.stools >= guests : kept.tables.every((t) => seating.free.includes(t));
  });
  /** A table is one booking. At the bar every guest has a seat of their own. All are booked or none. */
  const spots = !place ? [] : place.kind === "tables" ? place.tables : bar ? Array.from({ length: guests }, () => bar) : [];
  const what = seating && spots.length > 0 ? { places: spots.map((s) => s.id), start: seating.start, end: seating.end } : null;
  const whatKey = JSON.stringify(what);

  /** The time the visitor clicked. A table for it is held from then on, but not for a time the page suggests or a link names. */
  const [clicked, setClicked] = useState<number | null>(null);
  /** What Δt refused to hold. Once the page has read what is still free it picks another table, and holds that. */
  const [refused, setRefused] = useState<{ readonly start: number; readonly what: string } | null>(null);
  const isClicked = seating !== null && clicked === seating.start;
  const isHeld = isClicked && what !== null && refused?.what !== whatKey;
  const { page, held, book } = useHold(isHeld ? what : null, onLost);

  function onLost(why: LostHold) {
    if (!seating) return;
    if (why === "taken") setRefused({ start: seating.start, what: whatKey });
    else {
      setClicked(null);
      toast.error(`Your table at ${formatTime(seating.start)} is no longer held. Pick the time again if you still want it.`);
    }
    void refresh();
  }

  const freeNow = useMemo(() => {
    const levels = tables.map((t) => [t.id, seating?.free.includes(t) ? 2 : seating?.held.includes(t) ? 1 : 0] as const);
    return new Map([...levels, ...(bar ? [[bar.id, seating?.stools ?? 0] as const] : [])]);
  }, [seating, tables, bar]);
  const changes = useLiveChanges(`${seating?.start}`, freeNow);
  // What the visitor took is no news to them, until it is free again.
  const [booked, setBooked] = useState<readonly string[]>([]);
  const isFreed = (id: string) => (changes.by.get(id) ?? 0) > 0;
  if (booked.some(isFreed)) setBooked(booked.filter((id) => !isFreed(id)));
  const news = newsOfTables();

  /** Which table it was says nothing to guests, so they are counted. */
  function newsOfTables(): string | null {
    const by = new Map<string, number>();
    for (const [id, n] of changes.by) {
      if (n < 0 && booked.includes(id)) continue;
      if (id === bar?.id) by.set("bar", n);
      else {
        const kind = n > 0 ? "freed" : freeNow.get(id) === 1 ? "held" : "taken";
        by.set(kind, (by.get(kind) ?? 0) + Math.sign(n));
      }
    }
    return newsOf(
      by,
      (kind) => (kind === "bar" ? `${someOf(Math.abs(by.get(kind) ?? 0), "seat")} at the bar` : someOf(Math.abs(by.get(kind) ?? 0), "table")),
      (kind) => (kind === "bar" ? (seating?.stoolsHeld ?? 0) > 0 : kind === "held")
    );
  }

  // Somebody booked or cancelled, here or in another browser.
  const [isPending, startTransition] = useTransition();
  const onChange = useCallback(() => {
    if (!isPending) void refresh();
  }, [isPending, refresh]);
  const { status } = useWebSocket({ type: "subscribe", resourceId: restaurantId, onChange });

  const [result, setResult] = useState<BookingResult | null>(null);
  function reserve() {
    if (!what || !place) return;
    const resources = place.kind === "tables" ? [...place.tables] : spots.slice(0, 1);
    const title = place.kind === "bar" ? (guests === 1 ? "Your seat at the bar" : `Your ${guests} seats at the bar`) : resources.length === 1 ? "Your table is reserved" : `Your ${resources.length} tables are reserved`;
    startTransition(async () => {
      setBooked(what.places);
      try {
        const bookings = await book(what, `${resources.map((r) => r.name).join(", ")} · ${count(guests, "guest")}`);
        const day = new Date(what.start).toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" });
        setResult({ title, subtitle: `${day}, ${formatTime(what.start)} to ${formatTime(what.end)}, ${count(guests, "guest")}`, bookings, resources });
      } catch (err) {
        setBooked([]);
        toast.error(formatError(err instanceof Error ? err.message : String(err)));
      }
      setClicked(null);
      await refresh();
    });
  }

  function pickTime(start: number) {
    setPickedTime(start - dayStart);
    setRefused(null);
    const at = seatings.find((s) => s.start === start);
    setClicked(at && hasRoom(at, guests) ? start : null);
  }
  // The day was offered for its room, so it opens on a time that has some.
  function pickOtherDay(start: number) {
    setPickedDay(start);
    setPickedTime(null);
  }
  function pickGuests(many: number) {
    setGuests(many);
    setRefused(null);
  }
  const isTimes = near.length > 0;
  const closestOnes = isTimes ? near : closest(days.filter((d) => d.hasRoom), dayStart);

  return (
    <div className="relative h-full overflow-y-auto overflow-x-hidden bg-dt-canvas text-dt-ink">
      {/* The band ends behind the card, on a slant. */}
      <div aria-hidden className={cn(BAND, "absolute inset-x-0 top-0 h-[36rem] sm:h-[42rem]")} />
      <div className="relative pb-10">
        <header className="dark mx-auto flex max-w-[64rem] flex-wrap items-end justify-between gap-x-8 gap-y-5 px-5 pb-6 pt-6 text-dt-ink sm:px-8 sm:pt-10">
          <div>
            {/* h2: the page around the example has the h1. */}
            <h2 className="text-[2.5rem] font-bold leading-none tracking-[-0.04em] text-white sm:text-[3.25rem]">Bella Cucina</h2>
            <LiveLine status={status} news={news} newsId={changes.id} className="mt-3" />
          </div>
          <Guests guests={guests} most={most} onChange={pickGuests} />
        </header>
        <Days days={days} picked={dayStart} noRoom={`No room for ${guests}`} onPick={setPickedDay} />
        <div className="mt-2">
          {seatings.length > 0 ? (
            <Evening seatings={seatings} guests={guests} now={now} pickedStart={seating?.start ?? null} onPick={pickTime} />
          ) : (
            <p className="flex h-[9.75rem] items-center justify-center text-[15px] text-white">Closed on this day.</p>
          )}
        </div>

        <div className="mx-auto mt-5 max-w-[64rem] px-5 sm:mt-8 sm:px-8">
          <Ticket
            {...{ seating, place, guests, isPending }}
            hold={isHeld ? { held } : null}
            isLost={isClicked && refused?.start === clicked}
            instead={{
              kind: isTimes ? "times" : "days",
              starts: closestOnes
                .slice(0, 2)
                .map((s) => s.start)
                .toSorted((a, b) => a - b),
            }}
            onPickInstead={isTimes ? pickTime : pickOtherDay}
            onReserve={reserve}
          />
        </div>
      </div>

      <BookingConfirmedModal result={result} onClose={() => setResult(null)} />
    </div>
  );
}

function Guests({ guests, most, onChange }: { guests: number; most: number; onChange: (guests: number) => void }) {
  const step = "flex size-12 items-center justify-center rounded-full text-white outline-none transition-colors duration-150 enabled:hover:bg-white/15 focus-visible:ring-2 focus-visible:ring-white disabled:text-white/35";
  return (
    <div role="group" aria-label="Guests" className="flex w-full items-center justify-between rounded-full border border-white/40 bg-white/10 sm:w-auto">
      <button type="button" aria-label="One guest fewer" disabled={guests <= 1} onClick={() => onChange(guests - 1)} className={step}>
        <Minus aria-hidden className="size-5" />
      </button>
      <span aria-live="polite" className="w-32 text-center text-[17px] font-semibold tabular-nums text-white">
        {count(guests, "guest")}
      </span>
      <button type="button" aria-label="One guest more" disabled={guests >= most} onClick={() => onChange(guests + 1)} className={step}>
        <Plus aria-hidden className="size-5" />
      </button>
    </div>
  );
}
