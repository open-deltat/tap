"use client";

import { useCallback, useEffect, useMemo, useState, useTransition } from "react";
import { Loader2, Minus, Plus } from "lucide-react";
import { toast } from "sonner";
import { dayBounds, formatTime, toLocalDateString } from "@open-deltat/shared/time";
import { cn } from "@open-deltat/shared/utils";
import { batchBookSlots } from "../../actions/bookings";
import { BookingConfirmedModal, type BookingResult } from "../../components/booking-confirmed-modal";
import { LiveLine } from "../../components/live-line";
import { Button } from "../../components/ui/button";
import { useKept } from "../../hooks/use-kept";
import { useLiveChanges } from "../../hooks/use-live-changes";
import { useView } from "../../hooks/use-view";
import { useWebSocket } from "../../hooks/use-websocket";
import { ACCENT_CTA } from "../../lib/accent";
import { formatError } from "../../lib/format-error";
import { newsOf } from "../../lib/live-news";
import { within } from "../../lib/today";
import { Evening } from "./evening";
import { Floor } from "./floor";
import { readService, type Bar, type RestaurantView, type Table } from "./read";
import { fitting, openNear, seatingsOf, stoolsFreeAt, type Seating } from "./seatings";
import { GUEST_DAYS } from "./structure";

/** What most people want. The page opens on the free time closest to it. */
const DINNER = 19;
const MINUTE_MS = 60_000;

const midnight = (date: string) => new Date(`${date}T00:00:00`);
const dayOf = (date: string) => dayBounds(midnight(date));
const datesFrom = (now: number) =>
  Array.from({ length: GUEST_DAYS }, (_, i) => {
    const day = new Date(now);
    day.setDate(day.getDate() + i);
    return toLocalDateString(day);
  });
const count = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

/** What the button books. */
type Choice = { readonly kind: "table"; readonly table: Table } | { readonly kind: "bar"; readonly bar: Bar };

