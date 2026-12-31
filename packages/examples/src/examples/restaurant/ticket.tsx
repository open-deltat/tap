"use client";

import { Loader2 } from "lucide-react";
import { formatTime } from "@open-deltat/shared/time";
import { cn } from "@open-deltat/shared/utils";
import { HeldForYou } from "../../components/held-for-you";
import { Button } from "../../components/ui/button";
import type { HeldFor } from "../../hooks/use-hold";
import { ACCENT_CTA } from "../../lib/accent";
import { isOnlyHeld, type Place, type Seating } from "./seatings";

interface TicketProps {
  /** Null: the restaurant is closed, or the day is over. */
  seating: Seating | null;
  /** Null: there is no room for this many at this time. */
  place: Place | null;
  guests: number;
  /** Null: the visitor picked nothing. `held` is null until Δt has confirmed it. */
  hold: { readonly held: HeldFor | null } | null;
  /** Somebody else got the last table in the moment in which the visitor picked it. */
  isLost: boolean;
  /** The closest times with room, or else the closest days. */
  instead: { readonly kind: "times" | "days"; readonly starts: readonly number[] };
  isPending: boolean;
  onPickInstead: (start: number) => void;
  onReserve: () => void;
}

/** Only what guests do not expect: anybody else gets a table of their own. */
function whereOf(place: Place): string | null {
  if (place.kind === "bar") return "At the bar";
  return place.tables.length > 1 ? `At ${place.tables.length} tables` : null;
}

/** The answer: there is a table, or there is not, and then when there is one. */
export function Ticket({ seating, place, guests, hold, isLost, instead, isPending, onPickInstead, onReserve }: TicketProps) {
  const where = place && whereOf(place);
  return (
    <section aria-label="Your table" className="overflow-hidden rounded-xl border border-dt-line-strong bg-dt-surface shadow-dt-float">
      <div className="flex flex-col gap-5 p-5 sm:min-h-36 sm:flex-row sm:items-center sm:justify-between sm:gap-8 sm:px-8">
        {seating && (
          <div>
            <p className="text-[15px] text-dt-ink-2">{new Date(seating.start).toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" })}</p>
            <p className="mt-1.5 flex flex-wrap items-baseline gap-x-3 gap-y-1 tabular-nums">
              <span className={cn("text-[2.5rem] font-bold leading-none tracking-[-0.04em] sm:text-[3rem]", !place && "text-dt-ink-3")}>{formatTime(seating.start)}</span>
              {place && <span className="text-[15px] text-dt-ink-2">until {formatTime(seating.end)}</span>}
            </p>
            {where && <p className="mt-2 text-[15px] font-semibold">{where}</p>}
          </div>
        )}
        {place ? (
          <Button onClick={onReserve} disabled={isPending} className={cn("h-14 w-full px-10 text-[17px] font-semibold sm:w-auto", ACCENT_CTA)}>
            {isPending && <Loader2 aria-hidden className="size-4 animate-spin" />}
            Reserve for {guests}
          </Button>
        ) : (
          <div className="sm:text-right">
            <p role="status" className="text-[15px] font-semibold">
              {isLost ? "Somebody was faster." : seating && isOnlyHeld(seating, guests) ? "Somebody is booking the last table." : `No room for ${guests}${instead.kind === "times" ? " then" : " on this day"}.`}
            </p>
            {instead.starts.length > 0 && (
              <div className="mt-3 flex gap-2 sm:justify-end">
                {instead.starts.map((start) => (
                  <Button key={start} onClick={() => onPickInstead(start)} className={cn("h-12 flex-1 px-6 text-[15px] font-semibold tabular-nums sm:flex-none", ACCENT_CTA)}>
                    {instead.kind === "times" ? formatTime(start) : new Date(start).toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" })}
                  </Button>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
      {/* Below the button, which would otherwise move away from under the finger. */}
      {hold && <HeldForYou held={hold.held} className="px-5 py-3 sm:px-8" />}
    </section>
  );
}
