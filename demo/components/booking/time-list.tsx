"use client";

import { useState } from "react";
import { cn } from "@/lib/utils";
import { byHour, MANY_TIMES, type Slot } from "./slots";

/** The free times of one day. A day with many of them is picked in two steps, the hour and then the time. */
export function TimeList({
  slots,
  timezone,
  locale,
  disabled,
  asks,
  onPick,
}: {
  slots: readonly Slot[];
  timezone: string;
  locale: string;
  disabled: boolean;
  /** Whether a time has to be asked for, on a calendar where others book at once. */
  asks: (slot: Slot) => boolean;
  onPick: (slot: Slot) => void;
}) {
  const [wanted, setWanted] = useState<string | null>(null);
  const hour = new Intl.DateTimeFormat(locale, { hour: "2-digit", timeZone: timezone });
  const time = new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit", timeZone: timezone });
  const hours = slots.length > MANY_TIMES ? byHour(slots, (ms) => hour.format(ms)) : null;
  // The hour that was picked can be gone after a refresh, booked by somebody else.
  const chosen = hours?.find((h) => h.hour === wanted) ?? hours?.[0];

  return (
    <div className="flex flex-col gap-4">
      {hours ? (
        <div role="group" aria-label="Hour" className="grid grid-cols-4 gap-1.5 sm:grid-cols-6">
          {hours.map((h) => (
            <button
              key={h.hour}
              type="button"
              aria-pressed={h === chosen}
              disabled={disabled}
              onClick={() => setWanted(h.hour)}
              className={cn(
                "min-h-11 rounded-md px-1 text-sm font-medium tabular-nums outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:opacity-50 motion-reduce:transition-none sm:min-h-9",
                h === chosen ? "bg-dt-ink text-dt-on-ink" : "bg-dt-sunken text-dt-ink hover:bg-dt-line-strong"
              )}
            >
              {h.hour}
            </button>
          ))}
        </div>
      ) : null}
      <div role="group" aria-label="Time" className="grid max-h-96 grid-cols-2 gap-2 overflow-y-auto pr-1 sm:grid-cols-3">
        {(chosen?.slots ?? slots).map((s) => (
          <button
            key={s.start}
            type="button"
            onClick={() => onPick(s)}
            disabled={disabled}
            className="hover:border-primary/40 hover:bg-accent min-h-11 rounded-md border px-3 py-2 text-sm font-medium tabular-nums transition-colors disabled:opacity-50 sm:min-h-9"
          >
            {time.format(s.start)}
            {asks(s) ? <span className="font-normal text-dt-ink-2"> · ask</span> : null}
          </button>
        ))}
      </div>
    </div>
  );
}
