"use client";

import { useEffect, useMemo, useState, useCallback, useTransition } from "react";
import { toast } from "sonner";
import { bookingAt, buildGrid, SeatMap, seatStatusAt, type SeatReads } from "./seat-map";
import { CancelBookingDialog } from "./booking-dialog";
import type { StagePrimitive } from "./stage";
import { BookingConfirmedModal, type BookingResult } from "./booking-confirmed-modal";
import { Days } from "./days";
import { FadingRow } from "./fading-row";
import { LiveLine } from "./live-line";
import { Screen } from "./screen";
import { Shows, type Show } from "./shows";
import { Ticket, TicketBar, type TicketProps } from "./seat-ticket";
import type { AvailabilitySlot, Booking } from "../lib/schemas";
import type { Hold } from "@open-deltat/client";
import { formatTime } from "@open-deltat/shared/time";
import { cn } from "@open-deltat/shared/utils";
import { BAND } from "../lib/accent";
import { allSeatIds, type SeatSection } from "../lib/seat-sections";
import { daysFrom } from "../lib/today";
import { tellMyBookingsChanged } from "../lib/my-bookings-changed";
import { newsOf } from "../lib/live-news";
import { Connected, type FirstView } from "./connected";
import { useAddress, useAsked } from "../hooks/use-address";
import { useView } from "../hooks/use-view";
import { useWebSocket } from "../hooks/use-websocket";
import { useSeatHolds } from "../hooks/use-seat-holds";
import { useKept } from "../hooks/use-kept";
import { useLiveChanges } from "../hooks/use-live-changes";

import { bookHeldSeats, cancelBooking } from "../actions/bookings";
import { getSeatState, type SeatStateMaps } from "../actions/seat-state";
import { readVenue, type SeatView, type VenueView } from "../actions/seat-view";
import { formatError } from "../lib/format-error";

const PRIMITIVE: StagePrimitive = { label: "Hold a seat, then book it", specId: "AVAIL-02" };
/** A room of more seats than this is shown as a bar, not as a picture of itself. */
const DRAWABLE_SEATS = 60;
const MINUTE_MS = 60_000;

interface SeatBookingProps {
  first: FirstView<SeatView>;
  primitive?: StagePrimitive;
  /** A screen the seats curve round. */
  curved?: boolean;
}

export function SeatBookingPage({ first, primitive = PRIMITIVE, curved = false }: SeatBookingProps) {
  return <Connected first={first}>{(view) => <SeatBooker first={view} primitive={primitive} curved={curved} />}</Connected>;
}

/**
 * What was read, with the holds the visitor has just let go given back at once. Without this a seat
 * just let go would look taken by somebody else until the next read.
 */
function withoutLetGo(seats: SeatStateMaps, letGo: ReadonlySet<string>) {
  const holds = new Map<string, Hold[]>();
  const availability = new Map(Object.entries(seats.availability));
  for (const [seatId, rows] of Object.entries(seats.holds)) {
    const gone = rows.filter((h) => letGo.has(h.id));
    holds.set(seatId, rows.filter((h) => !letGo.has(h.id)));
    if (gone.length > 0) availability.set(seatId, [...(availability.get(seatId) ?? []), ...gone]);
  }
  return { availability, bookings: new Map(Object.entries(seats.bookings)), holds } satisfies SeatReads;
}

const dayName = (ms: number) => new Date(ms).toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" });

