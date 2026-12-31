"use client";

import { Clock, User } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "@open-deltat/shared/utils";
import type { LiveChanges } from "../../hooks/use-live-changes";
import type { Bar, Table } from "./read";
import { groupWith, seatsAtTables, type Group, type Seating } from "./seatings";
import { SECTIONS } from "./structure";
import type { Choice } from "./ticket";

/**
 * What a table can be. "next": the button books it too, though the visitor has not picked it. "held":
 * somebody else is booking it right now. "small": free, but not for this many, also not with others.
 */
type State = "free" | "next" | "mine" | "held" | "taken" | "small";

const isThere = (state: State) => state === "free" || state === "next" || state === "mine";

/** Where each room is, and how it looks from above. */
const ROOM_LOOK: Record<string, string> = {
  Patio: "border-dashed border-dt-accent/50 bg-dt-accent-soft",
  "Dining Room": "col-span-full row-start-1 border-dt-line-strong bg-dt-canvas",
  "Private Room": "border-dt-line-strong bg-dt-sunken",
};

interface FloorProps {
  tables: readonly Table[];
  bar: Bar | null;
  seating: Seating | null;
  guests: number;
  /** What the button books. */
  choice: Choice | null;
  /** By table, and the bar. */
  changes: LiveChanges;
  onPick: (id: string) => void;
}

/** The restaurant from above. Free tables stand out, taken ones fade, and the visitor's own are dark. */
export function Floor({ tables, bar, seating, guests, choice, changes, onPick }: FloorProps) {
  const { picked, more }: Group = choice?.kind === "tables" ? choice : { picked: [], more: [] };
  const chosen = [...picked, ...more];
  const stateOf = (t: Table): State => {
    if (picked.includes(t)) return "mine";
    if (more.includes(t)) return "next";
    if (seating?.held.includes(t)) return "held";
    if (!seating?.free.includes(t)) return "taken";
    return groupWith(guests, [t], seating.free) ? "free" : "small";
  };
  /** They fill one table after the other. */
  const sittingAt = (t: Table) => guests - seatsAtTables(chosen.slice(0, chosen.indexOf(t)));
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      {SECTIONS.map(({ name }) => (
        <Room key={name} name={name} className={ROOM_LOOK[name]}>
          <div className="flex flex-wrap items-center justify-evenly gap-x-2 gap-y-3">
            {tables
              .filter((t) => t.section === name)
              .map((t) => (
                <TableButton key={t.id} table={t} state={stateOf(t)} guests={sittingAt(t)} changedBy={changes.by.get(t.id) ?? 0} changeId={changes.id} onPick={() => onPick(t.id)} />
              ))}
          </div>
        </Room>
      ))}
      {bar && seating && (
        <Room name={bar.name} className="col-span-full border-dt-line-strong bg-dt-canvas">
          <BarCounter
            bar={bar}
            free={seating.stools}
            held={seating.stoolsHeld}
            guests={guests}
            state={choice?.kind === "bar" ? (choice.isPicked ? "mine" : "next") : seating.stools >= guests ? "free" : seating.stools > 0 ? "small" : seating.stoolsHeld > 0 ? "held" : "taken"}
            changedBy={changes.by.get(bar.id) ?? 0}
            changeId={changes.id}
            onPick={() => onPick(bar.id)}
          />
        </Room>
      )}
    </div>
  );
}

function Room({ name, className, children }: { name: string; className: string; children: ReactNode }) {
  return (
    <section aria-label={name} className={cn("rounded-lg border px-3 pb-3 pt-2.5", className)}>
      <h3 className="pb-2 font-mono text-[12px] font-medium uppercase tracking-[0.06em] text-dt-ink-2">{name}</h3>
      {children}
    </section>
  );
}

/** One ring around whatever somebody just took (amber) or gave back (green). Give it the change's id as its key. */
function Ping({ changedBy }: { changedBy: number }) {
  if (changedBy === 0) return null;
  return <span aria-hidden className={cn("dt-ping pointer-events-none absolute inset-0 rounded-[inherit]", changedBy > 0 && "[--dt-ping:var(--dt-accent)]")} />;
}

