"use client";

import { useState, useTransition, useCallback, useMemo } from "react";
import { toast } from "sonner";
import { Loader2, X, CalendarRange, Wand2 } from "lucide-react";
import type { DateRange } from "react-day-picker";
import { Calendar } from "../../components/ui/calendar";
import { Segmented } from "../../components/ui/segmented";
import { Stage } from "../../components/stage";
import { BookButton } from "../../components/book-button";
import { ACCENT_GHOST } from "../../lib/accent";
import type { Booking } from "../../lib/schemas";
import { BookingConfirmedModal, type BookingResult } from "../../components/booking-confirmed-modal";

import type { HotelView } from "./read";
import { CHECK_IN_HOUR, CHECK_OUT_HOUR } from "./policy";
import { batchBookSlots, getMultiResourceBookings, cancelBooking } from "../../actions/bookings";
import { Connected, type FirstView } from "../../components/connected";
import type { Asked } from "../../lib/asked";
import { useAddress, useAsked } from "../../hooks/use-address";
import { useView } from "../../hooks/use-view";
import { useWebSocket } from "../../hooks/use-websocket";
import { tellMyBookingsChanged } from "../../lib/my-bookings-changed";
import { formatError } from "../../lib/format-error";
import { AvailabilityStrip } from "./availability-strip";
import { occupancyByNight, bookedNightSets, stableOpenings } from "./occupancy";

const DAY = 86_400_000;
const HOUR = 3_600_000;
const HORIZON = 30; // nights bookable from today
const fmt = (ms: number) => new Date(ms).toLocaleDateString(undefined, { month: "short", day: "numeric" });
const hourLabel = (h: number) => `${((h + 11) % 12) + 1} ${h < 12 ? "AM" : "PM"}`;
const midnight = (d: Date) => {
  const x = new Date(d);
  x.setHours(0, 0, 0, 0);
  return x.getTime();
};
const addDays = (ms: number, n: number) => {
  const x = new Date(ms);
  x.setDate(x.getDate() + n);
  x.setHours(0, 0, 0, 0);
  return x;
};

interface Stay {
  readonly from: Date;
  /** The day of check-out, once it is picked. */
  readonly to?: Date;
}

/** The stay a link asks for, if it is among the nights that can be booked. */
function askedStay({ at, until }: Asked, today: number): Stay | null {
  if (at === null || at < today || at >= addDays(today, HORIZON).getTime()) return null;
  const from = new Date(midnight(new Date(at)));
  // A day more than here, for a link from where it is tomorrow already.
  const isAfter = until !== null && until < addDays(today, HORIZON + 2).getTime() && midnight(new Date(until)) > from.getTime();
  return isAfter ? { from, to: new Date(midnight(new Date(until))) } : { from };
}

export default function HotelPage({ first }: { first: FirstView<HotelView> }) {
  return <Connected first={first}>{(view) => <Hotel first={view} />}</Connected>;
}