function SeatBooker({ first, primitive, curved }: { first: SeatView; primitive: StagePrimitive; curved: boolean }) {
  const { venues } = first;
  const asked = useAsked();
  const [isPending, startTransition] = useTransition();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), MINUTE_MS);
    return () => clearInterval(timer);
  }, []);

  // The one picked. Until its seats are here, the page keeps showing the venue before it.
  const [pickedId, setPickedId] = useState(() => (venues.find((v) => v.id === asked.on) ?? venues[0] ?? first.venue).id);
  const [shown, refresh] = useView(first.venue, async (view): Promise<VenueView> =>
    view.id === pickedId
      ? { ...view, seats: await getSeatState(allSeatIds(view.sections), view.span.start, view.span.end) }
      : readVenue(pickedId, view.span)
  );
  const { id: venueId, name: venueName, sections } = shown;
  useEffect(() => {
    if (pickedId !== venueId) void refresh();
  }, [pickedId, venueId, refresh]);

  const { selectedSeats, held, toggleSeat, clearSelection } = useSeatHolds(onOver);
  useEffect(() => clearSelection(), [venueId, clearSelection]);
  const [letGo, setLetGo] = useState<ReadonlySet<string>>(new Set());
  const reads = useMemo(() => withoutLetGo(shown.seats, letGo), [shown.seats, letGo]);
  // The visitor's own holds are drawn as theirs, not as somebody else's.
  const holds = new Map([...(reads.holds ?? [])].filter(([seatId]) => !selectedSeats.has(seatId)));
  const seen: SeatReads = { ...reads, holds };

  const seatIds = allSeatIds(sections);
  const freeIds = (slot: AvailabilitySlot) => seatIds.filter((id) => seatStatusAt(seen, id, slot) === "available");
  const isBookable = (slot: AvailabilitySlot) => slot.start > now && freeIds(slot).length > 0;

  const [bounds] = useState(() => daysFrom(first.from, first.days));
  const days = bounds.map(({ dayStart, dayEnd }) => {
    // A show belongs to the day it begins on. Cutting it at midnight would make a second one of it.
    const slots = shown.showtimes.filter((s) => s.start >= dayStart && s.start < dayEnd);
    const free = slots.reduce((sum, s) => sum + freeIds(s).length, 0);
    const places = slots.length * seatIds.length;
    return { start: dayStart, slots, busy: places === 0 ? 0 : 1 - free / places, hasRoom: slots.some(isBookable) };
  });

  const [firstDay] = useState(() => (days.find((d) => d.hasRoom) ?? days[0]).start);
  // The day and, counted from its midnight, the time: so that another day keeps the time.
  const [picked, setPicked] = useState<{ day: number; time: number | null } | null>(() => {
    const { at } = asked;
    const askedDay = at === null ? undefined : bounds.find((b) => at >= b.dayStart && at < b.dayEnd);
    return askedDay && at !== null ? { day: askedDay.dayStart, time: at - askedDay.dayStart } : null;
  });
  const day = days.find((d) => d.start === (picked?.day ?? firstDay)) ?? days[0];
  const wanted = day.slots.find((s) => s.start - day.start === picked?.time && s.start > now) ?? null;
  // Whoever has not picked a time sees the next show with a free seat. It stays while it has one.
  const suggested = day.slots.find(isBookable) ?? day.slots.find((s) => s.start > now) ?? day.slots[0] ?? null;
  const keptStart = useKept(`${venueId} ${day.start}`, suggested?.start ?? null, (start) => day.slots.some((s) => s.start === start && isBookable(s)));
  const selectedSlot = wanted ?? day.slots.find((s) => s.start === keptStart) ?? suggested;
  useAddress({ at: picked && selectedSlot ? selectedSlot.start : null, on: pickedId === venues[0]?.id ? null : pickedId });

  const [cancelDialogOpen, setCancelDialogOpen] = useState(false);
  const [cancelTarget, setCancelTarget] = useState<Booking | null>(null);
  const [bookingResult, setBookingResult] = useState<BookingResult | null>(null);

  // Real-time updates via WebSocket (venue-level subscription)
  const onWsEvent = useCallback(() => {
    // Don't reload mid-booking: an event arriving during the confirm transition would re-read
    // stale state and momentarily re-show the just-booked seats as free.
    if (!isPending) void refresh();
  }, [refresh, isPending]);
  const { status } = useWebSocket({ type: "subscribe", resourceId: venueId, onChange: onWsEvent });

  // Somebody else booked or cancelled a seat of the show in view. Holds are not in here: they only ring.
  const soldAt = (seatId: string) => (selectedSlot ? bookingAt(reads, seatId, selectedSlot) : undefined);
  const changes = useLiveChanges(`${venueId} ${selectedSlot?.start}`, new Map(seatIds.map((id) => [id, soldAt(id) ? 0 : 1])));
  // What the visitor took is no news to them.
  const [myBookings, setMyBookings] = useState<ReadonlySet<string>>(new Set());
  const others = { id: changes.id, by: new Map([...changes.by].filter(([id, by]) => by > 0 || !myBookings.has(soldAt(id)?.id ?? ""))) };
  const news = newsOf(others.by, seatName);

  function onOver(seatId: string) {
    toast.error(`${seatName(seatId)} is no longer held for you. Pick it again if you still want it.`);
    void refresh();
  }

  function handleToggleSeat(seatId: string) {
    if (!selectedSlot || selectedSlot.start <= now) return;
    // Picking a seat picks its show too, so that the page does not move to another one.
    setPicked({ day: day.start, time: selectedSlot.start - day.start });
    if (selectedSeats.has(seatId)) setLetGo(new Set([...letGo, ...(shown.seats.holds[seatId] ?? []).map((h) => h.id)]));
    toggleSeat(seatId, selectedSlot);
  }

  function pickShow(start: number) {
    const its = days.find((d) => d.slots.some((s) => s.start === start));
    if (!its) return;
    setPicked({ day: its.start, time: start - its.start });
    clearSelection();
  }

  function pickDay(start: number) {
    setPicked({ day: start, time: picked?.time ?? null });
    clearSelection();
  }

  function getSeatSection(seatId: string): SeatSection | undefined {
    return sections.find((s) => s.seats.some((seat) => seat.id === seatId));
  }

  const selectedTotal = Array.from(selectedSeats).reduce((sum, seatId) => {
    const section = getSeatSection(seatId);
    return sum + (section?.price ?? 0);
  }, 0);

  async function handleBookSelected() {
    if (selectedSeats.size === 0 || !selectedSlot) return;
    startTransition(async () => {
      try {
        const seatList = Array.from(selectedSeats);
        const bookedSeats = sections.flatMap((s) => s.seats).filter((s) => selectedSeats.has(s.id));
        const slotStart = selectedSlot.start;
        const slotEnd = selectedSlot.end;
        // bookHeldSeats releases each seat's hold server-side BEFORE booking, so the atomic
        // batch can't conflict with the client's own holds. Closing the sockets first and then
        // booking raced the unawaited socket-close release and intermittently lost the booking.
        const created = await bookHeldSeats({
          seatIds: seatList,
          start: slotStart,
          end: slotEnd,
          label: venueName,
        });
        setMyBookings(new Set([...myBookings, ...created.map((b) => b.id)]));
        // Read before letting go, so that the seats never look free in between.
        await refresh();
        // The holds were already released server-side by bookHeldSeats; this only closes the sockets.
        clearSelection();
        // Success → the shared modal: human receipt + the verbatim deltat rows.
        setBookingResult({
          title: `${seatList.length} seat${seatList.length > 1 ? "s" : ""} · ${venueName}`,
          subtitle: `${dayName(slotStart)}, ${formatTime(slotStart)} to ${formatTime(slotEnd)}`,
          bookings: created,
          resources: bookedSeats,
        });
      } catch (err) {
        toast.error(formatError(err instanceof Error ? err.message : String(err)));
      }
    });
  }

  function handleBookingClick(booking: Booking) {
    setCancelTarget(booking);
    setCancelDialogOpen(true);
  }

  async function handleCancelConfirm() {
    if (!cancelTarget) return;
    setCancelDialogOpen(false);
    startTransition(async () => {
      try {
        await cancelBooking(cancelTarget.id);
        toast.success("Booking cancelled");
        tellMyBookingsChanged();
        await refresh();
      } catch (err) {
        toast.error(formatError(err instanceof Error ? err.message : String(err)));
      }
    });
  }

  function seatName(seatId: string): string {
    for (const s of sections) {
      const seat = s.seats.find((x) => x.id === seatId);
      if (seat) return seat.name;
    }
    return seatId;
  }

  const rooms = useMemo(() => (curved && seatIds.length <= DRAWABLE_SEATS ? sections.flatMap((s) => buildGrid(s.seats).rows) : null), [curved, seatIds.length, sections]);
  /** The visitor's own seats count as free in the pictures of the shows: their own pick is no news. */
  const isOpen = (id: string, slot: AvailabilitySlot) => (slot.start === selectedSlot?.start && selectedSeats.has(id)) || seatStatusAt(seen, id, slot) === "available";
  const shows: Show[] = day.slots.map((slot) => ({
    start: slot.start,
    free: seatIds.filter((id) => isOpen(id, slot)).length,
    total: seatIds.length,
    isOver: slot.start <= now,
    room: rooms && rooms.map((row) => row.flatMap((seat) => (seat ? [isOpen(seat.id, slot)] : []))),
  }));

  /** The two closest times with a free seat: of this day, or else of the other days. */
  function instead(): TicketProps["others"] {
    if (!selectedSlot) return [];
    const withRoom = days.flatMap((d) => d.slots).filter((s) => s.start !== selectedSlot.start && isBookable(s));
    const today = withRoom.filter((s) => day.slots.includes(s));
    const distance = (s: AvailabilitySlot) => Math.abs(s.start - selectedSlot.start);
    return (today.length > 0 ? today : withRoom)
      .toSorted((a, b) => distance(a) - distance(b))
      .slice(0, 2)
      .toSorted((a, b) => a.start - b.start)
      .map(({ start }) => ({
        start,
        label: today.length > 0 ? formatTime(start) : `${new Date(start).toLocaleDateString(undefined, { weekday: "short" })} ${formatTime(start)}`,
      }));
  }

  const ticket: TicketProps = {
    slot: selectedSlot,
    seats: Array.from(selectedSeats)
      .map(seatName)
      .sort((a, b) => a.localeCompare(b, undefined, { numeric: true })),
    held,
    total: selectedTotal,
    isFull: shows.some((s) => s.start === selectedSlot?.start && !s.isOver && s.free === 0),
    others: instead(),
    isPending,
    onPickTime: pickShow,
    onBook: handleBookSelected,
  };

  const columns = "lg:grid-cols-[minmax(0,1fr)_19rem]";

  return (
    <div className="relative h-full overflow-y-auto overflow-x-hidden bg-dt-canvas text-dt-ink">
      <div className="relative">
        {/* The band ends behind the cards, on a slant. */}
        <div aria-hidden className={cn(BAND, "absolute inset-x-0 -bottom-28 top-0")} />
        <div className="relative pt-6 sm:pt-8">
          <header className="dark mx-auto flex max-w-[76rem] flex-wrap items-end justify-between gap-x-8 gap-y-3 px-5 pb-4 text-dt-ink sm:px-8">
            <div className="min-w-0">
              {/* h2: the page around the example has the h1. */}
              {/* A name with a dot in it breaks after the dot, never before. */}
              <h2 className="text-balance text-[2.5rem] font-bold leading-none tracking-[-0.04em] text-white sm:text-[3.25rem]">{venueName.replace(" · ", "\u00a0· ")}</h2>
              <LiveLine status={status} news={news} newsId={changes.id} className="mt-3" />
            </div>
            <p className="flex items-center gap-2 text-[13px] text-white">
              {primitive.label}
              {primitive.specId && <span className="rounded-full border border-white/30 px-2 py-px font-mono text-[11px]">{primitive.specId}</span>}
            </p>
          </header>

          <div className="flex flex-col gap-2">
            {venues.length > 1 && <Venues venues={venues} picked={pickedId} onPick={setPickedId} />}
            {first.days > 1 && <Days days={days} picked={day.start} noRoom="No seats left" onPick={pickDay} />}
            {shows.length > 0 && <Shows about={`${venueId} ${day.start}`} shows={shows} picked={selectedSlot?.start ?? null} onPick={pickShow} />}
          </div>

          {curved && (
            <div className={cn("mx-auto mt-5 grid max-w-[76rem] gap-4 px-5 sm:px-8", columns)}>
              <Screen />
            </div>
          )}
        </div>
      </div>

      <div className="relative mx-auto max-w-[76rem] px-5 pb-44 sm:px-8 lg:pb-10">
        <div className={cn("grid items-start gap-4", columns, curved ? "-mt-1" : "mt-5")}>
          <div className="min-w-0 rounded-xl border border-dt-line-strong bg-dt-surface px-2 py-4 shadow-dt-surface sm:p-5">
            {!selectedSlot || sections.length === 0 ? (
              <p className="py-16 text-center text-[15px] text-dt-ink-2">No availability right now.</p>
            ) : (
              <SeatMap
                sections={sections}
                availabilityByResource={reads.availability}
                bookingsByResource={reads.bookings}
                holdsByResource={holds}
                slotStart={selectedSlot.start}
                slotEnd={selectedSlot.end}
                selectedIds={selectedSeats}
                onToggle={handleToggleSeat}
                onBookingClick={handleBookingClick}
                curved={curved}
                changes={others}
                title={venueName}
                myBookings={myBookings}
              />
            )}
          </div>
          <Ticket {...ticket} className={cn("hidden lg:block", curved && "lg:-mt-24")} />
        </div>
      </div>
      <TicketBar {...ticket} className="lg:hidden" />

      {cancelTarget && (
        <CancelBookingDialog
          open={cancelDialogOpen}
          onOpenChange={setCancelDialogOpen}
          resourceName={seatName(cancelTarget.resourceId)}
          start={cancelTarget.start}
          end={cancelTarget.end}
          onConfirm={handleCancelConfirm}
        />
      )}

      <BookingConfirmedModal
        result={bookingResult}
        onClose={() => setBookingResult(null)}
        onBookAnother={() => setBookingResult(null)}
      />
    </div>
  );
}

/** The screens or flights to choose from, in one row as wide as the page. */
function Venues({ venues, picked, onPick }: { venues: SeatView["venues"]; picked: string; onPick: (id: string) => void }) {
  return (
    <FadingRow label="Venue" picked={picked} className="overflow-x-auto overflow-y-hidden">
      <div className="flex w-max min-w-full justify-center gap-2 px-16 py-1">
        {venues.map((venue) => (
          <button
            key={venue.id}
            type="button"
            aria-pressed={venue.id === picked}
            onClick={() => onPick(venue.id)}
            className={cn(
              "flex min-h-11 min-w-52 flex-1 items-center justify-center rounded-lg px-4 py-2 text-center text-[14px] font-semibold leading-tight outline-none transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-white sm:max-w-80",
              venue.id === picked ? "bg-white text-[#0a2540]" : "border border-white/30 text-white hover:bg-white/10"
            )}
          >
            {venue.name}
          </button>
        ))}
      </div>
    </FadingRow>
  );
}