/** A clock on the corner of what is held, for the visitor or for somebody else. */
function HeldBadge({ state }: { state: State }) {
  if (state !== "held" && state !== "mine") return null;
  return (
    <span className={cn("absolute -right-2.5 -top-2.5 z-10 flex size-6 items-center justify-center rounded-full border-2 border-dt-surface text-white", state === "mine" ? "bg-dt-action dark:text-dt-on-action" : "bg-dt-held-ink dark:text-dt-on-action")}>
      <Clock className="size-3.5" strokeWidth={2.5} />
    </span>
  );
}

/** The picture in words,for whoever points at it or tabs to it. Screen readers have it as the label. */
function Hint({ children }: { children: string }) {
  return (
    <span
      aria-hidden
      className="pointer-events-none absolute bottom-[calc(100%+0.375rem)] left-1/2 z-20 w-max max-w-40 -translate-x-1/2 rounded-md bg-dt-ink px-2.5 py-1.5 text-center text-[13px] font-medium leading-snug text-dt-on-ink opacity-0 shadow-dt-float transition-opacity duration-150 text-balance group-hover:opacity-100 group-focus-visible:opacity-100"
    >
      {children}
    </span>
  );
}

const LOOK: Record<State, string> = {
  free: "border-dt-ink/60 bg-dt-surface text-dt-ink shadow-dt-surface group-hover:border-dt-action",
  next: "border-dt-action bg-dt-surface text-dt-ink shadow-dt-surface ring-2 ring-dt-action/35",
  mine: "border-dt-ink bg-dt-ink text-dt-on-ink shadow-dt-surface",
  held: "border-dt-held bg-dt-held-soft text-dt-held-ink",
  taken: "border-transparent bg-dt-ink/25 text-dt-ink",
  small: "border-dashed border-dt-ink/60 text-dt-ink",
};

/** How much of a table there still is for the visitor. */
const FADE: Partial<Record<State, string>> = { taken: "opacity-35", small: "scale-90 opacity-50" };

/** A place that can be picked if it is there. It keeps its hint when it is not, so it is never `disabled`. */
function Place({ state, label, onPick, className, children }: { state: State; label: string; onPick: () => void; className?: string; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-disabled={!isThere(state)}
      aria-pressed={state === "mine"}
      aria-label={label}
      onClick={isThere(state) ? onPick : undefined}
      className={cn(
        "group relative rounded-lg outline-none transition-transform duration-150 focus-visible:ring-2 focus-visible:ring-dt-action focus-visible:ring-offset-2",
        isThere(state) ? "active:scale-[0.97]" : "cursor-default",
        className
      )}
    >
      {children}
    </button>
  );
}

interface TableButtonProps {
  table: Table;
  state: State;
  guests: number;
  /** Below zero: somebody just took it. Above: it just became free. */
  changedBy: number;
  changeId: number;
  onPick: () => void;
}

