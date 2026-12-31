"use client";

import { useMemo } from "react";
import { cn } from "@open-deltat/shared/utils";
import { formatTime } from "@open-deltat/shared/time";
import { useLiveChanges } from "../hooks/use-live-changes";
import { FadingRow } from "./fading-row";
import { Ping } from "./ping";

export interface Show {
  readonly start: number;
  readonly free: number;
  readonly total: number;
  /** It has begun, and cannot be booked any more. */
  readonly isOver: boolean;
  /** The room in small: every seat, row by row, and whether it is free. Null where the room is too big for that. */
  readonly room: readonly (readonly boolean[])[] | null;
}

/**
 * The showtimes as pictures of how full they are: the room in small, or a bar. Bright is what can still
 * be had, and one without room fades. `about` is what the visitor is looking at, so that looking at
 * something else is no news.
 */
export function Shows({ about, shows, picked, onPick }: { about: string; shows: readonly Show[]; picked: number | null; onPick: (start: number) => void }) {
  const free = useMemo(() => new Map(shows.map((s) => [String(s.start), s.free])), [shows]);
  const changes = useLiveChanges(about, free);
  return (
    <FadingRow label="Showtime" picked={String(picked)} className="overflow-x-auto overflow-y-hidden">
      <div className="flex w-max min-w-full justify-center gap-2 px-16 py-1">
        {shows.map((show) => {
          const isPicked = show.start === picked;
          const changedBy = changes.by.get(String(show.start)) ?? 0;
          const hasRoom = !show.isOver && show.free > 0;
          const says = show.isOver ? "Over" : show.free === 0 ? "Full" : `${show.free} of ${show.total} seats free`;
          const sentence = `${formatTime(show.start)}. ${says}.`;
          return (
            <button
              key={show.start}
              type="button"
              disabled={show.isOver}
              aria-pressed={isPicked}
              aria-label={sentence}
              // The browser's own, which a row that scrolls cannot cut off.
              title={sentence}
              onClick={() => onPick(show.start)}
              className={cn(
                "relative flex min-h-20 min-w-[7.5rem] flex-1 flex-col sm:min-w-52 items-center justify-center gap-x-6 gap-y-2 rounded-xl border px-3 py-3 outline-none transition-[background-color,opacity] duration-150 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-white sm:max-w-80 sm:flex-row",
                isPicked ? "border-white bg-white/20" : "border-white/25 enabled:hover:bg-white/10",
                !hasRoom && (isPicked ? "opacity-65" : "opacity-35")
              )}
            >
              <Ping key={changedBy === 0 ? "still" : changes.id} changedBy={changedBy} />
              <span className="text-[1.5rem] font-bold leading-none tracking-[-0.03em] text-white tabular-nums">{formatTime(show.start)}</span>
              {show.room ? <Room room={show.room} /> : <Meter share={show.total === 0 ? 0 : show.free / show.total} />}
            </button>
          );
        })}
      </div>
    </FadingRow>
  );
}

function Room({ room }: { room: readonly (readonly boolean[])[] }) {
  return (
    <span aria-hidden className="flex flex-col items-center gap-[3px]">
      {room.map((row, ri) => (
        <span key={ri} className="flex gap-[3px]">
          {row.map((isFree, ci) => (
            <span
              key={ci}
              className={cn("size-[7px] rounded-b-[1px] rounded-t-[3px] transition-colors duration-300", isFree ? "bg-[#6ee7b7]" : "bg-white/20", ci === row.length / 2 && "ml-1")}
            />
          ))}
        </span>
      ))}
    </span>
  );
}

function Meter({ share }: { share: number }) {
  return (
    <span aria-hidden className="block h-2 w-20 overflow-hidden rounded-full bg-white/20 sm:w-28">
      <span className="block h-full rounded-full bg-[#6ee7b7] transition-[width] duration-500 ease-dt motion-reduce:transition-none" style={{ width: `${share * 100}%` }} />
    </span>
  );
}
