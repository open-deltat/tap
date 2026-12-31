"use client";

import { useId, useMemo } from "react";
import { formatTime } from "@open-deltat/shared/time";
import { cn } from "@open-deltat/shared/utils";
import { FadingRow } from "../../components/fading-row";
import { useLiveChanges } from "../../hooks/use-live-changes";
import { fitting, hasRoom, type Seating } from "./seatings";

/** 0 is an empty room and 1 a full one, which stays a little below the top. */
const heightOf = (taken: number) => 96 - taken * 84;

/** An empty column before the first time and after the last, where the row fades out. */
const ENDS = 1;

/** The day as one line through the middle of every column, in columns of one unit, from edge to edge. */
function waveOf(seatings: readonly Seating[], scale = 1): string {
  const points = seatings.map((s, i) => [ENDS + i + 0.5, heightOf(s.taken * scale)] as const);
  const [first, last] = [points[0], points.at(-1)];
  if (!first || !last) return "";
  const bends = points.slice(1).map(([x, y], i) => `C${x - 0.5} ${points[i][1]} ${x - 0.5} ${y} ${x} ${y}`);
  return [`M0 ${first[1]}L${first[0]} ${first[1]}`, ...bends, `L${seatings.length + 2 * ENDS} ${last[1]}`].join("");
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

/** One dot for each table, and no more than say "plenty". */
const MOST_DOTS = 4;

/** How full the day is, as a wave. A time is picked on it: bright with a dot for each free table, faded without one. */
export function Evening({ seatings, guests, now, pickedStart, onPick }: { seatings: readonly Seating[]; guests: number; now: number; pickedStart: number | null; onPick: (start: number) => void }) {
  const id = useId();
  const freeAt = useMemo(() => new Map(seatings.map((s) => [String(s.start), fitting(s, guests).length])), [seatings, guests]);
  const changes = useLiveChanges(`${seatings[0]?.start} ${guests}`, freeAt);

  const columns = seatings.length + 2 * ENDS;
  const line = waveOf(seatings);
  const area = (d: string) => `${d}V100H0Z`;
  return (
    <FadingRow label="Time" picked={String(pickedStart)} className="overflow-x-auto overflow-y-hidden">
      <div className="relative grid w-max min-w-full auto-cols-[minmax(3.5rem,1fr)] grid-flow-col">
        <svg aria-hidden viewBox={`0 0 ${columns} 100`} preserveAspectRatio="none" className="pointer-events-none absolute inset-x-0 top-0 h-28 w-full">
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
        <span aria-hidden />
        {seatings.map((s) => {
          const tables = fitting(s, guests).length;
          const isOpen = hasRoom(s, guests);
          const isOver = s.start <= now;
          const isPicked = s.start === pickedStart;
          const says = isOver ? "over" : !isOpen ? "full" : tables === 0 ? (s.stools >= guests ? "free at the bar" : "free at several tables") : `${tables} ${tables === 1 ? "table" : "tables"} free`;
          return (
            <button
              key={s.start}
              type="button"
              disabled={isOver}
              aria-pressed={isPicked}
              aria-label={`${formatTime(s.start)}, ${says}`}
              title={isOver ? undefined : says}
              onClick={() => onPick(s.start)}
              className={cn(
                "relative flex flex-col items-center gap-1 rounded-lg pb-2.5 pt-28 tabular-nums outline-none transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-white",
                isPicked ? "bg-white/15" : "enabled:hover:bg-white/8"
              )}
            >
              {isPicked && (
                <span aria-hidden className="absolute left-1/2 size-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white bg-[#047857]" style={{ top: `${heightOf(s.taken) * 0.07}rem` }} />
              )}
              <span className={cn("text-[15px] leading-5", isPicked ? "font-bold text-white" : isOver ? "text-white/30" : isOpen ? "font-medium text-white" : "text-white/60")}>{shortTime(s.start)}</span>
              <span key={changes.by.has(String(s.start)) ? changes.id : "still"} aria-hidden className={cn("flex h-1.5 gap-1", changes.by.has(String(s.start)) && "dt-tick")}>
                {!isOver && isOpen && Array.from({ length: Math.min(MOST_DOTS, Math.max(1, tables)) }, (_, i) => <span key={i} className="size-1.5 rounded-full bg-[#6ee7b7]" />)}
              </span>
            </button>
          );
        })}
        <span aria-hidden />
      </div>
    </FadingRow>
  );
}
