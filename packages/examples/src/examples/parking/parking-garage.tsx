"use client";

import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Loader2 } from "lucide-react";
import { Button } from "../../components/ui/button";
import { Stage } from "../../components/stage";
import { ACCENT_CTA } from "../../lib/accent";
import { BookingConfirmedModal, type BookingResult } from "../../components/booking-confirmed-modal";
import { ParkingControls, DURATIONS } from "./parking-controls";
import { ParkingGrid, type ZoneTile } from "./parking-grid";
import { toLocalDateString, formatTime } from "@open-deltat/shared/time";
import { formatError } from "../../lib/format-error";

import { bookSlot } from "../../actions/bookings";
import { useAddress, useAsked } from "../../hooks/use-address";
import { useView } from "../../hooks/use-view";
import { readSpots, type ParkingView } from "./read";

const USUAL_MINUTES = 120;

const QUARTER_MS = 15 * 60_000;

/** As the time field writes it. */
const clock = (at: Date) => [at.getHours(), at.getMinutes()].map((n) => String(n).padStart(2, "0")).join(":");
const nextQuarter = () => new Date(Math.ceil(Date.now() / QUARTER_MS) * QUARTER_MS);

export function ParkingGarage({ first }: { first: ParkingView }) {
  const [{ floors, open, bookings }, refresh] = useView(first, async (now) => ({
    ...now,
    ...(await readSpots(now.floors.flatMap((f) => f.zones.map((z) => z.id)))),
  }));
  const [isPending, startTransition] = useTransition();

  const asked = useAsked();
  const [date] = useState(toLocalDateString(new Date()));
  const [arrival, setArrival] = useState(() => {
    const at = asked.at === null ? null : new Date(asked.at);
    return at && toLocalDateString(at) === date ? { time: clock(at), isPicked: true } : { time: clock(nextQuarter()), isPicked: false };
  });
  const startTime = arrival.time;
  const [duration, setDuration] = useState(DURATIONS.find((d) => d.minutes === asked.minutes)?.minutes ?? USUAL_MINUTES);

  const [selectedId, setSelectedId] = useState(asked.on);
  const [result, setResult] = useState<BookingResult | null>(null);

  const [hour, minute] = startTime.split(":").map(Number);
  const start = new Date(`${date}T00:00:00`).setHours(hour, minute, 0, 0);
  const end = start + duration * 60_000;

  // The next hours are here already, so another time shows at once. Nothing here is live, so it is
  // also the moment to ask what others have booked since.
  function changeWindow(change: () => void) {
    change();
    setSelectedId(null);
    void refresh();
  }

  const grouped: { name: string; zones: ZoneTile[] }[] = floors.map((floor) => ({
    name: floor.name,
    zones: floor.zones.map((z) => ({
      ...z,
      floorName: floor.name,
      remaining: Math.max(0, z.capacity - (bookings[z.id] ?? []).filter((b) => b.start < end && b.end > start).length),
      // Closed = a blocking rule leaves no available time covering the requested window.
      closed: !(open[z.id] ?? []).some((s) => s.start <= start && s.end >= end),
    })),
  }));
  const zoneTiles = grouped.flatMap((f) => f.zones);

  const selected = zoneTiles.find((z) => z.id === selectedId) ?? null;
  // A zone has room for hundreds and nothing is held here yet, so the link may name it.
  useAddress({ at: arrival.isPicked && startTime !== "" ? start : null, minutes: duration === USUAL_MINUTES ? null : duration, on: selected?.id ?? null });
  const totalCapacity = zoneTiles.reduce((n, z) => n + z.capacity, 0);
  const totalRemaining = zoneTiles.reduce((n, z) => n + z.remaining, 0);
  const durLabel = DURATIONS.find((d) => d.minutes === duration)?.label ?? `${duration}m`;

  function book() {
    if (!selected) return;
    const label = `${selected.name} · ${durLabel}`;
    startTransition(async () => {
      try {
        const created = await bookSlot({ resourceId: selected.id, start, end, label });
        setResult({
          title: `1 spot · ${selected.name}`,
          subtitle: `${selected.floorName} · ${formatTime(start)} – ${formatTime(end)}`,
          bookings: [created],
          resources: [{ ...selected, bufferMinutes: 0 }],
        });
        setSelectedId(null);
        await refresh();
      } catch (err) {
        toast.error(formatError(err instanceof Error ? err.message : String(err)));
        await refresh();
      }
    });
  }

  const ribbon = (
    <ParkingControls
      startTime={startTime}
      onStartTimeChange={(time) => changeWindow(() => setArrival({ time, isPicked: true }))}
      duration={duration}
      onDurationChange={(minutes) => changeWindow(() => setDuration(minutes))}
      summary={`${totalRemaining.toLocaleString()} of ${totalCapacity.toLocaleString()} spots free for ${formatTime(start)} – ${formatTime(end)} across ${zoneTiles.length} zones`}
    />
  );

  const tray = selected ? (
    <div className="flex flex-wrap items-center gap-3">
      <div className="flex-1">
        <div className="text-sm font-semibold text-dt-ink">
          {selected.floorName} · {selected.name}
        </div>
        <div className="text-xs tabular-nums text-dt-ink-3">
          {selected.remaining.toLocaleString()} of {selected.capacity} free
          {selected.price > 0 && ` · $${selected.price}/hr`}
        </div>
      </div>
      <Button
        onClick={book}
        disabled={isPending || selected.remaining <= 0 || selected.closed}
        className={`h-11 px-6 text-[14px] font-semibold tabular-nums ${ACCENT_CTA}`}
      >
        Park here
        {selected.price > 0 && ` · $${(selected.price * (duration / 60)).toFixed(0)}`}
      </Button>
    </div>
  ) : undefined;

  return (
    <>
      <Stage
        primitive={{ label: "Grab a spot before the zone fills", specId: "AVAIL-05" }}
        title="Downtown Garage"
        ribbon={ribbon}
        tray={tray}
      >
        <ParkingGrid floors={grouped} selectedId={selectedId} onSelect={(id) => setSelectedId(id === selectedId ? null : id)} />

        <div className="mt-6 flex flex-wrap items-center justify-center gap-x-5 gap-y-1.5 text-[12px] text-dt-ink-3">
          <Legend color="bg-dt-accent" label="Plenty" />
          <Legend color="bg-dt-held" label="Filling" />
          <Legend color="bg-dt-ink" label="Nearly full" />
          <Legend color="bg-dt-taken" label="Full or closed" />
          <span>One zone is closed for maintenance tonight</span>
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

function Legend({ color, label }: { color: string; label: string }) {
  return (
    <span className="flex items-center gap-1.5">
      <span className={`h-2.5 w-2.5 rounded-full ${color}`} />
      {label}
    </span>
  );
}
