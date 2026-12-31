"use client";

import { useEffect, useMemo, useState, useCallback, useTransition } from "react";
import { toast } from "sonner";
import { Loader2 } from "lucide-react";
import { Segmented } from "./ui/segmented";
import { BookButton } from "./book-button";
import { SeatMap } from "./seat-map";
import { CancelBookingDialog } from "./booking-dialog";
import { Stage, type StagePrimitive } from "./stage";
import { BookingConfirmedModal, type BookingResult } from "./booking-confirmed-modal";
import type { Booking } from "../lib/schemas";
import type { Hold } from "@open-deltat/client";
import { dayBounds, formatTime } from "@open-deltat/shared/time";
import { askedOrFirst } from "../lib/asked-time";
import { allSeatIds, type SeatSection } from "../lib/seat-sections";
import { within } from "../lib/today";
import { tellMyBookingsChanged } from "../lib/my-bookings-changed";
import { Connected, type FirstView } from "./connected";
import { useView } from "../hooks/use-view";
import { useWebSocket } from "../hooks/use-websocket";
import { useSeatHolds } from "../hooks/use-seat-holds";

import { bookHeldSeats, cancelBooking } from "../actions/bookings";
import { getSeatState } from "../actions/seat-state";
import { readVenue, type SeatView, type VenueView } from "../actions/seat-view";
import { formatError } from "../lib/format-error";

const PRIMITIVE: StagePrimitive = { label: "Hold a seat, then book it", specId: "AVAIL-02" };

export function SeatBookingPage({ first, primitive = PRIMITIVE }: { first: FirstView<SeatView>; primitive?: StagePrimitive }) {
  return <Connected first={first}>{(view) => <SeatBooker first={view} primitive={primitive} />}</Connected>;
}

function SeatBooker({ first, primitive }: { first: SeatView; primitive: StagePrimitive }) {
  const { venues, asked } = first;
  const [isPending, startTransition] = useTransition();

  // The one picked. Until its seats are here, the page keeps showing the venue before it.
  const [pickedId, setPickedId] = useState(first.venue.id);
  const [shown, refresh] = useView(first.venue, async (now): Promise<VenueView> =>
    now.id === pickedId
      ? { ...now, seats: await getSeatState(allSeatIds(now.sections), now.span.start, now.span.end) }
      : readVenue(pickedId, now.span)
  );
  const { id: venueId, name: venueName, sections } = shown;
  useEffect(() => {
    if (pickedId !== venueId) void refresh();
  }, [pickedId, venueId, refresh]);

  const [day] = useState(() => dayBounds(new Date(asked?.at ?? Date.now())));
  const venueSlots = useMemo(() => within(shown.showtimes, { start: day.dayStart, end: day.dayEnd }), [shown.showtimes, day]);
  const [pickedStart, setPickedStart] = useState<number | null>(null);
  const selectedSlot = venueSlots.find((s) => s.start === pickedStart) ?? askedOrFirst(venueSlots, asked);

  const [cancelDialogOpen, setCancelDialogOpen] = useState(false);
  const [cancelTarget, setCancelTarget] = useState<Booking | null>(null);
  const [bookingResult, setBookingResult] = useState<BookingResult | null>(null);

  const { selectedSeats, toggleSeat, clearSelection } = useSeatHolds();
  useEffect(() => clearSelection(), [venueId, clearSelection]);

  const availability = useMemo(() => new Map(Object.entries(shown.seats.availability)), [shown.seats]);
  const bookings = useMemo(() => new Map(Object.entries(shown.seats.bookings)), [shown.seats]);

  // Real-time updates via WebSocket (venue-level subscription)
  const onWsEvent = useCallback(() => {
    // Don't reload mid-booking: an event arriving during the confirm transition would re-read
    // stale state and momentarily re-show the just-booked seats as free.
    if (!isPending) void refresh();
  }, [refresh, isPending]);
  useWebSocket({ type: "subscribe", resourceId: venueId, onChange: onWsEvent });

  function handleToggleSeat(seatId: string) {
    if (!selectedSlot) return;
    toggleSeat(seatId, selectedSlot);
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
        // The holds were already released server-side by bookHeldSeats; this only closes the sockets.
        clearSelection();
        // Success → the shared modal: human receipt + the verbatim deltat rows.
        setBookingResult({
          title: `${seatList.length} seat${seatList.length > 1 ? "s" : ""} · ${venueName}`,
          subtitle: `${formatTime(slotStart)} to ${formatTime(slotEnd)}`,
          bookings: created,
          resources: bookedSeats,
        });
        await refresh();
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

  // Filter out my own holds so they show as selected (green) not held (amber). selectedSeats mirrors
  // the open hold sockets, so it is the set of seats I hold.
  const otherHolds = new Map<string, Hold[]>(Object.entries(shown.seats.holds).filter(([seatId]) => !selectedSeats.has(seatId)));

  // Selectors live in context, right above the seat map they filter, not stranded at the top.
  const controls =
    venues.length > 1 || venueSlots.length > 1 ? (
      <div className="mb-5 flex flex-col items-center gap-2">
        {venues.length > 1 && (
          <Segmented
            items={venues.map((v) => ({ value: v.id, label: v.name }))}
            value={pickedId}
            onChange={(v) => setPickedId(v)}
            ariaLabel="Venue"
          />
        )}
        {venueSlots.length > 1 && (
          <Segmented
            items={venueSlots.map((s) => ({ value: s.start, label: formatTime(s.start) }))}
            value={selectedSlot?.start ?? null}
            onChange={(start) => {
              setPickedStart(start);
              clearSelection();
            }}
            ariaLabel="Showtime"
          />
        )}
      </div>
    ) : null;

  const bookingTray =
    selectedSeats.size > 0 && selectedSlot ? (
      <div className="flex flex-wrap items-center gap-3">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
          {Array.from(selectedSeats)
            .map((id) => ({ id, name: seatName(id), price: getSeatSection(id)?.price }))
            .sort((a, b) => a.name.localeCompare(b.name))
            .map(({ id, name, price }) => (
              <span
                key={id}
                className="rounded-full bg-dt-ink/[0.07] px-2.5 py-1 text-xs font-medium tabular-nums text-dt-ink"
              >
                {name}
                {price != null && <span className="ml-1 text-dt-ink-3">${price}</span>}
              </span>
            ))}
        </div>
        <BookButton onClick={handleBookSelected} loading={isPending}>
          Book {selectedSeats.size}
          {selectedTotal > 0 && ` · $${selectedTotal.toLocaleString()}`}
        </BookButton>
      </div>
    ) : undefined;

  const surface =
    !selectedSlot || sections.length === 0 ? (
      <div className="py-16 text-center text-sm text-dt-ink-3">No availability right now.</div>
    ) : (
      <SeatMap
        sections={sections}
        availabilityByResource={availability}
        bookingsByResource={bookings}
        holdsByResource={otherHolds}
        slotStart={selectedSlot.start}
        slotEnd={selectedSlot.end}
        selectedIds={selectedSeats}
        onToggle={handleToggleSeat}
        onBookingClick={handleBookingClick}
      />
    );

  return (
    <>
      <Stage primitive={primitive} title={venueName} tray={bookingTray}>
        {controls}
        {surface}
      </Stage>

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

      {isPending && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-dt-canvas/40 backdrop-blur-[3px]">
          <div className="flex items-center gap-2 rounded-full border border-dt-line bg-dt-raised px-4 py-2 text-sm text-dt-ink-2 shadow-dt-float">
            <Loader2 className="h-4 w-4 animate-spin" />
            Working…
          </div>
        </div>
      )}
    </>
  );
}
