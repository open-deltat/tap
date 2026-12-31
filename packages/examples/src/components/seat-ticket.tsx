"use client";

import { Loader2 } from "lucide-react";
import { formatTime } from "@open-deltat/shared/time";
import { cn } from "@open-deltat/shared/utils";
import type { HeldFor } from "../hooks/use-hold";
import { ACCENT_CTA } from "../lib/accent";
import { HeldForYou } from "./held-for-you";
import { Button } from "./ui/button";

export interface TicketProps {
  slot: { start: number; end: number } | null;
  /** The names of the seats held for the visitor. */
  seats: readonly string[];
  /** Null until Δt has confirmed a hold. */
  held: HeldFor | null;
  total: number;
  /** Nothing is free at this time. */
  isFull: boolean;
  /** The closest other times with a free seat, each with what it is called here. */
  others: readonly { readonly start: number; readonly label: string }[];
  isPending: boolean;
  onPickTime: (start: number) => void;
  onBook: () => void;
  className?: string;
}

const actionOf = (seats: readonly string[], total: number) => `Book${seats.length > 0 ? ` ${seats.length}` : ""}${total > 0 ? ` · $${total.toLocaleString()}` : ""}`;

function Book({ seats, total, isPending, onBook, className }: Pick<TicketProps, "seats" | "total" | "isPending" | "onBook" | "className">) {
  return (
    <Button
      onClick={onBook}
      disabled={isPending || seats.length === 0}
      // With no seat picked it is a grey button that can be read, not a faded green one that cannot.
      className={cn("h-12 text-[15px] font-semibold tabular-nums", ACCENT_CTA, seats.length === 0 && "disabled:bg-dt-sunken disabled:text-dt-ink-3 disabled:opacity-100", className)}
    >
      {isPending && <Loader2 aria-hidden className="size-4 animate-spin" />}
      {actionOf(seats, total)}
    </Button>
  );
}

/** The held seats as the seats they are, with their names on them. An empty one while there is none. */
function Held({ seats }: { seats: readonly string[] }) {
  const shape = "flex h-10 min-w-10 items-center justify-center rounded-b-[5px] rounded-t-[12px] px-1.5 font-mono text-[12px] font-semibold";
  return (
    <ul aria-label="Your seats" className="flex min-h-10 flex-wrap gap-2">
      {seats.length === 0 && <li aria-hidden className={cn(shape, "border-2 border-dashed border-dt-line-strong")} />}
      {seats.map((name) => (
        <li key={name} className={cn(shape, "dt-rise bg-dt-ink text-dt-on-ink")}>
          {name}
        </li>
      ))}
    </ul>
  );
}

/** The closest answer to a full house: a time with room. */
function Full({ others, onPickTime }: Pick<TicketProps, "others" | "onPickTime">) {
  return (
    <>
      <p className="text-[15px] font-semibold">Full</p>
      <div className="mt-3 flex gap-2">
        {others.map(({ start, label }) => (
          <Button key={start} onClick={() => onPickTime(start)} className={cn("h-11 flex-1 text-[15px] font-semibold tabular-nums", ACCENT_CTA)}>
            {label}
          </Button>
        ))}
      </div>
    </>
  );
}

export function Ticket({ slot, seats, held, total, isFull, others, isPending, onPickTime, onBook, className }: TicketProps) {
  return (
    <aside aria-label="Your ticket" className={cn("overflow-hidden rounded-xl border border-dt-line-strong bg-dt-surface shadow-dt-float", className)}>
      {seats.length > 0 && <HeldForYou held={held} className="px-5 py-3" />}
      <div className="p-5">
        {slot && (
          <>
            <p className="text-[14px] text-dt-ink-2">{new Date(slot.start).toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" })}</p>
            <p className="mt-1 flex items-baseline gap-2 tabular-nums">
              <span className="text-[2.5rem] font-bold leading-none tracking-[-0.04em]">{formatTime(slot.start)}</span>
              <span className="text-[15px] text-dt-ink-3">to {formatTime(slot.end)}</span>
            </p>
          </>
        )}
        <div className="mt-5 border-t border-dt-line pt-5">
          {isFull && seats.length === 0 ? (
            <Full others={others} onPickTime={onPickTime} />
          ) : (
            <>
              <Held seats={seats} />
              <Book seats={seats} total={total} isPending={isPending} onBook={onBook} className="mt-5 w-full" />
            </>
          )}
        </div>
      </div>
    </aside>
  );
}

/** The ticket on a phone, at the foot of the screen once there is something to do. */
export function TicketBar({ slot, seats, held, total, isFull, others, isPending, onPickTime, onBook, className }: TicketProps) {
  if (!slot || (seats.length === 0 && !isFull)) return null;
  return (
    <div className={cn("dt-rise fixed inset-x-0 bottom-0 z-30 border-t border-dt-line-strong bg-dt-raised shadow-dt-float backdrop-blur-xl", className)}>
      {seats.length > 0 && <HeldForYou held={held} className="px-5 py-2" />}
      <div className="px-5 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-3">
        {seats.length === 0 ? (
          <Full others={others} onPickTime={onPickTime} />
        ) : (
          <div className="flex items-center justify-between gap-4">
            <p className="min-w-0 leading-tight">
              <span className="block text-[17px] font-semibold tabular-nums">{formatTime(slot.start)}</span>
              <span className="block truncate text-[13px] text-dt-ink-2">{seats.join(", ")}</span>
            </p>
            <Book seats={seats} total={total} isPending={isPending} onBook={onBook} className="shrink-0 px-6" />
          </div>
        )}
      </div>
    </div>
  );
}
