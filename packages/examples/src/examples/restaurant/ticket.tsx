"use client";

import { Clock, Loader2 } from "lucide-react";
import { useEffect, useState } from "react";
import { formatTime } from "@open-deltat/shared/time";
import { cn } from "@open-deltat/shared/utils";
import { Button } from "../../components/ui/button";
import type { HeldFor } from "../../hooks/use-hold";
import { ACCENT_CTA } from "../../lib/accent";
import type { Bar, Table } from "./read";
import type { Group, Seating } from "./seatings";

/** What the button books. */
export type Choice =
  /** Held are only the ones the visitor picked, not the ones the page added to seat everybody. */
  | ({ readonly kind: "tables" } & Group)
  | { readonly kind: "bar"; readonly bar: Bar; readonly isPicked: boolean };

export interface TicketProps {
  seating: Seating | null;
  /** Null: nothing is free for this many at this time. */
  choice: Choice | null;
  guests: number;
  /** Null until Δt has confirmed the hold. */
  held: HeldFor | null;
  /** Whether the day has room for so many at another time. */
  hasRoom: boolean;
  /** The closest times with room, or else the closest days. */
  instead: readonly number[];
  isPending: boolean;
  onPickInstead: (start: number) => void;
  onReserve: () => void;
  className?: string;
}

export const count = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

const lists = new Intl.ListFormat("en");
/** "P3, D1 and D4" */
export const listOf = (names: readonly string[]) => lists.format(names);

const namesOf = (tables: readonly Table[]) => listOf(tables.map((t) => t.name));

function actionOf(choice: Choice, guests: number): string {
  if (choice.kind === "bar") return `Reserve ${count(guests, "seat")}`;
  const tables = [...choice.picked, ...choice.more];
  return tables.length === 1 ? `Reserve table ${tables[0].name}` : `Reserve ${tables.length} tables`;
}

function placeOf(choice: Choice): string {
  if (choice.kind === "bar") return choice.bar.name;
  const tables = [...choice.picked, ...choice.more];
  return tables.length === 1 ? `${tables[0].name}, ${tables[0].section}` : namesOf(tables);
}

/** What is held for the visitor, as the ticket says it. Null when they picked nothing. */
function heldOf(choice: Choice | null): string | null {
  if (choice?.kind !== "tables") return choice?.isPicked ? "Held for you" : null;
  if (choice.picked.length === 0) return null;
  return choice.more.length === 0 ? "Held for you" : `${namesOf(choice.picked)} held for you`;
}

export function Ticket({ seating, choice, guests, held, hasRoom, instead, isPending, onPickInstead, onReserve, className }: TicketProps) {
  const what = heldOf(choice);
  return (
    <aside aria-label="Your table" className={cn("overflow-hidden rounded-xl border border-dt-line-strong bg-dt-surface shadow-dt-float", className)}>
      {what && <HeldForYou what={what} held={held} className="px-5 py-3" />}
      <div className="p-5">
        {seating && (
          <>
            <p className="text-[14px] text-dt-ink-2">{new Date(seating.start).toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" })}</p>
            <p className="mt-1 text-[2.5rem] font-bold leading-none tracking-[-0.04em] tabular-nums">{formatTime(seating.start)}</p>
          </>
        )}
        {seating && choice ? (
          <>
            <dl className="mt-5 divide-y divide-dt-line border-y border-dt-line text-[14px]">
              <Row name="Guests" value={String(guests)} />
              <Row name={choice.kind === "bar" ? "Seats" : choice.picked.length + choice.more.length === 1 ? "Table" : "Tables"} value={placeOf(choice)} />
              <Row name="Yours until" value={formatTime(seating.end)} />
            </dl>
            <Button onClick={onReserve} disabled={isPending} className={cn("mt-5 h-12 w-full text-[15px] font-semibold", ACCENT_CTA)}>
              {isPending && <Loader2 aria-hidden className="size-4 animate-spin" />}
              {actionOf(choice, guests)}
            </Button>
          </>
        ) : (
          <div className={cn(seating && "mt-5 border-t border-dt-line pt-5")}>
            <Full {...{ guests, hasRoom, instead, onPickInstead }} />
          </div>
        )}
      </div>
    </aside>
  );
}

function Row({ name, value }: { name: string; value: string }) {
  return (
    <div className="flex justify-between gap-4 py-2.5">
      <dt className="text-dt-ink-2">{name}</dt>
      <dd className="text-right font-semibold tabular-nums">{value}</dd>
    </div>
  );
}

/** How long it stays theirs, as a clock and as a bar that runs out. */
function HeldForYou({ what, held, className }: { what: string; held: HeldFor | null; className?: string }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!held) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [held]);
  const left = held ? Math.min(held.forMs, Math.max(0, held.until - now)) : 0;
  const seconds = Math.ceil(left / 1000);
  return (
    <div className={cn("relative flex items-center gap-2 bg-dt-ink text-[14px] font-semibold text-dt-on-ink", className)}>
      <Clock aria-hidden className="size-4 shrink-0" strokeWidth={2.5} />
      {what}
      {held && (
        <>
          <span role="timer" className="ml-auto tabular-nums">
            {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}
          </span>
          <span aria-hidden style={{ transform: `scaleX(${left / held.forMs})` }} className="absolute inset-x-0 bottom-0 h-1 origin-left bg-dt-accent" />
        </>
      )}
    </div>
  );
}

/** Says that nothing is free, and what is. */
function Full({ guests, hasRoom, instead, onPickInstead }: Pick<TicketProps, "guests" | "hasRoom" | "instead" | "onPickInstead">) {
  return (
    <>
      <p className="text-[14px] text-dt-ink-2">
        No room for {guests} {hasRoom ? "then" : "on this day"}. {instead.length > 0 && "Closest:"}
      </p>
      {instead.length > 0 && (
        <div className="mt-3 flex gap-2">
          {instead.map((start) => (
            <Button key={start} onClick={() => onPickInstead(start)} className={cn("h-11 flex-1 text-[15px] font-semibold tabular-nums", ACCENT_CTA)}>
              {hasRoom ? formatTime(start) : new Date(start).toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" })}
            </Button>
          ))}
        </div>
      )}
    </>
  );
}

/** The ticket on a phone, where it stays at the bottom of the screen. */
export function TicketBar({ seating, choice, guests, held, hasRoom, instead, isPending, onPickInstead, onReserve, className }: TicketProps) {
  const what = heldOf(choice);
  return (
    <div className={cn("fixed inset-x-0 bottom-0 z-30 border-t border-dt-line-strong bg-dt-raised shadow-dt-float backdrop-blur-xl", className)}>
      {what && <HeldForYou what={what} held={held} className="px-5 py-2" />}
      <div className="px-5 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-3">
        {seating && choice ? (
          <div className="flex items-center justify-between gap-4">
            <p className="min-w-0 leading-tight">
              <span className="block text-[17px] font-semibold tabular-nums">{formatTime(seating.start)}</span>
              <span className="text-[13px] text-dt-ink-2">{placeOf(choice)}</span>
            </p>
            <Button onClick={onReserve} disabled={isPending} className={cn("h-12 shrink-0 px-6 text-[15px] font-semibold", ACCENT_CTA)}>
              {isPending && <Loader2 aria-hidden className="size-4 animate-spin" />}
              {actionOf(choice, guests)}
            </Button>
          </div>
        ) : (
          <Full {...{ guests, hasRoom, instead, onPickInstead }} />
        )}
      </div>
    </div>
  );
}
