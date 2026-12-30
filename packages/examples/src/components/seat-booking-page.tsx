"use client";

import { useEffect, useState, useCallback, useTransition } from "react";
import { toast } from "sonner";
import { Loader2 } from "lucide-react";
import { Segmented } from "./ui/segmented";
import { BookButton } from "./book-button";
import { SeatMap } from "./seat-map";
import { CancelBookingDialog } from "./booking-dialog";
import { Stage, type StagePrimitive } from "./stage";
import { BookingConfirmedModal, type BookingResult } from "./booking-confirmed-modal";
import type { Resource, AvailabilitySlot, Booking } from "../lib/schemas";
import type { SeatSection } from "../lib/seat-sections";
import type { Hold } from "@open-deltat/client";
import { toLocalDateString, formatTime } from "@open-deltat/shared/time";
import { buildSections, allSeatIds } from "../lib/seat-sections";
import { usePersonalCalendar } from "./personal-calendar-provider";
import { useWebSocket } from "../hooks/use-websocket";
import { useSeatHolds } from "../hooks/use-seat-holds";

import { getResources } from "../actions/resources";
import { getAvailability } from "../actions/availability";
import { bookHeldSeats, cancelBooking, cancelBookingWithMirror } from "../actions/bookings";
import { getSeatState } from "../actions/seat-state";
import { askedOrFirst, askedTime } from "../lib/asked-time";
import { formatError } from "../lib/format-error";

