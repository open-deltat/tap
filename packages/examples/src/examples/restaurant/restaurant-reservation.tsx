"use client";

import { useState, useEffect, useCallback, useMemo, useTransition } from "react";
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
import { askedOrFirst } from "../../lib/asked-time";
import { formatError } from "../../lib/format-error";
import { within } from "../../lib/today";

import { readService, type RestaurantView } from "./read";
import { batchBookSlots } from "../../actions/bookings";
import { useView } from "../../hooks/use-view";
import { useWebSocket } from "../../hooks/use-websocket";

const MAX_PARTY = 8;

const dayOf = (date: string) => dayBounds(new Date(`${date}T00:00:00`));

export function RestaurantReservation({ first }: { first: RestaurantView }) {
  const { asked } = first;
  const [partySize, setPartySize] = useState(2);
  const [firstDate] = useState(() => toLocalDateString(new Date(asked?.at ?? Date.now())));
  // The day picked. Until its service is here, the page keeps showing the day before it.
  const [pickedDate, setPickedDate] = useState(firstDate);
  const [view, refresh] = useView<RestaurantView & { date?: string }>(first, async (now) => {
    const { dayStart, dayEnd } = dayOf(pickedDate);
    const tableIds = now.tables.map((t) => t.id);
    return { ...now, date: pickedDate, service: await readService(now.id, tableIds, now.bar?.id ?? null, { start: dayStart, end: dayEnd }) };
  });
  const { id: restaurantId, tables: allTables, bar, service, date = firstDate } = view;
  useEffect(() => {
    if (pickedDate !== date) void refresh();
  }, [pickedDate, date, refresh]);
  const [isPending, startTransition] = useTransition();

  const tables = useMemo(
    () => allTables.filter((t) => t.maxGuests >= partySize).sort((a, b) => a.maxGuests - b.maxGuests),
    [allTables, partySize]
  );

  // The restaurant's open hours for the chosen day → discrete 90-min slots.
  const timeSlots = useMemo(() => {
    const { dayStart, dayEnd } = dayOf(date);
    return restaurantTimeSlots(within(service.hours, { start: dayStart, end: dayEnd }));
  }, [service.hours, date]);
  const [pickedStart, setPickedStart] = useState<number | null>(null);
  const slot = timeSlots.find((s) => s.start === pickedStart) ?? askedOrFirst(timeSlots, asked);

  const barTaken = slot ? service.barBookings.filter((b) => b.start < slot.end && b.end > slot.start).length : 0;
  const barRemaining = bar && slot ? Math.max(0, bar.capacity - barTaken) : 0;

  const [selectedTableId, setSelectedTableId] = useState<string | null>(null);
  const [barSelected, setBarSelected] = useState(false);
  const [result, setResult] = useState<BookingResult | null>(null);

  // A bubbled BookingConfirmed/Cancelled (yours or another client's) re-derives free tables
  // and bar remaining for the current slot.
  const onWsEvent = useCallback(() => {
    if (!isPending) void refresh();
  }, [isPending, refresh]);
  useWebSocket({ type: "subscribe", resourceId: restaurantId, onChange: onWsEvent });

  function clearPick() {
    setSelectedTableId(null);
    setBarSelected(false);
  }

  function shiftDay(delta: number) {
    const d = new Date(`${pickedDate}T00:00:00`);
    d.setDate(d.getDate() + delta);
    setPickedDate(toLocalDateString(d));
    clearPick();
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
          resources: [selectedTable],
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
          resources: [bar],
        });
        setBarSelected(false);
        await refresh();
      } catch (err) {
        toast.error(formatError(err instanceof Error ? err.message : String(err)));
      }
    });
  }

  // A table closed by the blocking rule for tonight's service shows unavailable.
  const floorTables: FloorTable[] = tables.map((t) => ({
    ...t,
    available: slot !== null && (service.tables[t.id] ?? []).some((s) => s.start <= slot.start && s.end >= slot.end),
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
              onClick={() => {
                setPartySize(n);
                clearPick();
              }}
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
        onSelect={(start) => {
          setPickedStart(start);
          clearPick();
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
