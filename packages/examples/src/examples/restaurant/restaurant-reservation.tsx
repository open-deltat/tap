"use client";

import { useState, useEffect, useCallback, useTransition } from "react";
import { toast } from "sonner";
import { ChevronLeft, ChevronRight, Loader2, Minus, Plus, Users } from "lucide-react";
import { Button } from "../../components/ui/button";
import { cn } from "@open-deltat/shared/utils";
import { Stage } from "../../components/stage";
import { ACCENT_CTA, PILL_ACTIVE, PILL_IDLE } from "../../lib/accent";
import { BookingConfirmedModal, type BookingResult } from "../../components/booking-confirmed-modal";
import { RestaurantFloorPlan, type FloorTable, type FloorBar } from "./restaurant-floor-plan";
import { RestaurantTimePicker, restaurantTimeSlots } from "./restaurant-time-picker";
import { toLocalDateString, formatTime, dayBounds } from "@open-deltat/shared/time";
import { askedOrFirst, askedTime } from "../../lib/asked-time";
import { formatError } from "../../lib/format-error";
import type { Resource, AvailabilitySlot, Booking } from "../../lib/schemas";

import { getTablesForPartySize, getBar } from "./actions";
import { getResources } from "../../actions/resources";
import { getAvailability, getMultiResourceAvailability } from "../../actions/availability";
import { getBookingsForResource, batchBookSlots } from "../../actions/bookings";
import { useWebSocket } from "../../hooks/use-websocket";

const MAX_PARTY = 8;

interface Table {
  id: string;
  name: string;
  section: string;
  maxGuests: number;
}

interface Bar {
  id: string;
  name: string;
  capacity: number;
  price: number | null;
}

interface ReservationProps {
  restaurantId: string;
}