function TableButton({ table, state, guests, changedBy, changeId, onPick }: TableButtonProps) {
  const seats = table.maxGuests;
  const isLong = seats > 8;
  const side = (seats - (isLong ? 2 : 0)) / 2;
  // Guests sit down from the top left. Whoever has a taken table fills it.
  const chairs: Record<State, (n: number) => string> = {
    free: () => "bg-dt-accent/55",
    next: (n) => (n < guests ? "bg-dt-accent" : "bg-dt-accent/30"),
    mine: (n) => (n < guests ? "bg-dt-accent" : "bg-dt-ink/20"),
    held: () => "bg-dt-held/70",
    taken: () => "bg-dt-ink",
    small: () => "bg-dt-ink/35",
  };
  // When somebody else books or leaves, they sit down or get up one after another.
  const inTurn = (n: number) => (changedBy === 0 ? undefined : { transitionDelay: `${n * 60}ms` });
  const row = (from: number) => (
    <span className="flex justify-evenly px-1">
      {Array.from({ length: side }, (_, i) => (
        <span key={i} style={inTurn(from + i)} className={cn("h-2 w-4 rounded-[3px] transition-colors duration-150", chairs[state](from + i))} />
      ))}
    </span>
  );
  const end = (n: number) => <span style={inTurn(n)} className={cn("h-4 w-2 shrink-0 self-center rounded-[3px] transition-colors duration-150", chairs[state](n))} />;
  const says: Record<State, string> = {
    free: `${seats} seats, free`,
    next: `${seats} seats, free`,
    mine: "Held for you. Click again to let it go",
    held: "Somebody is booking it right now",
    taken: `${seats} seats, taken`,
    small: `Only ${seats} seats`,
  };
  return (
    <Place state={state} label={`${table.name}: ${says[state]}`} onPick={onPick}>
      <Hint>{says[state]}</Hint>
      <span className={cn("flex gap-0.5 transition-[opacity,transform] duration-200", FADE[state])}>
        {isLong && end(seats - 2)}
        <span className="flex flex-col gap-0.5">
          {row(0)}
          <span
            style={{ width: Math.max(60, side * 24 + 12) }}
            className={cn("relative flex h-[60px] flex-col items-center justify-center border-2 leading-tight transition-[background-color,border-color,color] duration-150", seats === 2 ? "rounded-full" : "rounded-lg", LOOK[state])}
          >
            <Ping key={changedBy === 0 ? "still" : changeId} changedBy={changedBy} />
            <span className="text-[15px] font-bold">{table.name}</span>
            <span className="flex items-center gap-0.5 text-[13px] font-medium tabular-nums">
              <User className="size-3.5" strokeWidth={2.5} />
              {seats}
            </span>
            <HeldBadge state={state} />
          </span>
          {row(side)}
        </span>
        {isLong && end(seats - 1)}
      </span>
    </Place>
  );
}

/** So many stools stand in one row. A longer bar has them on both sides. */
const ONE_SIDE = 16;

interface BarCounterProps {
  bar: Bar;
  free: number;
  /** By somebody else. */
  held: number;
  guests: number;
  state: State;
  changedBy: number;
  changeId: number;
  onPick: () => void;
}

/** A counter with its stools. The free ones stand together, because at a bar nobody has a certain one. */
function BarCounter({ bar, free, held, guests, state, changedBy, changeId, onPick }: BarCounterProps) {
  const isMine = state === "mine";
  const isChosen = isMine || state === "next";
  const stool = (i: number) => {
    if (i < free) return isChosen && i < guests ? "border-dt-accent bg-dt-accent" : state === "small" ? "border-dt-ink/40 border-dashed" : "border-dt-accent bg-dt-surface";
    return i < free + held ? "border-dt-held bg-dt-held-soft" : "border-transparent bg-dt-ink/20";
  };
  const perSide = bar.capacity > ONE_SIDE ? Math.ceil(bar.capacity / 2) : bar.capacity;
  const side = (from: number) => (
    <span className="flex justify-evenly gap-1 px-1">
      {Array.from({ length: Math.min(perSide, bar.capacity - from) }, (_, i) => (
        <span key={i} className={cn("aspect-square min-w-0 max-w-5 flex-1 rounded-full border-2 transition-colors duration-150", stool(from + i))} />
      ))}
    </span>
  );
  const says: Record<State, string> = {
    free: `${free} of ${bar.capacity} seats free`,
    next: `${free} of ${bar.capacity} seats free`,
    mine: "Held for you. Click again to let them go",
    held: "Somebody is booking the last seats right now",
    taken: "Every seat is taken",
    small: `Only ${free} ${free === 1 ? "seat" : "seats"} free`,
  };
  return (
    <Place state={state} label={`${bar.name}: ${says[state]}`} onPick={onPick} className="block w-full">
      <Hint>{says[state]}</Hint>
      <span className={cn("flex flex-col gap-1.5 transition-opacity duration-200", state === "taken" ? "opacity-35" : state === "small" && "opacity-60")}>
        {side(0)}
        <span className={cn("relative flex h-10 items-center justify-center gap-1 rounded-lg border-2 text-[15px] font-bold tabular-nums transition-[background-color,border-color,color] duration-150", LOOK[state])}>
          <Ping key={changedBy === 0 ? "still" : changeId} changedBy={changedBy} />
          <User className="size-4" strokeWidth={2.5} />
          {isMine ? guests : free}
          <HeldBadge state={state} />
        </span>
        {perSide < bar.capacity && side(perSide)}
      </span>
    </Place>
  );
}
