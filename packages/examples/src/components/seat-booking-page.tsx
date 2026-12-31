"use client";

import { useEffect, useMemo, useState, useCallback, useTransition } from "react";
import { toast } from "sonner";
import { bookingAt, buildGrid, SeatMap, seatStatusAt, type SeatReads } from "./seat-map";
import { CancelBookingDialog } from "./booking-dialog";
import type { StagePrimitive } from "./stage";
import { BookingConfirmedModal, type BookingResult } from "./booking-confirmed-modal";
import { LiveLine } from "./live-line";
import { Screen } from "./screen";
import { Shows, type Show } from "./shows";
import { Ticket, TicketBar, type TicketProps } from "./seat-ticket";
import type { AvailabilitySlot, Booking } from "../lib/schemas";
import type { Hold } from "@open-deltat/client";
import { dayBounds, formatTime } from "@open-deltat/shared/time";
import { cn } from "@open-deltat/shared/utils";
import { BAND } from "../lib/accent";
import { allSeatIds, type SeatSection } from "../lib/seat-sections";
import { within } from "../lib/today";
import { tellMyBookingsChanged } from "../lib/my-bookings-changed";
import { newsOf } from "../lib/live-news";
import { Connected, type FirstView } from "./connected";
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

function SeatBooker({ first, primitive, curved }: { first: SeatView; primitive: StagePrimitive; curved: boolean }) {
  const { venues, asked } = first;
  const [isPending, startTransition] = useTransition();
  const [now] = useState(() => Date.now());

  // The one picked. Until its seats are here, the page keeps showing the venue before it.
  const [pickedId, setPickedId] = useState(first.venue.id);
  const [shown, refresh] = useView(first.venue, async (view): Promise<VenueView> =>
    view.id === pickedId
      ? { ...view, seats: await getSeatState(allSeatIds(view.sections), view.span.start, view.span.end) }
      : readVenue(pickedId, view.span)
  );
  const { id: venueId, name: venueName, sections } = shown;
  useEffect(() => {
    if (pickedId !== venueId) void refresh();
  }, [pickedId, venueId, refresh]);

  const [day] = useState(() => dayBounds(new Date(asked?.at ?? Date.now())));
  const venueSlots = useMemo(() => within(shown.showtimes, { start: day.dayStart, end: day.dayEnd }), [shown.showtimes, day]);

  const { selectedSeats, toggleSeat, clearSelection } = useSeatHolds();
  useEffect(() => clearSelection(), [venueId, clearSelection]);
  const [letGo, setLetGo] = useState<ReadonlySet<string>>(new Set());
  const reads = useMemo(() => withoutLetGo(shown.seats, letGo), [shown.seats, letGo]);
  // The visitor's own holds are drawn as theirs, not as somebody else's.
  const holds = new Map([...(reads.holds ?? [])].filter(([seatId]) => !selectedSeats.has(seatId)));
  const seen: SeatReads = { ...reads, holds };

  const seatIds = allSeatIds(sections);
  const freeIds = (slot: AvailabilitySlot) => seatIds.filter((id) => seatStatusAt(seen, id, slot) === "available");

  // Whoever has not picked a time sees the next show with a free seat. It stays while it has one.
  const [pickedStart, setPickedStart] = useState<number | null>(null);
  const suggested = venueSlots.find((s) => s.start > now && freeIds(s).length > 0) ?? venueSlots[0] ?? null;
  const keptStart = useKept(venueId, suggested?.start ?? null, (start) => venueSlots.some((s) => s.start === start && freeIds(s).length > 0));
  const slotAt = (start: number | null | undefined) => venueSlots.find((s) => s.start === start);
  const selectedSlot = slotAt(pickedStart) ?? slotAt(asked?.at) ?? slotAt(keptStart) ?? venueSlots[0] ?? null;

  const [cancelDialogOpen, setCancelDialogOpen] = useState(false);
  const [cancelTarget, setCancelTarget] = useState<Booking | null>(null);
  const [bookingResult, setBookingResult] = useState<BookingResult | null>(null);

  // Real-time updates via WebSocket (venue-level subscription)
  const onWsEvent = useCallback(() => {
    // Don't reload mid-booking: an event arriving during the confirm transition would re-read
    // stale state and momentarily re-show the just-booked seats as free.
    if (!isPending) void refresh();
  }, [refresh, isPending]);
  const stream = useWebSocket({ type: "subscribe", resourceId: venueId, onChange: onWsEvent });

  // Somebody else booked or cancelled a seat of the show in view. Holds are not in here: they only ring.
  const soldAt = (seatId: string) => (selectedSlot ? bookingAt(reads, seatId, selectedSlot) : undefined);
  const changes = useLiveChanges(`${venueId} ${selectedSlot?.start}`, new Map(seatIds.map((id) => [id, soldAt(id) ? 0 : 1])));
  // What the visitor took is no news to them.
  const [myBookings, setMyBookings] = useState<ReadonlySet<string>>(new Set());
  const others = { id: changes.id, by: new Map([...changes.by].filter(([id, by]) => by > 0 || !myBookings.has(soldAt(id)?.id ?? ""))) };
  const news = newsOf(others.by, seatName);

  function handleToggleSeat(seatId: string) {
    if (!selectedSlot) return;
    // Picking a seat picks its show too, so that the page does not move to another one.
    setPickedStart(selectedSlot.start);
    if (selectedSeats.has(seatId)) setLetGo(new Set([...letGo, ...(shown.seats.holds[seatId] ?? []).map((h) => h.id)]));
    toggleSeat(seatId, selectedSlot);
  }

  function pickTime(start: number) {
    setPickedStart(start);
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
          subtitle: `${formatTime(slotStart)} to ${formatTime(slotEnd)}`,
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
  const shows: Show[] = venueSlots.map((slot) => ({
    start: slot.start,
    free: seatIds.filter((id) => isOpen(id, slot)).length,
    total: seatIds.length,
    room: rooms && rooms.map((row) => row.flatMap((seat) => (seat ? [isOpen(seat.id, slot)] : []))),
  }));

  const ticket: TicketProps = {
    slot: selectedSlot,
    seats: Array.from(selectedSeats)
      .map(seatName)
      .sort((a, b) => a.localeCompare(b, undefined, { numeric: true })),
    total: selectedTotal,
    isFull: shows.some((s) => s.start === selectedSlot?.start && s.free === 0),
    others: shows.filter((s) => s.free > 0 && s.start !== selectedSlot?.start).map((s) => s.start),
    isPending,
    onPickTime: pickTime,
    onBook: handleBookSelected,
  };

  const columns = "lg:grid-cols-[minmax(0,1fr)_19rem]";

  return (
    <div className="relative h-full overflow-y-auto overflow-x-hidden bg-dt-canvas text-dt-ink">
      <div className="relative">
        {/* The band ends behind the cards, on a slant. */}
        <div aria-hidden className={cn(BAND, "absolute inset-x-0 -bottom-28 top-0 [clip-path:polygon(0_0,100%_0,100%_calc(100%_-_5rem),0_100%)]")} />
        <div className="relative mx-auto max-w-[76rem] px-5 pt-6 sm:px-8 sm:pt-8">
          <header className="flex flex-wrap items-end justify-between gap-x-8 gap-y-3 pb-5">
            <div className="min-w-0">
              {/* h2: the page around the example has the h1. */}
              <h2 className="text-balance text-[2.5rem] font-bold leading-none tracking-[-0.04em] text-white sm:text-[3.25rem]">{venueName}</h2>
              {/* The live line is drawn for a white card. On the band it takes the band's colours. */}
              <div className="mt-3 w-fit max-w-full [--dt-accent:#34d399] [--dt-ink-2:rgb(255_255_255/0.85)] [--dt-ink:#ffffff]">
                <LiveLine {...stream} news={news} newsId={changes.id} />
              </div>
            </div>
            <p className="flex items-center gap-2 text-[13px] text-white/85">
              {primitive.label}
              {primitive.specId && <span className="rounded-full border border-white/30 px-2 py-px font-mono text-[11px]">{primitive.specId}</span>}
            </p>
          </header>

          {venues.length > 1 && <Venues venues={venues} picked={pickedId} onPick={setPickedId} />}
          {shows.length > 0 && <Shows about={venueId} shows={shows} picked={selectedSlot?.start ?? null} onPick={pickTime} />}

          {curved && (
            <div className={cn("mt-6 grid gap-4", columns)}>
              <Screen />
            </div>
          )}
        </div>
      </div>

      <div className="relative mx-auto max-w-[76rem] px-5 pb-36 sm:px-8 lg:pb-10">
        <div className={cn("grid items-start gap-4", columns, curved ? "-mt-1" : "mt-5")}>
          <div className="min-w-0 rounded-xl border border-dt-line bg-dt-surface px-2 py-4 shadow-dt-surface sm:p-5">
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

/** The screens or flights to choose from, side by side over the whole width. */
function Venues({ venues, picked, onPick }: { venues: SeatView["venues"]; picked: string; onPick: (id: string) => void }) {
  return (
    <div role="group" aria-label="Venue" className="-mx-5 mb-2 grid auto-cols-[minmax(13rem,1fr)] grid-flow-col gap-2 overflow-x-auto px-5 py-1 [scrollbar-width:none] sm:-mx-8 sm:px-8">
      {venues.map((venue) => (
        <button
          key={venue.id}
          type="button"
          aria-pressed={venue.id === picked}
          onClick={() => onPick(venue.id)}
          className={cn(
            "flex min-h-11 items-center justify-center rounded-lg px-3 py-2 text-center text-[14px] font-semibold leading-tight outline-none transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-white",
            venue.id === picked ? "bg-white text-[#0a2540]" : "border border-white/25 text-white hover:bg-white/10"
          )}
        >
          {venue.name}
        </button>
      ))}
    </div>
  );
}
