"use client";

import { CalendarClock, ArrowRight } from "lucide-react";
import { Button } from "./ui/button";
import { cn } from "@open-deltat/shared/utils";
import { ACCENT_GHOST } from "../lib/accent";
import type { AvailabilitySlot } from "../lib/schemas";
import { formatTime } from "@open-deltat/shared/time";

function dayLabel(ms: number): string {
  return new Date(ms).toLocaleDateString(undefined, { weekday: "long", month: "short", day: "numeric" });
}

// The shared empty-state for any "find a time" demo. It sits as a semi-transparent overlay ON TOP of
// the still-rendered empty day (the blank timeline shows through), and surfaces the soonest opening as
// an explicit, labelled button, never a silent date jump, so it's always clear the opening is a
// different day, not today. The parent must be position:relative.
export function NextAvailability({
  next,
  title,
  horizonDays,
  onJump,
}: {
  /** The first opening after the empty day in view. */
  next: AvailabilitySlot | null;
  /** Why there is nothing to show, e.g. "No shared time today." */
  title: string;
  horizonDays: number;
  onJump: (opening: AvailabilitySlot) => void;
}) {
  return (
    <div className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-3 rounded-2xl bg-dt-surface/70 px-6 text-center backdrop-blur-[3px]">
      <div className="text-[15px] font-medium text-dt-ink">{title}</div>

      <div role="status" aria-live="polite">
        {next ? (
          <Button
            onClick={() => onJump(next)}
            className={cn("h-11 gap-1.5 rounded-full px-5 text-[13px] font-medium", ACCENT_GHOST)}
          >
            <CalendarClock aria-hidden className="h-3.5 w-3.5 text-dt-accent" />
            Next opening
            <span className="font-normal tabular-nums text-dt-ink-3">
              · {dayLabel(next.start)}, {formatTime(next.start)}
            </span>
            <ArrowRight aria-hidden className="h-3.5 w-3.5" />
          </Button>
        ) : (
          <div className="text-xs text-dt-ink-3">Nothing open in the next {horizonDays} days.</div>
        )}
      </div>
    </div>
  );
}
