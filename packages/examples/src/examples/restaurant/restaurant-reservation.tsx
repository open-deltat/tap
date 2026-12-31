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
import { Floor } from "./floor";
import { readService, type RestaurantView } from "./read";
import { busynessOf, closest, fitting, groupWithLast, largestGroup, openNear, seatingsOf } from "./seatings";
import { GUEST_DAYS } from "./structure";
import { count, listOf, Ticket, TicketBar, type Choice } from "./ticket";

/** What most people want. The page opens on the free time closest to it. */
const DINNER = 19;
const USUAL_GUESTS = 2;
const MINUTE_MS = 60_000;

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
  // Whoever has not picked a time yet sees one with a choice of tables, if there is one.
  const suggested = near.find((s) => fitting(s, guests).length >= 4) ?? near[0] ?? null;
  const keptStart = useKept(`${dayStart} ${guests}`, suggested?.start ?? null, (start) => near.some((s) => s.start === start));
  // A day without room for so many still shows what is taken and what is too small.
  const seating = wanted ?? near.find((s) => s.start === keptStart) ?? closest(seatings.filter((s) => s.start > now), dinner)[0] ?? null;
  const free = seating?.free ?? [];
  useAddress({
    at: pickedDay === null && pickedTime === null ? null : (seating?.start ?? dinner),
    people: guests === USUAL_GUESTS ? null : guests,
  });

  /** Tables in the order they were picked, or the bar. */
  const [pickedIds, setPickedIds] = useState<readonly string[]>([]);
  const tablesOf = (ids: readonly string[]) => ids.flatMap((id) => free.find((t) => t.id === id) ?? []);
  const group = groupWithLast(guests, tablesOf(pickedIds), free);
  const more = useKept(`${seating?.start} ${guests} ${group?.picked.map((t) => t.id)}`, group?.more ?? [], (kept) =>
    kept.length === 0 ? !group?.more.length : kept.every((t) => free.includes(t))
  );
  const choice = choose();
  // Only what the visitor picked is held. What the page suggests stays free for others until they want it.
  const mineIds = choice?.kind === "tables" ? choice.picked.map((t) => t.id) : choice?.isPicked ? [choice.bar.id] : [];

  /** What was picked while it is still free, with the tables it takes for everybody. Without any, the bar. */
  function choose(): Choice | null {
    if (!seating) return null;
    const hasStools = bar !== null && seating.stools >= guests;
    if (hasStools && pickedIds[0] === bar.id) return { kind: "bar", bar, isPicked: true };
    if (group) return { kind: "tables", picked: group.picked, more };
    return hasStools ? { kind: "bar", bar, isPicked: false } : null;
  }

  function pick(id: string) {
    if (mineIds.includes(id)) return setPickedIds(mineIds.filter((other) => other !== id));
    if (id === bar?.id) return setPickedIds([id]);
    const picked = choice?.kind === "tables" ? choice.picked : [];
    setPickedIds(groupWithLast(guests, [...picked, ...tablesOf([id])], free)?.picked.map((t) => t.id) ?? []);
  }

  /** A table is one booking. At the bar every guest has a seat of their own. All are booked or none. */
  const at = (places: readonly string[]) => (seating && places.length > 0 ? { places, start: seating.start, end: seating.end } : null);
  const seatsAtBar = (barId: string) => Array.from({ length: guests }, () => barId);
  const { page, held, book } = useHold(at(choice?.kind === "bar" && choice.isPicked ? seatsAtBar(choice.bar.id) : mineIds), onLost);

  const freeNow = useMemo(() => {
    const levels = tables.map((t) => [t.id, seating?.free.includes(t) ? 2 : seating?.held.includes(t) ? 1 : 0] as const);
    return new Map([...levels, ...(bar ? [[bar.id, seating?.stools ?? 0] as const] : [])]);
  }, [seating, tables, bar]);
  const changes = useLiveChanges(`${seating?.start}`, freeNow);
  // What the visitor took is no news to them, until it is free again.
  const [booked, setBooked] = useState<readonly string[]>([]);
  const isFreed = (id: string) => (changes.by.get(id) ?? 0) > 0;
  if (booked.some(isFreed)) setBooked(booked.filter((id) => !isFreed(id)));
  const isHeld = (id: string) => (id === bar?.id ? (seating?.stoolsHeld ?? 0) > 0 : freeNow.get(id) === 1);
  const news = newsOf(new Map([...changes.by].filter(([id, by]) => by > 0 || !booked.includes(id))), nameOf, isHeld);

  function nameOf(id: string): string {
    if (id !== bar?.id) return tables.find((t) => t.id === id)?.name ?? "A table";
    const seats = Math.abs(changes.by.get(id) ?? 0);
    return seats === 1 ? "a seat at the bar" : `${seats} seats at the bar`;
  }

  function onLost(why: LostHold) {
    // Somebody can only have been faster at what was picked last. The rest stays held.
    const lost = why === "taken" ? mineIds.slice(-1) : mineIds;
    const names = listOf(lost.map((id) => (id === bar?.id ? "The bar" : nameOf(id))));
    const [is, it] = lost.length === 1 ? ["is", "it"] : ["are", "them"];
    toast.error(why === "taken" ? `Somebody was faster. ${names} is taken.` : `${names} ${is} no longer held for you. Pick ${it} again if you still want ${it}.`);
    setPickedIds(mineIds.filter((id) => !lost.includes(id)));
    void refresh();
  }

  // Somebody booked or cancelled, here or in another browser.
  const [isPending, startTransition] = useTransition();
  const onChange = useCallback(() => {
    if (!isPending) void refresh();
  }, [isPending, refresh]);
  const { status } = useWebSocket({ type: "subscribe", resourceId: restaurantId, onChange });

  const [result, setResult] = useState<BookingResult | null>(null);
  function reserve() {
    if (!choice) return;
    const resources = choice.kind === "tables" ? [...choice.picked, ...choice.more] : [choice.bar];
    const ids = resources.map((r) => r.id);
    const names = listOf(resources.map((r) => r.name));
    const what = at(choice.kind === "tables" ? ids : seatsAtBar(choice.bar.id));
    if (!what) return;
    const title =
      choice.kind === "bar" ? (guests === 1 ? "Your seat at the bar" : `Your ${guests} seats at the bar`) : resources.length === 1 ? `Table ${names} is yours` : `Tables ${names} are yours`;
    startTransition(async () => {
      setBooked(ids);
      try {
        const bookings = await book(what, `${names} · ${count(guests, "guest")}`);
        const day = new Date(what.start).toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" });
        setResult({ title, subtitle: `${day}, ${formatTime(what.start)} to ${formatTime(what.end)}, ${count(guests, "guest")}`, bookings, resources });
      } catch (err) {
        setBooked([]);
        toast.error(formatError(err instanceof Error ? err.message : String(err)));
      }
      setPickedIds([]);
      await refresh();
    });
  }

  const pickTime = (start: number) => setPickedTime(start - dayStart);
  // The day was offered for its room, so it opens on a time that has some.
  const pickOtherDay = (start: number) => {
    setPickedDay(start);
    setPickedTime(null);
  };
  const instead = near.length > 0 ? near : closest(days.filter((d) => d.hasRoom), dayStart);
  const booking = {
    ...{ seating, choice, guests, held, isPending, onReserve: reserve },
    instead: instead.slice(0, 2).map((s) => s.start).toSorted((a, b) => a - b),
    hasRoom: near.length > 0,
    onPickInstead: near.length > 0 ? pickTime : pickOtherDay,
  };

  return (
    <div className="relative h-full overflow-y-auto overflow-x-hidden bg-dt-canvas text-dt-ink">
      {/* The band ends behind the cards, on a slant. */}
      <div aria-hidden className={cn(BAND, "absolute inset-x-0 top-0 h-[37rem]")} />
      <div className="relative pb-36 lg:pb-10">
        <header className="dark mx-auto flex max-w-[76rem] flex-wrap items-end justify-between gap-x-8 gap-y-4 px-5 pb-5 pt-6 text-dt-ink sm:px-8 sm:pt-8">
          <div>
            {/* h2: the page around the example has the h1. */}
            <h2 className="text-[2.5rem] font-bold leading-none tracking-[-0.04em] text-white sm:text-[3.25rem]">Bella Cucina</h2>
            <LiveLine status={status} news={news} newsId={changes.id} className="mt-3" />
          </div>
          <Guests guests={guests} most={most} onChange={setGuests} />
        </header>
        <Days days={days} picked={dayStart} noRoom={`No room for ${guests}`} onPick={setPickedDay} />
        <div className="mt-2">
          {seatings.length > 0 ? (
            <Evening seatings={seatings} guests={guests} now={now} pickedStart={seating?.start ?? null} onPick={pickTime} />
          ) : (
            <p className="flex h-[9.75rem] items-center justify-center text-[15px] text-white">Closed on this day.</p>
          )}
        </div>

        <div className="mx-auto mt-4 grid max-w-[76rem] items-start gap-4 px-5 sm:px-8 lg:grid-cols-[1fr_19rem]">
          <div className="rounded-xl border border-dt-line-strong bg-dt-surface p-3 shadow-dt-surface sm:p-4">
            <Floor tables={tables} bar={bar} seating={seating} guests={guests} choice={choice} changes={changes} onPick={pick} />
          </div>
          <Ticket {...booking} className="hidden lg:block" />
        </div>
      </div>
      <TicketBar {...booking} className="lg:hidden" />

      <BookingConfirmedModal result={result} onClose={() => setResult(null)} />
    </div>
  );
}

function Guests({ guests, most, onChange }: { guests: number; most: number; onChange: (guests: number) => void }) {
  const step = "flex size-11 items-center justify-center rounded-full text-white outline-none transition-colors duration-150 enabled:hover:bg-white/15 focus-visible:ring-2 focus-visible:ring-white disabled:text-white/35";
  return (
    <div role="group" aria-label="Guests" className="flex items-center rounded-full border border-white/40 bg-white/10">
      <button type="button" aria-label="One guest fewer" disabled={guests <= 1} onClick={() => onChange(guests - 1)} className={step}>
        <Minus aria-hidden className="size-4" />
      </button>
      <span aria-live="polite" className="w-20 text-center text-[15px] font-semibold tabular-nums text-white">
        {count(guests, "guest")}
      </span>
      <button type="button" aria-label="One guest more" disabled={guests >= most} onClick={() => onChange(guests + 1)} className={step}>
        <Plus aria-hidden className="size-4" />
      </button>
    </div>
  );
}
