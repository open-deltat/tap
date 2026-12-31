"use client";

import { useMemo } from "react";
import { cn } from "@open-deltat/shared/utils";
import { formatTime } from "@open-deltat/shared/time";
import { useLiveChanges } from "../hooks/use-live-changes";
import { Ping } from "./ping";
import { Tip } from "./seat-map";

export interface Show {
  readonly start: number;
  readonly free: number;
  readonly total: number;
  /** The room in small: every seat, row by row, and whether it is free. Null where the room is too big for that. */
  readonly room: readonly (readonly boolean[])[] | null;
}

/**
 * The showtimes as pictures of how full they are: the room in small, or a bar. Bright is what can still
 * be had. `about` is what the visitor is looking at, so that looking at something else is no news.
 */
export function Shows({ about, shows, picked, onPick }: { about: string; shows: readonly Show[]; picked: number | null; onPick: (start: number) => void }) {
  const free = useMemo(() => new Map(shows.map((s) => [String(s.start), s.free])), [shows]);
  const changes = useLiveChanges(about, free);
  return (
    <div role="group" aria-label="Showtime" className="grid auto-cols-fr grid-flow-col gap-2">
      {shows.map((show) => {
        const isPicked = show.start === picked;
        const changedBy = changes.by.get(String(show.start)) ?? 0;
        const sentence = `${formatTime(show.start)}. ${show.free === 0 ? "Full" : `${show.free} of ${show.total} seats free`}.`;
        return (
          <button
            key={show.start}
            type="button"
            aria-pressed={isPicked}
            aria-label={sentence}
            onClick={() => onPick(show.start)}
            className={cn(
              "group relative flex min-h-20 flex-col items-center justify-center gap-x-6 gap-y-2 rounded-xl border px-3 py-3 outline-none transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-white sm:flex-row",
              isPicked ? "border-white bg-white/20" : "border-white/20 hover:bg-white/10"
            )}
          >
            <Ping key={changedBy === 0 ? "still" : changes.id} changedBy={changedBy} />
            <span className={cn("text-[1.5rem] font-bold leading-none tracking-[-0.03em] tabular-nums", show.free === 0 ? "text-white/55" : "text-white")}>{formatTime(show.start)}</span>
            {show.room ? <Room room={show.room} /> : <Meter share={show.total === 0 ? 0 : show.free / show.total} />}
            <Tip>{sentence}</Tip>
          </button>
        );
      })}
    </div>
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
    <span aria-hidden className="block h-2 w-28 overflow-hidden rounded-full bg-white/20">
      <span className="block h-full rounded-full bg-[#6ee7b7] transition-[width] duration-500 ease-dt motion-reduce:transition-none" style={{ width: `${share * 100}%` }} />
    </span>
  );
}
