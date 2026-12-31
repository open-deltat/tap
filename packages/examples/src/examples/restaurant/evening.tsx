"use client";

import { useEffect, useId, useMemo, useRef } from "react";
import { formatTime } from "@open-deltat/shared/time";
import { cn } from "@open-deltat/shared/utils";
import { useLiveChanges } from "../../hooks/use-live-changes";
import { fitting, type Seating } from "./seatings";

/** 0 is an empty room and 1 a full one, which stays a little below the top. */
const heightOf = (taken: number) => 96 - taken * 84;

/** The day as one line through the middle of every column, in columns of one unit. */
function waveOf(seatings: readonly Seating[], scale = 1): string {
  const points = seatings.map((s, i) => [i + 0.5, heightOf(s.taken * scale)] as const);
  const [first, last] = [points[0], points.at(-1)];
  if (!first || !last) return "";
  const bends = points.slice(1).map(([x, y], i) => `C${x - 0.5} ${points[i][1]} ${x - 0.5} ${y} ${x} ${y}`);
  return [`M0 ${first[1]}L${first[0]} ${first[1]}`, ...bends, `L${seatings.length} ${last[1]}`].join("");
}

const clock = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
/** Without am and pm, which would not fit twenty times in a row. The full time is in the label and on the ticket. */
const shortTime = (ms: number) =>
  clock
    .formatToParts(ms)
    .filter((p) => p.type !== "dayPeriod")
    .map((p) => p.value)
    .join("")
    .trim();

/** How full the day is, as a wave. A time is picked on it. */
export function Evening({ seatings, guests, now, pickedStart, onPick }: { seatings: readonly Seating[]; guests: number; now: number; pickedStart: number | null; onPick: (start: number) => void }) {
  const id = useId();
  const row = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const box = row.current;
    const button = box?.querySelector<HTMLElement>("[aria-pressed=true]");
    if (box && button) box.scrollTo({ left: button.offsetLeft - (box.clientWidth - button.offsetWidth) / 2 });
  }, [pickedStart]);

  const freeAt = useMemo(() => new Map(seatings.map((s) => [String(s.start), fitting(s, guests).length])), [seatings, guests]);
  const changes = useLiveChanges(`${seatings[0]?.start} ${guests}`, freeAt);

  const line = waveOf(seatings);
  const area = (d: string) => `${d}V100H0Z`;
  return (
    <div ref={row} role="group" aria-label="Time" className="relative -mx-5 overflow-x-auto px-5 [scrollbar-width:none] sm:-mx-8 sm:px-8">
      <div className="relative grid min-w-full auto-cols-[minmax(3.5rem,1fr)] grid-flow-col" style={{ width: "max-content" }}>
        <svg aria-hidden viewBox={`0 0 ${seatings.length} 100`} preserveAspectRatio="none" className="pointer-events-none absolute inset-x-0 top-0 h-28 w-full">
          <defs>
            <linearGradient id={`${id}line`}>
              <stop offset="0" stopColor="#7dd3fc" />
              <stop offset="0.55" stopColor="#5eead4" />
              <stop offset="1" stopColor="#a7f3d0" />
            </linearGradient>
            <linearGradient id={`${id}fill`} x2="0" y2="1">
              <stop offset="0" stopColor="#5eead4" stopOpacity="0.5" />
              <stop offset="1" stopColor="#5eead4" stopOpacity="0" />
            </linearGradient>
          </defs>
          {[1, 0.72, 0.44].map((scale) => (
            <path key={scale} d={area(waveOf(seatings, scale))} fill={`url(#${id}fill)`} className="transition-[d] duration-500 ease-dt motion-reduce:transition-none" />
          ))}
          <path d={line} fill="none" stroke={`url(#${id}line)`} strokeWidth="2.5" vectorEffect="non-scaling-stroke" className="transition-[d] duration-500 ease-dt motion-reduce:transition-none" />
        </svg>
        {seatings.map((s) => {
          const free = fitting(s, guests).length;
          const isOver = s.start <= now;
          const isPicked = s.start === pickedStart;
          return (
            <button
              key={s.start}
              type="button"
              disabled={isOver}
              aria-pressed={isPicked}
              aria-label={`${formatTime(s.start)}, ${isOver ? "over" : free === 0 ? "full" : `${free} free`}`}
              onClick={() => onPick(s.start)}
              className={cn(
                "group relative flex flex-col items-center rounded-lg pb-2 pt-28 tabular-nums outline-none transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-white",
                isPicked ? "bg-white/15" : "enabled:hover:bg-white/8"
              )}
            >
              {isPicked && (
                <span aria-hidden className="absolute left-1/2 size-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white bg-[#047857]" style={{ top: `${heightOf(s.taken) * 0.07}rem` }} />
              )}
              <span className={cn("text-[14px] leading-5", isPicked ? "font-semibold text-white" : isOver ? "text-white/45" : free === 0 ? "text-white/80 line-through decoration-white/50" : "text-white")}>{shortTime(s.start)}</span>
              <span
                key={changes.by.has(String(s.start)) ? changes.id : "still"}
                className={cn("h-4 text-[12px] leading-4", changes.by.has(String(s.start)) && "dt-tick", isPicked ? "text-white" : free === 0 ? "text-white/80" : "text-[#a7f3d0]")}
              >
                {isOver ? "" : free === 0 ? "Full" : `${free} free`}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
