"use client";

import { useMemo, useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "../../components/ui/button";
import { Stage } from "../../components/stage";
import { ACCENT_CTA } from "../../lib/accent";
import { WeekHoursEditor } from "../../components/week-hours-editor";
import { cn } from "@open-deltat/shared/utils";
import { LabeledTimeline, type TimelineRow, type TimelineBox } from "../../components/labeled-timeline";
import { BookingConfirmedModal, type BookingResult } from "../../components/booking-confirmed-modal";
import type { Booking, AvailabilitySlot } from "../../lib/schemas";
import { formatTime } from "@open-deltat/shared/time";
import { formatError } from "../../lib/format-error";
import { within } from "../../lib/today";

import {
  DOW_LABEL,
  rulesToWeek,
  shortHour,
  weekProblem,
  type WeekHours,
} from "./schedule";
import { readDays, type BuilderView } from "./read";
import { saveBuilderWeek } from "./seed";
import { BUFFER_MINUTES, DAYS_SHOWN, NAME } from "./structure";
import { batchBookSlots } from "../../actions/bookings";
import { Connected, type FirstView } from "../../components/connected";
import { useView } from "../../hooks/use-view";
import { useWebSocket } from "../../hooks/use-websocket";

const HOUR_MS = 3_600_000;

interface DayResult {
  dow: number;
  dayMidnight: number;
  free: AvailabilitySlot[];
  booked: Booking[];
}


// Re-exported so app code can name the weekly-hours shape without reaching into an internal path.
export type { WeekHours, TimeRange } from "./schedule";

/** The next days, each with what is open and what is booked on it. */
function stripOf({ free, booked }: BuilderView): DayResult[] {
  // True local midnights per day (not fixed 24h steps) so the strip stays correct across a DST
  // change, since the rules themselves are built from local wall-clock times.
  const midnightAt = (i: number) => {
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    d.setDate(d.getDate() + i);
    return d.getTime();
  };
  const open = within(free, { start: midnightAt(0), end: midnightAt(DAYS_SHOWN) });
  return Array.from({ length: DAYS_SHOWN }, (_, i) => {
    const dayMidnight = midnightAt(i);
    const dayEnd = midnightAt(i + 1);
    return {
      dow: new Date(dayMidnight).getDay(),
      dayMidnight,
      free: open.filter((s) => s.start < dayEnd && s.end > dayMidnight),
      booked: booked.filter((b) => b.start < dayEnd && b.end > dayMidnight),
    };
  });
}

export default function BuilderExample({ first }: { first: FirstView<BuilderView> }) {
  return <Connected first={first}>{(view) => <Builder first={view} />}</Connected>;
}

function Builder({ first }: { first: BuilderView }) {
  const [view, refresh] = useView(first, (now) => readDays(now.id));
  const resourceId = view.id;
  const strip = useMemo(() => stripOf(view), [view]);
  const ruleCount = view.rules.filter((r) => !r.blocking).length;
  // The saved schedule, so the editor mirrors what deltat actually stores.
  const [week, setWeek] = useState<WeekHours>(() => rulesToWeek(first.rules));
  const [saving, startSaving] = useTransition();
  const [result, setResult] = useState<BookingResult | null>(null);

  useWebSocket({ type: "subscribe", resourceId, onChange: () => void refresh() });

  function save() {
    const problem = weekProblem(week);
    if (problem !== null) {
      toast.error(problem);
      return;
    }
    startSaving(async () => {
      try {
        const n = await saveBuilderWeek(week);
        toast.success(`Saved ${n} rules for the next 4 weeks`);
        await refresh();
      } catch (err) {
        toast.error(formatError(err instanceof Error ? err.message : String(err)));
      }
    });
  }

  function bookFirstOpenHour() {
    const day = strip.find((d) => d.free.length > 0);
    if (!day) {
      toast.error("No open time to book. Set some hours and save first.");
      return;
    }
    const slot = day.free[0];
    const start = slot.start;
    const end = Math.min(start + HOUR_MS, slot.end);
    startSaving(async () => {
      try {
        const created = await batchBookSlots([{ resourceId, start, end, label: "Bob" }]);
        setResult({
          title: "Booked",
          subtitle: `${formatTime(start)} to ${formatTime(end)}`,
          bookings: created,
          resources: [{ id: resourceId, name: NAME, capacity: 1, bufferMinutes: BUFFER_MINUTES }],
        });
        await refresh();
      } catch (err) {
        toast.error(formatError(err instanceof Error ? err.message : String(err)));
      }
    });
  }

  const stripRows: TimelineRow[] = strip.map((d) => {
    const boxes: TimelineBox[] = [
      ...d.free.map(
        (s): TimelineBox => ({
          start: s.start - d.dayMidnight,
          end: s.end - d.dayMidnight,
          color: "emerald",
          text: "Availability",
        })
      ),
      ...d.booked.map(
        (b): TimelineBox => ({
          start: b.start - d.dayMidnight,
          end: b.end - d.dayMidnight,
          color: "rose",
          text: b.label ?? "Booked",
        })
      ),
    ];
    return { label: DOW_LABEL[d.dow], boxes };
  });

  // Auto-fit the axis to the hours actually used this week (first availability to last), padded to
  // whole hours, plus an hour ruler, so the strip zooms to the data instead of always showing 0-24h.
  const HOUR = 3_600_000;
  const allBoxes = stripRows.flatMap((r) => r.boxes);
  const lo = allBoxes.length ? Math.floor(Math.min(...allBoxes.map((b) => b.start)) / HOUR) * HOUR : 8 * HOUR;
  const hi = allBoxes.length ? Math.ceil(Math.max(...allBoxes.map((b) => b.end)) / HOUR) * HOUR : 18 * HOUR;
  const tickStep = Math.max(HOUR, Math.ceil((hi - lo) / 6 / HOUR) * HOUR);
  const ticks: { value: number; label: string }[] = [];
  for (let t = lo; t <= hi; t += tickStep) ticks.push({ value: t, label: shortHour(t) });

  const tray = (
    <div className="flex flex-wrap items-center gap-2.5">
      <div className="min-w-0 flex-1">
        <div className="text-sm font-medium text-dt-ink">Weekly availability</div>
        <div className="text-xs tabular-nums text-dt-ink-3">
          {ruleCount} time blocks in Δt · for the next 4 weeks
        </div>
      </div>
      <Button
        variant="outline"
        onClick={bookFirstOpenHour}
        disabled={saving}
        className="h-11 rounded-full border-dt-line-strong bg-dt-surface px-4 text-sm text-dt-ink transition-[transform,background-color] duration-150 hover:bg-dt-sunken active:scale-[0.97]"
      >
        Book first open hour
      </Button>
      <Button
        onClick={save}
        disabled={saving}
        className={cn("h-11 px-6 text-sm font-semibold", ACCENT_CTA)}
      >
        {saving ? "Saving…" : "Save schedule"}
      </Button>
    </div>
  );

  return (
    <>
      <Stage
        primitive={{ label: "Set weekly hours, get real time", specId: "EDGE-03" }}
        title="Build a weekly schedule"
        tray={tray}
      >
        {/* One column: what Δt stores on top (the picture), the weekly hours that make it below. */}
        <div className="flex flex-col gap-8">
          <div>
            <div className="mb-3 text-[13px] font-medium text-dt-ink-2">The next days, as Δt stores them</div>
            <LabeledTimeline axisStart={lo} axisEnd={hi} labelWidth={40} rows={stripRows} ticks={ticks} />
          </div>

          <div>
            <div className="mb-3 text-[13px] font-medium text-dt-ink-2">Weekly hours</div>
            <WeekHoursEditor week={week} onChange={setWeek} />
          </div>
        </div>
      </Stage>

      <BookingConfirmedModal result={result} onClose={() => setResult(null)} onBookAnother={() => setResult(null)} />
    </>
  );
}