export function RestaurantReservation({ restaurantId }: ReservationProps) {
  const [partySize, setPartySize] = useState(2);
  const [asked] = useState(askedTime);
  const [date, setDate] = useState(() => toLocalDateString(new Date(asked?.at ?? Date.now())));
  const [isPending, startTransition] = useTransition();

  const [resources, setResources] = useState<Resource[]>([]);
  const [tables, setTables] = useState<Table[]>([]);
  const [bar, setBar] = useState<Bar | null>(null);

  const [timeSlots, setTimeSlots] = useState<{ start: number; end: number }[]>([]);
  const [slot, setSlot] = useState<{ start: number; end: number } | null>(null);

  const [freeTableIds, setFreeTableIds] = useState<Set<string>>(new Set());
  const [barRemaining, setBarRemaining] = useState(0);

  const [selectedTableId, setSelectedTableId] = useState<string | null>(null);
  const [barSelected, setBarSelected] = useState(false);
  const [result, setResult] = useState<BookingResult | null>(null);

  // Tables that fit the party + the bar, re-fetched when party size changes.
  useEffect(() => {
    getTablesForPartySize(restaurantId, partySize)
      .then(setTables)
      .catch(() => setTables([]));
    getBar(restaurantId)
      .then(setBar)
      .catch(() => setBar(null));
    setSelectedTableId(null);
    setBarSelected(false);
  }, [restaurantId, partySize]);

  // The restaurant's open hours for the chosen day → discrete 90-min slots.
  useEffect(() => {
    const { dayStart, dayEnd } = dayBounds(new Date(`${date}T00:00:00`));
    getAvailability(restaurantId, dayStart, dayEnd)
      .then((slots: AvailabilitySlot[]) => {
        const discrete = restaurantTimeSlots(slots);
        setTimeSlots(discrete);
        setSlot(askedOrFirst(discrete, asked));
      })
      .catch(() => {
        setTimeSlots([]);
        setSlot(null);
      });
  }, [restaurantId, date, asked]);

  // For the chosen slot: which tables are free (a table closed by the blocking rule for
  // tonight's service shows unavailable) and how many bar seats remain.
  const refresh = useCallback(async () => {
    if (!slot || tables.length === 0) {
      setFreeTableIds(new Set());
      return;
    }
    const tableIds = tables.map((t) => t.id);
    const [availMap, barBks] = await Promise.all([
      getMultiResourceAvailability(tableIds, slot.start, slot.end),
      bar ? getBookingsForResource(bar.id) : Promise.resolve([] as Booking[]),
    ]);
    const free = new Set<string>();
    for (const [id, slots] of Object.entries(availMap)) {
      if (slots.some((s) => s.start <= slot.start && s.end >= slot.end)) free.add(id);
    }
    setFreeTableIds(free);
    if (bar) {
      const taken = barBks.filter((b) => b.start < slot.end && b.end > slot.start).length;
      setBarRemaining(Math.max(0, bar.capacity - taken));
    }
  }, [slot, tables, bar]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  // A bubbled BookingConfirmed/Cancelled (yours or another client's) re-derives free tables
  // and bar remaining for the current slot.
  const onWsEvent = useCallback(() => {
    if (isPending) return;
    refresh();
  }, [isPending, refresh]);
  useWebSocket(restaurantId ? { type: "subscribe", resourceId: restaurantId, onChange: onWsEvent } : null);

  // Seed-independent: pull full Resource rows once for the modal's deltat record.
  useEffect(() => {
    getResources().then(setResources).catch(() => setResources([]));
  }, [restaurantId]);

  function shiftDay(delta: number) {
    const d = new Date(date);
    d.setDate(d.getDate() + delta);
    setDate(toLocalDateString(d));
    setSelectedTableId(null);
    setBarSelected(false);
  }

  function pickTable(id: string) {
    setBarSelected(false);
    setSelectedTableId((cur) => (cur === id ? null : id));
  }

  function pickBar() {
    setSelectedTableId(null);
    setBarSelected((cur) => !cur);
    setPartySize((p) => Math.min(p, barRemaining || p));
  }

  const selectedTable = tables.find((t) => t.id === selectedTableId) ?? null;

  function bookTable() {
    if (!selectedTable || !slot) return;
    const resource = resources.find((r) => r.id === selectedTable.id);
    startTransition(async () => {
      try {
        const created = await batchBookSlots([
          {
            resourceId: selectedTable.id,
            start: slot.start,
            end: slot.end,
            label: `${selectedTable.section} · ${selectedTable.name} · ${partySize} guests`,
          },
        ]);
        setResult({
          title: `${selectedTable.name} · ${partySize} guest${partySize > 1 ? "s" : ""}`,
          subtitle: `${selectedTable.section} · ${formatTime(slot.start)} to ${formatTime(slot.end)}`,
          bookings: created,
          resources: resource ? [resource] : undefined,
        });
        setSelectedTableId(null);
        await refresh();
      } catch (err) {
        toast.error(formatError(err instanceof Error ? err.message : String(err)));
      }
    });
  }

  function bookBar() {
    if (!bar || !slot) return;
    const k = Math.min(partySize, barRemaining);
    if (k <= 0) return;
    const resource = resources.find((r) => r.id === bar.id);
    const rows = Array.from({ length: k }, () => ({
      resourceId: bar.id,
      start: slot.start,
      end: slot.end,
      label: `Bar · party of ${k}`,
    }));
    startTransition(async () => {
      try {
        const created = await batchBookSlots(rows);
        setResult({
          title: `Bar · ${k} seat${k > 1 ? "s" : ""}`,
          subtitle: `${formatTime(slot.start)} to ${formatTime(slot.end)}`,
          bookings: created,
          resources: resource ? [resource] : undefined,
        });
        setBarSelected(false);
        await refresh();
      } catch (err) {
        toast.error(formatError(err instanceof Error ? err.message : String(err)));
      }
    });
  }

  const floorTables: FloorTable[] = tables.map((t) => ({
    ...t,
    available: freeTableIds.has(t.id),
  }));
  const floorBar: FloorBar | null = bar
    ? { id: bar.id, name: bar.name, capacity: bar.capacity, remaining: barRemaining }
    : null;

  const dateLabel = new Date(`${date}T00:00:00`).toLocaleDateString(undefined, {
    weekday: "long",
    month: "long",
    day: "numeric",
  });

  const ribbon = (
    <div className="flex flex-col items-center gap-2.5">
      <div className="flex flex-wrap items-center justify-center gap-3">
        <div className="flex items-center gap-1 text-dt-ink-2">
          <Button
            size="icon"
            variant="ghost"
            aria-label="Previous day"
            className="h-11 w-11 rounded-full text-dt-ink-2 hover:bg-dt-sunken hover:text-dt-ink sm:h-9 sm:w-9"
            onClick={() => shiftDay(-1)}
          >
            <ChevronLeft className="h-4 w-4" />
          </Button>
          <span className="min-w-[150px] text-center text-[14px] font-medium text-dt-ink">{dateLabel}</span>
          <Button
            size="icon"
            variant="ghost"
            aria-label="Next day"
            className="h-11 w-11 rounded-full text-dt-ink-2 hover:bg-dt-sunken hover:text-dt-ink sm:h-9 sm:w-9"
            onClick={() => shiftDay(1)}
          >
            <ChevronRight className="h-4 w-4" />
          </Button>
        </div>
        {/* Eight sizes must fit a 390px phone on one row: 40px targets, tight gap, icon hidden. */}
        <div role="group" aria-label="Party size" className="flex items-center gap-1 sm:gap-1.5">
          <Users aria-hidden className="mr-0.5 hidden h-4 w-4 text-dt-ink-3 sm:block" />
          {Array.from({ length: MAX_PARTY }, (_, i) => i + 1).map((n) => (
            <button
              key={n}
              onClick={() => setPartySize(n)}
              aria-pressed={partySize === n}
              className={cn(
                "h-10 w-10 shrink-0 rounded-full border text-[13px] font-medium tabular-nums transition-[background-color,border-color,color,transform] duration-150 active:scale-[0.97] sm:h-9 sm:w-9",
                partySize === n ? PILL_ACTIVE : PILL_IDLE
              )}
            >
              {n}
            </button>
          ))}
        </div>
      </div>
      <RestaurantTimePicker
        slots={timeSlots}
        selectedStart={slot?.start ?? null}
        onSelect={(start, end) => {
          setSlot({ start, end });
          setSelectedTableId(null);
          setBarSelected(false);
        }}
      />
    </div>
  );

  const tray =
    selectedTable && slot ? (
      <div className="flex flex-wrap items-center gap-3">
        <div className="flex-1">
          <div className="text-sm font-semibold text-dt-ink">
            {selectedTable.section} · {selectedTable.name}
          </div>
          <div className="text-xs tabular-nums text-dt-ink-3">
            {partySize} guest{partySize > 1 ? "s" : ""} · {formatTime(slot.start)} to {formatTime(slot.end)}
          </div>
        </div>
        <Button
          onClick={bookTable}
          disabled={isPending}
          className={cn("h-11 px-6 text-[14px] font-semibold", ACCENT_CTA)}
        >
          Reserve table
        </Button>
      </div>
    ) : bar && barSelected && barRemaining > 0 && slot ? (
      <div className="flex flex-wrap items-center gap-3">
        <div className="flex-1">
          <div className="text-sm font-semibold text-dt-ink">{bar.name}</div>
          <div className="text-xs tabular-nums text-dt-ink-3">
            {barRemaining} of {bar.capacity} free · {formatTime(slot.start)} to {formatTime(slot.end)}
          </div>
        </div>
        <div className="flex items-center gap-1">
          <Button
            size="icon"
            variant="ghost"
            aria-label="Fewer seats"
            className="h-11 w-11 rounded-full text-dt-ink-2 hover:bg-dt-sunken hover:text-dt-ink sm:h-9 sm:w-9"
            onClick={() => setPartySize((p) => Math.max(1, p - 1))}
          >
            <Minus className="h-3.5 w-3.5" />
          </Button>
          <span className="w-6 text-center text-sm font-semibold tabular-nums text-dt-ink">
            {Math.min(partySize, barRemaining)}
          </span>
          <Button
            size="icon"
            variant="ghost"
            aria-label="More seats"
            className="h-11 w-11 rounded-full text-dt-ink-2 hover:bg-dt-sunken hover:text-dt-ink sm:h-9 sm:w-9"
            onClick={() => setPartySize((p) => Math.min(MAX_PARTY, barRemaining, p + 1))}
          >
            <Plus className="h-3.5 w-3.5" />
          </Button>
        </div>
        <Button
          onClick={bookBar}
          disabled={isPending}
          className={cn("h-11 px-6 text-[14px] font-semibold", ACCENT_CTA)}
        >
          Book {Math.min(partySize, barRemaining)} seat{Math.min(partySize, barRemaining) > 1 ? "s" : ""}
        </Button>
      </div>
    ) : undefined;

  const surface = (
    // Reserved so swapping between an empty state and the floor plan does not collapse the panel.
    <div className="min-h-[26rem]">
      {timeSlots.length === 0 ? (
        <div className="flex min-h-[26rem] items-center justify-center text-[15px] text-dt-ink-2">No service today.</div>
      ) : tables.length === 0 && !bar ? (
        <div className="flex min-h-[26rem] items-center justify-center text-[15px] text-dt-ink-2">
          No tables fit a party of {partySize}.
        </div>
      ) : (
        <RestaurantFloorPlan
          tables={floorTables}
          bar={floorBar}
          selectedTableId={selectedTableId}
          barSelected={barSelected}
          onSelectTable={pickTable}
          onSelectBar={pickBar}
        />
      )}
    </div>
  );

  return (
    <>
      <Stage
        primitive={{ label: "Book a table or a bar seat", specId: "AVAIL-03" }}
        title="Bella Cucina"
        ribbon={ribbon}
        tray={tray}
      >
        {surface}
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