export function SeatBookingPage({
  seedFn,
  primitive = { label: "Hold a seat, then book it", specId: "AVAIL-02" },
}: {
  seedFn: () => Promise<string[]>;
  primitive?: StagePrimitive;
}) {
  const { calendarId } = usePersonalCalendar();
  const [resources, setResources] = useState<Resource[]>([]);
  const [loading, setLoading] = useState(true);
  const [isPending, startTransition] = useTransition();

  const [venueIds, setVenueIds] = useState<string[]>([]);
  const [venueId, setVenueId] = useState<string | null>(null);
  const [date, setDate] = useState(toLocalDateString(new Date()));

  const [venueSlots, setVenueSlots] = useState<AvailabilitySlot[]>([]);
  const [selectedSlot, setSelectedSlot] = useState<{ start: number; end: number } | null>(null);

  const [availability, setAvailability] = useState<Map<string, AvailabilitySlot[]>>(new Map());
  const [bookings, setBookings] = useState<Map<string, Booking[]>>(new Map());
  const [holds, setHolds] = useState<Map<string, Hold[]>>(new Map());

  const [cancelDialogOpen, setCancelDialogOpen] = useState(false);
  const [cancelTarget, setCancelTarget] = useState<Booking | null>(null);
  const [bookingResult, setBookingResult] = useState<BookingResult | null>(null);

  const { selectedSeats, toggleSeat, clearSelection } = useSeatHolds();

  const venue = resources.find((r) => r.id === venueId) ?? null;
  const sections = venueId ? buildSections(venueId, resources) : [];
  const venues = resources.filter((r) => venueIds.includes(r.id));

  useEffect(() => {
    if (!venueId || !date) return;
    const dayStart = new Date(`${date}T00:00`).getTime();
    if (isNaN(dayStart)) return;
    const dayEnd = dayStart + 86_400_000;

    getAvailability(venueId, dayStart, dayEnd)
      .then((slots) => {
        setVenueSlots(slots);
        setSelectedSlot(askedOrFirst(slots, askedTime()));
        setAvailability(new Map());
        setBookings(new Map());
        setHolds(new Map());
        clearSelection();
      })
      .catch((err) => {
        console.error("Failed to get venue availability:", err);
        setVenueSlots([]);
      });
  }, [venueId, date, resources, clearSelection]);

  // Load seat data (availability, bookings, holds) for a time range
  const loadSeatData = useCallback(
    async (seatIds: string[], start: number, end: number) => {
      if (seatIds.length === 0) return;
      try {
        const { availability: availMap, bookings: bookMap, holds: holdMap } =
          await getSeatState(seatIds, start, end);
        setAvailability(new Map(Object.entries(availMap)));
        const filteredBookings = new Map<string, Booking[]>();
        for (const [id, bks] of Object.entries(bookMap)) {
          filteredBookings.set(id, bks.filter((b) => b.start < end && b.end > start));
        }
        setBookings(filteredBookings);
        const now = Date.now();
        const filteredHolds = new Map<string, Hold[]>();
        for (const [id, hs] of Object.entries(holdMap)) {
          filteredHolds.set(
            id,
            hs.filter((h) => h.start < end && h.end > start && h.expiresAt > now)
          );
        }
        setHolds(filteredHolds);
      } catch (err) {
        console.error("Failed to load seat data:", err);
        toast.error("Failed to load seat data");
      }
    },
    []
  );

  useEffect(() => {
    if (!selectedSlot || !venueId) return;
    const seatIds = allSeatIds(buildSections(venueId, resources));
    if (seatIds.length === 0) return;
    loadSeatData(seatIds, selectedSlot.start, selectedSlot.end);
    clearSelection();
    // Only the slot is a dep: venueId/resources reload through their own effects, so listing them
    // here would double-load whenever they change.
  }, [selectedSlot]); // eslint-disable-line react-hooks/exhaustive-deps

  // Real-time updates via WebSocket (venue-level subscription)
  const onWsEvent = useCallback(() => {
    // Don't reload mid-booking: an event arriving during the confirm transition would re-read
    // stale state and momentarily re-show the just-booked seats as free.
    if (isPending) return;
    if (selectedSlot && venueId) {
      const seatIds = allSeatIds(buildSections(venueId, resources));
      if (seatIds.length > 0) loadSeatData(seatIds, selectedSlot.start, selectedSlot.end);
    }
  }, [selectedSlot, venueId, resources, loadSeatData, isPending]);
  useWebSocket(venueId ? { type: "subscribe", resourceId: venueId, onChange: onWsEvent } : null);

  useEffect(() => {
    async function init() {
      try {
        const ids = await seedFn();
        const all = await getResources();
        setResources(all);
        setVenueIds(ids);
        const asked = askedTime();
        if (asked) setDate(toLocalDateString(new Date(asked.at)));
        if (ids.length > 0) setVenueId(ids.find((id) => id === asked?.on) ?? ids[0]);
      } catch (err) {
        console.error("Failed to seed:", err);
        toast.error("Failed to connect to Δt. Is it running?");
      } finally {
        setLoading(false);
      }
    }
    init();
    // Seed once on mount; re-running on a new seedFn identity would reseed the venue.
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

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
        const bookedResources = resources.filter((r) => selectedSeats.has(r.id));
        const slotStart = selectedSlot.start;
        const slotEnd = selectedSlot.end;
        const calendar = calendarId
          ? {
              resourceId: calendarId,
              label: `${venue?.name ?? "Booking"} ${seatList.map(seatName).sort().join(", ")}`.trim(),
            }
          : undefined;
        // bookHeldSeats releases each seat's hold server-side BEFORE booking, so the atomic
        // batch can't conflict with the client's own holds. Closing the sockets first and then
        // booking raced the unawaited socket-close release and intermittently lost the booking.
        const created = await bookHeldSeats({
          seatIds: seatList,
          start: slotStart,
          end: slotEnd,
          label: venue?.name ?? "Booking",
          calendar,
        });
        // The holds were already released server-side by bookHeldSeats; this only closes the sockets.
        clearSelection();
        // Success → the shared modal: human receipt + the verbatim deltat rows.
        setBookingResult({
          title: `${seatList.length} seat${seatList.length > 1 ? "s" : ""} · ${venue?.name ?? "Booking"}`,
          subtitle: `${formatTime(slotStart)} to ${formatTime(slotEnd)}`,
          bookings: created,
          resources: bookedResources,
        });
        const seatIds = allSeatIds(sections);
        await loadSeatData(seatIds, slotStart, slotEnd);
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
    if (!cancelTarget || !selectedSlot) return;
    setCancelDialogOpen(false);
    startTransition(async () => {
      try {
        if (calendarId) {
          await cancelBookingWithMirror(cancelTarget.id, calendarId, cancelTarget.start, cancelTarget.end);
        } else {
          await cancelBooking(cancelTarget.id);
        }
        toast.success("Booking cancelled");
        const seatIds = allSeatIds(sections);
        await loadSeatData(seatIds, selectedSlot.start, selectedSlot.end);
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
  const otherHolds = new Map<string, Hold[]>();
  for (const [seatId, seatHolds] of holds) {
    if (!selectedSeats.has(seatId)) {
      otherHolds.set(seatId, seatHolds);
    }
  }

  if (loading) {
    return (
      <div className="dt-canvas flex h-full items-center justify-center text-dt-ink-3">
        <div className="flex items-center gap-2 text-sm">
          <Loader2 className="h-4 w-4 animate-spin" />
          Connecting to Δt…
        </div>
      </div>
    );
  }

  // Selectors live in context, right above the seat map they filter, not stranded at the top.
  const controls =
    venues.length > 1 || venueSlots.length > 1 ? (
      <div className="mb-5 flex flex-col items-center gap-2">
        {venues.length > 1 && (
          <Segmented
            items={venues.map((r) => ({ value: r.id, label: r.name ?? "Venue" }))}
            value={venueId}
            onChange={(v) => setVenueId(v)}
            ariaLabel="Venue"
          />
        )}
        {venueSlots.length > 1 && (
          <Segmented
            items={venueSlots.map((s) => ({ value: s.start, label: formatTime(s.start) }))}
            value={selectedSlot?.start ?? null}
            onChange={(start) => {
              const slot = venueSlots.find((s) => s.start === start);
              if (slot) setSelectedSlot({ start: slot.start, end: slot.end });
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
    !venueId || venueSlots.length === 0 ? (
      <div className="py-16 text-center text-sm text-dt-ink-3">No availability right now.</div>
    ) : !selectedSlot || sections.length === 0 ? (
      <div className="py-16 text-center text-sm text-dt-ink-3">Loading seats…</div>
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
      <Stage primitive={primitive} title={venue?.name ?? undefined} tray={bookingTray}>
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
