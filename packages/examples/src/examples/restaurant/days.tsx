"use client";

import { ChevronLeft, ChevronRight } from "lucide-react";
import { cn } from "@open-deltat/shared/utils";
import { FadingRow } from "../../components/fading-row";

export interface Day {
  /** Midnight there. */
  readonly start: number;
  /** From 0 to 1. */
  readonly busy: number;
  /** Whether as many guests as the visitor brings still fit in at some time. */
  readonly hasRoom: boolean;
}

/** The nights people go out. One tint holds the three together and apart from the week. */
const WEEKEND: Record<number, string> = { 5: "rounded-l-xl bg-white/10", 6: "bg-white/10", 0: "rounded-r-xl bg-white/10" };

/** The days that can be picked. Each fills up like a glass, as full as the restaurant is. */
export function Days({ days, picked, guests, onPick }: { days: readonly Day[]; picked: number; guests: number; onPick: (start: number) => void }) {
  const at = days.findIndex((d) => d.start === picked);
  const step = (by: -1 | 1) => {
    const day = days[at + by];
    const Icon = by < 0 ? ChevronLeft : ChevronRight;
    return (
      <button
        type="button"
        aria-label={by < 0 ? "Day before" : "Next day"}
        disabled={!day}
        onClick={() => day && onPick(day.start)}
        className={cn(
          "absolute top-1/2 z-10 flex size-11 -translate-y-1/2 items-center justify-center rounded-full border border-white/30 bg-[#0a2540]/70 text-white outline-none transition-[background-color,opacity] duration-150 enabled:hover:bg-[#0a2540] focus-visible:ring-2 focus-visible:ring-white disabled:opacity-30",
          by < 0 ? "left-1.5" : "right-1.5"
        )}
      >
        <Icon aria-hidden className="size-5" />
      </button>
    );
  };
  return (
    <div className="relative">
      {step(-1)}
      {/* It is gone before it reaches the arrows. */}
      <FadingRow label="Day" picked={String(picked)} className="overflow-hidden [mask-image:linear-gradient(to_right,transparent_3.25rem,#000_5rem,#000_calc(100%-5rem),transparent_calc(100%-3.25rem))]">
        <div className="flex w-max min-w-full px-20 py-1">
          {days.map(({ start, busy, hasRoom }) => {
            const day = new Date(start);
            const isPicked = start === picked;
            const percent = Math.round(busy * 100);
            const name = day.toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" });
            return (
              <div key={start} className={cn("min-w-16 flex-1 p-1 sm:min-w-[5.25rem]", WEEKEND[day.getDay()])}>
                <button
                  type="button"
                  aria-pressed={isPicked}
                  aria-label={`${name}, ${hasRoom ? `${percent} percent full` : `no room for ${guests}`}`}
                  title={hasRoom ? `${percent}% full` : `No room for ${guests}`}
                  onClick={() => onPick(start)}
                  className={cn(
                    "relative flex h-16 w-full flex-col items-center justify-center overflow-hidden rounded-lg outline-none transition-[background-color,opacity] duration-200 focus-visible:ring-2 focus-visible:ring-white",
                    isPicked ? "bg-white text-[#0a2540]" : "text-white hover:bg-white/12",
                    !hasRoom && (isPicked ? "opacity-65" : "opacity-35")
                  )}
                >
                  <span
                    aria-hidden
                    style={{ transform: `scaleY(${busy})` }}
                    className={cn("absolute inset-0 origin-bottom transition-transform duration-500 ease-dt motion-reduce:transition-none", isPicked ? "bg-[#5eead4]/70" : "bg-[#5eead4]/25")}
                  />
                  <span className={cn("relative text-[13px] leading-4", isPicked ? "font-medium" : "text-white/90")}>{day.toLocaleDateString(undefined, { weekday: "short" })}</span>
                  <span className="relative text-[19px] font-semibold leading-7 tabular-nums">{day.getDate()}</span>
                </button>
              </div>
            );
          })}
        </div>
      </FadingRow>
      {step(1)}
    </div>
  );
}