function Hotel({ first }: { first: HotelView }) {
  const [{ rootId, rooms: types, bookings: bookingsByType }, refresh] = useView(first, async (now) => ({
    ...now,
    bookings: await getMultiResourceBookings(now.rooms.map((r) => r.id)),
  }));
  const asked = useAsked();
  const [selTypeId, setSelTypeId] = useState<string | null>(asked.on);
  const [isPending, startTransition] = useTransition();
  const [result, setResult] = useState<BookingResult | null>(null);

  const todayMs = useMemo(() => midnight(new Date()), []);
  const [picked, setPicked] = useState(() => askedStay(asked, todayMs));

  // Live: every type bubbles to the hotel root, so one subscription re-reads occupancy whenever
  // anyone books or cancels.
  useWebSocket({ type: "subscribe", resourceId: rootId, onChange: () => void refresh() });

  const selType = types.find((t) => t.id === selTypeId) ?? types[0] ?? null;
  const selBookings = useMemo(
    () => (selType ? bookingsByType[selType.id] ?? [] : []),
    [selType, bookingsByType]
  );

  // Per-night occupancy for the chosen type, validates the picked range and marks full nights.
  const occ = useMemo(() => occupancyByNight(selBookings), [selBookings]);
  const fullNights = useMemo(
    () => (selType ? bookedNightSets(selBookings, selType.capacity).full : []),
    [selBookings, selType]
  );

  const cap = selType?.capacity ?? 1;
  const isFull = useCallback((t: number) => (occ.get(t)?.taken ?? 0) >= cap, [occ, cap]);
  // First fully-booked night at or after `anchor`: the night you can't sleep, so it's the latest
  // possible check-OUT (you leave that morning). null = no full night within the horizon.
  const firstFullFrom = useCallback(
    (anchor: number): number | null => {
      const c = new Date(anchor);
      for (let i = 0; i <= HORIZON; i++) {
        if (isFull(c.getTime())) return c.getTime();
        c.setDate(c.getDate() + 1);
      }
      return null;
    },
    [isFull]
  );
  const firstOpenFrom = useCallback(
    (anchor: number): number => {
      const c = new Date(anchor);
      for (let i = 0; i < HORIZON; i++) {
        if (!isFull(c.getTime())) return c.getTime();
        c.setDate(c.getDate() + 1);
      }
      return anchor;
    },
    [isFull]
  );

  // Without a pick, check-in is the first open night for the chosen room (today, usually).
  const range = picked ?? { from: new Date(firstOpenFrom(todayMs)) };
  const fromMs = midnight(range.from);
  const toMs = range.to ? midnight(range.to) : null;
  // The amber check-out boundary for the current check-in: the first booked night after it.
  const checkoutMs = firstFullFrom(fromMs);

  // The hours, so that the days are the same in a time zone further west.
  useAddress({
    on: selType && selType.id !== types[0]?.id ? selType.id : null,
    at: picked ? new Date(fromMs).setHours(CHECK_IN_HOUR) : null,
    until: picked && toMs !== null ? new Date(toMs).setHours(CHECK_OUT_HOUR) : null,
  });

  // Two-anchor selection driven by the clicked day (not react-day-picker's range cycle, which
  // would keep `from` fixed when you click a later day and so freeze the amber boundary). While a
  // check-in is set and you click a LATER open day, that's your check-out, clamped to the first
  // booked night (you leave that morning). Any other click re-anchors check-in, so the amber
  // "last bookable night" recomputes live on every pick.
  function onSelectRange(_sel: DateRange | undefined, triggerDate: Date) {
    const c = midnight(triggerDate);
    if (!range.to && c > fromMs) {
      const to = checkoutMs !== null && c > checkoutMs ? checkoutMs : c;
      setPicked({ from: new Date(fromMs), to: new Date(to) });
      return;
    }
    if (isFull(c)) {
      toast.error("That night is booked, pick an open night to check in");
      return;
    }
    setPicked({ from: new Date(c) }); // fresh check-in → amber boundary recomputes
  }

  // Nights actually slept: check-in date .. the night before check-out (DST-safe date cursor).
  const nightTs = useMemo(() => {
    if (toMs == null || toMs <= fromMs) return [];
    const out: number[] = [];
    const c = new Date(fromMs);
    while (c.getTime() < toMs) {
      out.push(c.getTime());
      c.setDate(c.getDate() + 1);
    }
    return out;
  }, [fromMs, toMs]);

  const nights = nightTs.length;
  const spanValid =
    selType != null && nights > 0 && nightTs.every((t) => (occ.get(t)?.taken ?? 0) < selType.capacity);

  function applyOpening(kind: "soonest" | "longest") {
    if (!selType) return;
    const ops = stableOpenings(selBookings, selType.capacity, 1, todayMs, HORIZON);
    if (ops.length === 0) {
      toast.error("No openings in the next 30 nights");
      return;
    }
    const pick = kind === "longest" ? ops.reduce((a, b) => (b.nights > a.nights ? b : a)) : ops[0];
    // Soonest defaults to a 2-night stay (capped to the opening); longest takes the whole run.
    const n = kind === "longest" ? pick.nights : Math.min(2, pick.nights);
    setPicked({ from: new Date(pick.start), to: addDays(pick.start, n) });
  }

  function book() {
    if (!selType || nights < 1 || !spanValid) return;
    const rt = selType;
    const start = fromMs + CHECK_IN_HOUR * HOUR;
    const end = fromMs + nights * DAY + CHECK_OUT_HOUR * HOUR;
    const label = `${nights}-night stay`;
    startTransition(async () => {
      try {
        const created = await batchBookSlots([{ resourceId: rt.id, start, end, label }]);
        setResult({
          title: `${rt.name} · ${nights} night${nights > 1 ? "s" : ""}`,
          subtitle: `${fmt(start)} ${hourLabel(CHECK_IN_HOUR)} to ${fmt(end)} ${hourLabel(CHECK_OUT_HOUR)}`,
          bookings: created,
          resources: [{ ...rt, bufferMinutes: 0 }],
        });
        setPicked(null);
        await refresh();
      } catch (err) {
        toast.error(formatError((err as Error).message) ?? "Those dates just filled up");
        await refresh();
      }
    });
  }

  function release(b: Booking) {
    startTransition(async () => {
      try {
        await cancelBooking(b.id);
        tellMyBookingsChanged();
        await refresh();
      } catch (err) {
        toast.error(formatError((err as Error).message) ?? "Could not cancel");
      }
    });
  }

  const tray =
    nights > 0 && toMs != null ? (
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0 text-sm">
          <div className="truncate font-semibold text-dt-ink">{selType?.name}</div>
          <div className="text-xs tabular-nums text-dt-ink-3">
            {fmt(fromMs)} to {fmt(toMs)} · {nights} night{nights > 1 ? "s" : ""}
            {spanValid && <span className="ml-2 text-dt-accent-ink">all nights open</span>}
          </div>
        </div>
        <BookButton onClick={book} loading={isPending} disabled={!spanValid}>
          Book {nights} night{nights > 1 ? "s" : ""}
        </BookButton>
      </div>
    ) : undefined;

  // The guest's half: room type, the two finders, and the range calendar, flat on the surface.
  const bookStay = (
    <>
      <div className="mb-4 flex">
        <Segmented
          className="justify-start"
          items={types.map((rt) => ({
            value: rt.id,
            label: (
              <>
                {rt.name}
                <span className="ml-1.5 text-[11px] tabular-nums opacity-60">×{rt.capacity}</span>
              </>
            ),
          }))}
          value={selType?.id ?? null}
          onChange={(id) => {
            setSelTypeId(id);
            // Its free nights are others.
            setPicked(null);
          }}
          ariaLabel="Room type"
        />
      </div>

      {/* Instant finders: the SYNC-01 capability surfaced as one-tap helpers */}
      <div className="mb-4 flex flex-wrap gap-2">
        <button
          type="button"
          onClick={() => applyOpening("soonest")}
          className={`inline-flex h-11 items-center gap-1.5 rounded-full px-4 text-[13px] font-medium transition-[background-color,transform] duration-150 active:scale-[0.97] sm:h-9 ${ACCENT_GHOST}`}
        >
          <CalendarRange className="h-3.5 w-3.5 text-dt-accent" /> Soonest opening
        </button>
        <button
          type="button"
          onClick={() => applyOpening("longest")}
          className={`inline-flex h-11 items-center gap-1.5 rounded-full px-4 text-[13px] font-medium transition-[background-color,transform] duration-150 active:scale-[0.97] sm:h-9 ${ACCENT_GHOST}`}
        >
          <Wand2 className="h-3.5 w-3.5 text-dt-accent" /> Longest stay available
        </button>
      </div>

      {/* Range picker: two months; booked nights struck through, the check-out boundary amber */}
      <div className="flex justify-center overflow-x-auto border-y border-dt-line py-3">
        <Calendar
          mode="range"
          numberOfMonths={2}
          showOutsideDays={false}
          selected={range}
          onSelect={onSelectRange}
          defaultMonth={new Date(todayMs)}
          startMonth={new Date(todayMs)}
          disabled={{ before: new Date(todayMs), after: addDays(todayMs, HORIZON) }}
          modifiers={{
            booked: fullNights.filter((d) => checkoutMs == null || midnight(d) !== checkoutMs),
            checkout: checkoutMs != null ? [new Date(checkoutMs)] : [],
          }}
          modifiersClassNames={{
            booked: "text-dt-ink-3/60 line-through",
            checkout: "rounded-md text-dt-held-ink ring-1 ring-dt-held/40",
          }}
          className="bg-transparent text-dt-ink"
        />
      </div>
      {/* A legend, like the seat maps', not a paragraph explaining the picture. */}
      <div className="mt-3 flex flex-wrap items-center justify-center gap-x-5 gap-y-1 text-[12px] text-dt-ink-3">
        <span className="inline-flex items-center gap-1.5">
          <span className="text-dt-ink-3/60 line-through">12</span>
          booked
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="rounded px-1 text-dt-held-ink ring-1 ring-dt-held/40">12</span>
          check-out only
        </span>
      </div>
    </>
  );

  return (
    <>
      <Stage
        primitive={{ label: "Find open nights to book", specId: "AVAIL-04" }}
        title="Grand Hotel"
        tray={tray}
      >
        {/* One column, the guest's task first: pick a room and nights. The front desk's view of the
            same nights follows, parted by a hairline, so nothing sits in a box inside the card. */}
        <div className="flex flex-col gap-10">
          {/* Book a stay: pick a room, pick your dates, we validate against availability */}
          <section className="order-1">
            <header className="mb-4">
              <h2 className="text-[15px] font-semibold tracking-tight text-dt-ink">Book a stay</h2>
              <p className="mt-1 text-[12.5px] tabular-nums text-dt-ink-3">
                Check-in {hourLabel(CHECK_IN_HOUR)} · check-out {hourLabel(CHECK_OUT_HOUR)}
              </p>
            </header>
            {bookStay}
          </section>

          {/* Front desk: read-only occupancy overview + manage reservations */}
          <section className="order-2 border-t border-dt-line pt-8">
            <header className="mb-4">
              <h2 className="text-[15px] font-semibold tracking-tight text-dt-ink">Front desk</h2>
              <p className="mt-1 text-[12.5px] text-dt-ink-3">
                Rooms taken per night, next 30 nights. <Legend />
              </p>
            </header>
            <div className="divide-y divide-dt-line">
            {types.map((rt) => {
              const all = bookingsByType[rt.id] ?? [];
              const sorted = [...all].sort((a, b) => a.start - b.start);
              return (
                <div key={rt.id} className="py-5 first:pt-0">
                  <RoomHeader rt={rt} />
                  <div className="mt-3">
                    <AvailabilityStrip capacity={rt.capacity} bookings={all} fromMs={todayMs} />
                  </div>
                  {/* Reserved baseline so booking/cancelling a room does not shove the next block. */}
                  <div className="mt-3 min-h-[3.5rem]">
                    {sorted.length > 0 && (
                    <ul className="divide-y divide-dt-line border-y border-dt-line">
                      {sorted.slice(0, 6).map((b) => (
                        <li
                          key={b.id}
                          className="flex items-center justify-between gap-2 py-2 text-xs text-dt-ink-2"
                        >
                          <span className="truncate">
                            <span className="text-dt-ink">{b.label || "Reservation"}</span>
                            <span className="ml-2 text-[11px] tabular-nums text-dt-ink-3">
                              {fmt(b.start)} → {fmt(b.end)}
                            </span>
                          </span>
                          <button
                            type="button"
                            onClick={() => release(b)}
                            disabled={isPending}
                            className="relative shrink-0 text-dt-ink-3 transition-colors after:absolute after:-inset-4 hover:text-dt-ink"
                            aria-label="Cancel reservation"
                          >
                            <X className="h-3 w-3" />
                          </button>
                        </li>
                      ))}
                    </ul>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </section>
        </div>
      </Stage>

      <BookingConfirmedModal
        result={result}
        onClose={() => setResult(null)}
        onBookAnother={() => setResult(null)}
      />

      {isPending && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-dt-canvas/60 backdrop-blur-[2px]">
          <div className="flex items-center gap-2 rounded-full border border-dt-line bg-dt-surface px-4 py-2 text-sm text-dt-ink-2 shadow-dt-float">
            <Loader2 className="h-4 w-4 animate-spin" />
            Working…
          </div>
        </div>
      )}
    </>
  );
}

function RoomHeader({ rt }: { rt: HotelView["rooms"][number] }) {
  return (
    <div className="flex items-baseline justify-between">
      <div className="text-sm font-semibold text-dt-ink">{rt.name}</div>
      <div className="text-xs tabular-nums text-dt-ink-3">
        {rt.capacity} room{rt.capacity > 1 ? "s" : ""}
      </div>
    </div>
  );
}

function Legend() {
  const items = [
    { cls: "bg-dt-accent", label: "open room" },
    { cls: "bg-dt-ink-3/35", label: "booked room" },
  ];
  return (
    <span className="ml-1 inline-flex items-center gap-2.5 align-middle">
      {items.map((it) => (
        <span key={it.label} className="inline-flex items-center gap-1 text-[11px] text-dt-ink-3">
          <span className={`inline-block h-2 w-2 rounded-sm ${it.cls}`} />
          {it.label}
        </span>
      ))}
    </span>
  );
}