export function RestaurantReservation({ first }: { first: RestaurantView }) {
  const { asked } = first;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), MINUTE_MS);
    return () => clearInterval(timer);
  }, []);
  const [dates] = useState(() => datesFrom(Math.max(now, asked?.at ?? now)));
  const [guests, setGuests] = useState(2);

  const seatingsOn = useCallback((date: string, { service, tables }: RestaurantView) => {
    const { dayStart, dayEnd } = dayOf(date);
    return seatingsOf(within(service.hours, { start: dayStart, end: dayEnd }), tables, service.tables);
  }, []);

  // Late in the evening there is nothing left to book today, so the page opens on tomorrow.
  const [firstDate] = useState(() => (openNear(seatingsOn(dates[0], first), 1, now, now).length > 0 ? dates[0] : dates[1]));
  // The day picked. Until its service is here, the page keeps showing the day before it.
  const [pickedDate, setPickedDate] = useState(firstDate);
  const [view, refresh] = useView<RestaurantView & { date?: string }>(first, async (shown) => {
    const { dayStart, dayEnd } = dayOf(pickedDate);
    const tableIds = shown.tables.map((t) => t.id);
    return { ...shown, date: pickedDate, service: await readService(shown.id, tableIds, shown.bar?.id ?? null, { start: dayStart, end: dayEnd }) };
  });
  const { id: restaurantId, tables, bar, service, date = firstDate } = view;
  useEffect(() => {
    if (pickedDate !== date) void refresh();
  }, [pickedDate, date, refresh]);

  const seatings = useMemo(() => seatingsOn(date, view), [seatingsOn, date, view]);
  // From midnight, so that another day keeps the time.
  const [pickedTime, setPickedTime] = useState<number | null>(() => (asked ? asked.at - dayOf(firstDate).dayStart : null));
  const { dayStart } = dayOf(date);
  const wanted = pickedTime === null ? null : (seatings.find((s) => s.start - dayStart === pickedTime && s.start > now) ?? null);
  const near = openNear(seatings, guests, wanted?.start ?? midnight(date).setHours(DINNER), now);
  // Whoever has not picked a time yet sees one with a choice of tables, if there is one.
  const suggested = near.find((s) => fitting(s, guests).length >= 4) ?? near[0] ?? null;
  const keptStart = useKept(`${date} ${guests}`, suggested?.start ?? null, (start) => near.some((s) => s.start === start));
  const seating = wanted ?? near.find((s) => s.start === keptStart) ?? null;
  const free = seating ? fitting(seating, guests) : [];

  const stoolsFree = bar && seating ? stoolsFreeAt(seating, bar, service.barBookings) : 0;

  const [pickedId, setPickedId] = useState<string | null>(null);
  const keptTable = useKept(`${seating?.start} ${guests} ${pickedId}`, free[0]?.id ?? null, (id) => free.some((t) => t.id === id));
  const choice = choose();
  const [isPending, startTransition] = useTransition();
  const [result, setResult] = useState<BookingResult | null>(null);

  const freeNow = useMemo(() => {
    const isFree = new Set(seating?.free.map((t) => t.id));
    return new Map([...tables.map((t) => [t.id, isFree.has(t.id) ? 1 : 0] as const), ...(bar ? [[bar.id, stoolsFree] as const] : [])]);
  }, [seating, tables, bar, stoolsFree]);
  const changes = useLiveChanges(`${seating?.start}`, freeNow);
  // What the visitor took is no news to them, until it is free again.
  const [mine, setMine] = useState<string | null>(null);
  if (mine !== null && (changes.by.get(mine) ?? 0) > 0) setMine(null);
  const news = newsOf(new Map([...changes.by].filter(([id, by]) => by > 0 || id !== mine)), nameOf);

  function nameOf(id: string): string {
    if (id !== bar?.id) return tables.find((t) => t.id === id)?.name ?? "A table";
    const seats = Math.abs(changes.by.get(id) ?? 0);
    return seats === 1 ? "A seat at the bar" : `${seats} seats at the bar`;
  }

  /** What was picked while it is still free, else the smallest table that fits. */
  function choose(): Choice | null {
    if (!seating) return null;
    if (bar && pickedId === bar.id && stoolsFree >= guests) return { kind: "bar", bar };
    const table = free.find((t) => t.id === pickedId) ?? free.find((t) => t.id === keptTable);
    return table ? { kind: "table", table } : null;
  }

  // Somebody booked or cancelled, here or in another browser.
  const onChange = useCallback(() => {
    if (!isPending) void refresh();
  }, [isPending, refresh]);
  const stream = useWebSocket({ type: "subscribe", resourceId: restaurantId, onChange });

  function reserve() {
    if (!choice || !seating) return;
    const { start, end } = seating;
    const [resource, where] = choice.kind === "table" ? [choice.table, `${choice.table.section} · ${choice.table.name}`] : [choice.bar, choice.bar.name];
    // A table is one booking. At the bar every guest has a seat of their own, and all are booked or none.
    const rows = Array.from({ length: choice.kind === "table" ? 1 : guests }, () => ({ resourceId: resource.id, start, end, label: `${where} · ${count(guests, "guest")}` }));
    startTransition(async () => {
      try {
        const bookings = await batchBookSlots(rows);
        setMine(resource.id);
        setResult({
          title: choice.kind === "table" ? `Table ${choice.table.name} is yours` : guests === 1 ? "Your seat at the bar" : `Your ${guests} seats at the bar`,
          subtitle: `${midnight(date).toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" })}, ${formatTime(start)} to ${formatTime(end)}, ${count(guests, "guest")}`,
          bookings,
          resources: [resource],
        });
        setPickedId(null);
      } catch (err) {
        toast.error(formatError(err instanceof Error ? err.message : String(err)));
      }
      await refresh();
    });
  }

  const pickTime = (start: number) => setPickedTime(start - dayStart);
  const most = Math.max(1, ...tables.map((t) => t.maxGuests));
  const booking = { seating, choice, guests, near: near.slice(0, 2).toSorted((a, b) => a.start - b.start), isPending, onPickTime: pickTime, onReserve: reserve };

  return (
    <div className="relative h-full overflow-y-auto overflow-x-hidden bg-dt-canvas text-dt-ink">
      {/* The band ends behind the cards, on a slant. */}
      <div aria-hidden className="absolute inset-x-0 top-0 h-[36rem] sm:h-[33rem] bg-[linear-gradient(115deg,#0a2540_25%,#0b4556_62%,#065f46)] [clip-path:polygon(0_0,100%_0,100%_78%,0_100%)]" />
      <div className="relative mx-auto max-w-[76rem] px-5 pb-36 sm:px-8 lg:pb-10">
        <header className="flex flex-wrap items-end justify-between gap-x-8 gap-y-4 pb-5 pt-6 sm:pt-8">
          {/* h2: the page around the example has the h1. */}
          <h2 className="text-[2.5rem] font-bold leading-none tracking-[-0.04em] text-white sm:text-[3.25rem]">Bella Cucina</h2>
          <Guests guests={guests} most={most} onChange={setGuests} />
        </header>
        <Days dates={dates} picked={pickedDate} onPick={setPickedDate} />
        <div className="mt-3 border-t border-white/20 pt-3">
          {seatings.length > 0 ? (
            <>
              <p className="text-[14px] font-medium text-white">How full it is on {midnight(date).toLocaleDateString(undefined, { weekday: "long" })}</p>
              <Evening seatings={seatings} guests={guests} now={now} pickedStart={seating?.start ?? null} onPick={pickTime} />
            </>
          ) : (
            <p className="flex h-[9.75rem] items-center text-[15px] text-white">Closed on this day.</p>
          )}
        </div>

        <div className="mt-4 grid items-start gap-4 lg:grid-cols-[1fr_19rem]">
          <div className="rounded-xl border border-dt-line bg-dt-surface p-3 shadow-dt-surface sm:p-4">
            <div className="mb-3">
              <LiveLine {...stream} news={news} newsId={changes.id} />
            </div>
            <Floor
              tables={tables}
              free={new Set(seating?.free.map((t) => t.id))}
              guests={guests}
              pickedId={choice?.kind === "table" ? choice.table.id : (choice?.bar.id ?? null)}
              onPick={setPickedId}
              bar={bar}
              stoolsFree={stoolsFree}
              changes={changes}
            />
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
    <div role="group" aria-label="Guests" className="flex items-center rounded-full border border-white/25 bg-white/10">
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

function Days({ dates, picked, onPick }: { dates: readonly string[]; picked: string; onPick: (date: string) => void }) {
  return (
    <div role="group" aria-label="Day" className="-mx-5 grid auto-cols-[minmax(3.25rem,1fr)] grid-flow-col gap-1 overflow-x-auto px-5 py-1 [scrollbar-width:none] sm:-mx-8 sm:px-8">
      {dates.map((date) => {
        const day = midnight(date);
        const isPicked = date === picked;
        return (
          <button
            key={date}
            type="button"
            aria-pressed={isPicked}
            aria-label={day.toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" })}
            onClick={() => onPick(date)}
            className={cn(
              "flex h-14 flex-col items-center justify-center rounded-lg outline-none transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-white",
              isPicked ? "bg-white text-[#0a2540]" : "text-white hover:bg-white/12"
            )}
          >
            <span className={cn("text-[12px] leading-4", isPicked ? "text-[#425466]" : "text-white/75")}>{day.toLocaleDateString(undefined, { weekday: "short" })}</span>
            <span className="text-[17px] font-semibold leading-6 tabular-nums">{day.getDate()}</span>
          </button>
        );
      })}
    </div>
  );
}

interface TicketProps {
  seating: Seating | null;
  /** Null: nothing is free for this many at this time. */
  choice: Choice | null;
  guests: number;
  /** The closest times with a table. */
  near: readonly Seating[];
  isPending: boolean;
  onPickTime: (start: number) => void;
  onReserve: () => void;
  className?: string;
}

const actionOf = (choice: Choice, guests: number) => (choice.kind === "table" ? `Reserve table ${choice.table.name}` : `Reserve ${count(guests, "seat")}`);
const placeOf = (choice: Choice) => (choice.kind === "table" ? `${choice.table.name}, ${choice.table.section}` : choice.bar.name);

function Ticket({ seating, choice, guests, near, isPending, onPickTime, onReserve, className }: TicketProps) {
  return (
    <aside aria-label="Your table" className={cn("rounded-xl border border-dt-line bg-dt-surface p-5 shadow-dt-float", className)}>
      {seating && (
        <>
          <p className="text-[14px] text-dt-ink-2">{new Date(seating.start).toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" })}</p>
          <p className="mt-1 text-[2.5rem] font-bold leading-none tracking-[-0.04em] tabular-nums">{formatTime(seating.start)}</p>
        </>
      )}
      {seating && choice ? (
        <>
          <dl className="mt-5 divide-y divide-dt-line border-y border-dt-line text-[14px]">
            <Row name="Guests" value={String(guests)} />
            <Row name="Table" value={placeOf(choice)} />
            <Row name="Yours until" value={formatTime(seating.end)} />
          </dl>
          <Button onClick={onReserve} disabled={isPending} className={cn("mt-5 h-12 w-full text-[15px] font-semibold", ACCENT_CTA)}>
            {isPending && <Loader2 aria-hidden className="size-4 animate-spin" />}
            {actionOf(choice, guests)}
          </Button>
        </>
      ) : (
        <div className="mt-5 border-t border-dt-line pt-5">
          <Full {...{ guests, near, onPickTime }} />
        </div>
      )}
    </aside>
  );
}

function Row({ name, value }: { name: string; value: string }) {
  return (
    <div className="flex justify-between gap-4 py-2.5">
      <dt className="text-dt-ink-2">{name}</dt>
      <dd className="text-right font-medium tabular-nums">{value}</dd>
    </div>
  );
}

/** Says that nothing is free, and what is. */
function Full({ guests, near, onPickTime }: Pick<TicketProps, "guests" | "near" | "onPickTime">) {
  return (
    <>
      <p className="text-[14px] text-dt-ink-2">{near.length > 0 ? `No table for ${guests} then. The closest free times:` : `No table for ${guests} on this day.`}</p>
      {near.length > 0 && (
        <div className="mt-3 flex gap-2">
          {near.map((s) => (
            <Button key={s.start} onClick={() => onPickTime(s.start)} className={cn("h-11 flex-1 text-[15px] font-semibold tabular-nums", ACCENT_CTA)}>
              {formatTime(s.start)}
            </Button>
          ))}
        </div>
      )}
    </>
  );
}

/** The ticket on a phone, where it stays at the bottom of the screen. */
function TicketBar({ seating, choice, guests, near, isPending, onPickTime, onReserve, className }: TicketProps) {
  return (
    <div className={cn("fixed inset-x-0 bottom-0 z-30 border-t border-dt-line bg-dt-raised px-5 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-3 shadow-dt-float backdrop-blur-xl", className)}>
      {seating && choice ? (
        <div className="flex items-center justify-between gap-4">
          <p className="min-w-0 leading-tight">
            <span className="block text-[17px] font-semibold tabular-nums">{formatTime(seating.start)}</span>
            <span className="text-[13px] text-dt-ink-2">{placeOf(choice)}</span>
          </p>
          <Button onClick={onReserve} disabled={isPending} className={cn("h-12 shrink-0 px-6 text-[15px] font-semibold", ACCENT_CTA)}>
            {isPending && <Loader2 aria-hidden className="size-4 animate-spin" />}
            {actionOf(choice, guests)}
          </Button>
        </div>
      ) : (
        <Full {...{ guests, near, onPickTime }} />
      )}
    </div>
  );
}
