"use client";

import { cn } from "@open-deltat/shared/utils";
import type { LiveChanges } from "../../hooks/use-live-changes";
import type { Bar, Table } from "./read";
import { SECTIONS } from "./structure";

type State = "picked" | "free" | "taken" | "small";

const SAYS: Record<State, string> = { picked: "yours", free: "free", taken: "taken", small: "too small" };

/** Where each room is, and how it looks from above. */
const ROOM_LOOK: Record<string, string> = {
  Patio: "border-dashed border-dt-accent/40 bg-dt-accent-soft",
  "Dining Room": "col-span-full row-start-1 border-dt-line-strong bg-dt-canvas",
  "Private Room": "border-dt-line-strong bg-dt-sunken",
};

/** The restaurant from above. The chairs of the picked table show the guests on them. */
export function Floor({
  tables,
  free,
  guests,
  pickedId,
  onPick,
  bar,
  stoolsFree,
  changes,
}: {
  tables: readonly Table[];
  free: ReadonlySet<string>;
  guests: number;
  /** A table, or the bar. */
  pickedId: string | null;
  onPick: (id: string) => void;
  bar: Bar | null;
  stoolsFree: number;
  /** By table, and the bar. */
  changes: LiveChanges;
}) {
  const stateOf = (t: Table): State => (t.id === pickedId ? "picked" : !free.has(t.id) ? "taken" : t.maxGuests < guests ? "small" : "free");
  const isBarPicked = bar?.id === pickedId;
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      {SECTIONS.map(({ name }) => (
        <section key={name} aria-label={name} className={cn("rounded-lg border p-3", ROOM_LOOK[name])}>
          <h3 className="font-mono text-[11px] uppercase tracking-[0.06em] text-dt-ink-2">{name}</h3>
          <div className="flex flex-wrap items-center justify-evenly gap-x-2 gap-y-3 pt-2">
            {tables
              .filter((t) => t.section === name)
              .map((t) => (
                <TableButton key={t.id} table={t} state={stateOf(t)} guests={guests} changedBy={changes.by.get(t.id) ?? 0} changeId={changes.id} onPick={() => onPick(t.id)} />
              ))}
          </div>
        </section>
      ))}

      {bar && (
        <button
          type="button"
          disabled={stoolsFree < guests}
          aria-pressed={isBarPicked}
          aria-label={`Bar, ${stoolsFree} of ${bar.capacity} seats free`}
          onClick={() => onPick(bar.id)}
          className={cn(
            "relative col-span-full rounded-lg border bg-dt-canvas p-3 text-left outline-none transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-dt-action",
            isBarPicked ? "border-dt-ink" : "border-dt-line-strong enabled:hover:border-dt-action"
          )}
        >
          <Ping key={changes.by.has(bar.id) ? changes.id : "still"} changedBy={changes.by.get(bar.id) ?? 0} />
          <span className="flex justify-evenly px-2">
            {Array.from({ length: bar.capacity }, (_, i) => {
              const isTaken = i >= stoolsFree;
              return <span key={i} className={cn("size-4 rounded-full border-[1.5px] transition-colors duration-150", isTaken ? "border-transparent bg-dt-ink-3/55" : isBarPicked && i < guests ? "border-dt-accent bg-dt-accent" : "border-dt-ink-3/60 bg-dt-surface")} />;
            })}
          </span>
          <span className={cn("mt-1.5 flex h-9 items-center justify-between rounded-md px-3 text-[13px]", isBarPicked ? "bg-dt-ink text-dt-on-ink" : "border border-dt-line-strong bg-dt-surface text-dt-ink")}>
            <span className="font-semibold">Bar</span>
            <span className="tabular-nums">{stoolsFree === 0 ? "Full" : `${stoolsFree} of ${bar.capacity} free`}</span>
          </span>
        </button>
      )}
    </div>
  );
}

/** One ring around whatever somebody just took (amber) or gave back (green). Give it the change's id as its key. */
function Ping({ changedBy }: { changedBy: number }) {
  if (changedBy === 0) return null;
  return <span aria-hidden className={cn("dt-ping pointer-events-none absolute inset-0 rounded-[inherit]", changedBy > 0 && "[--dt-ping:var(--dt-accent)]")} />;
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
  const isTaken = state === "taken";
  // Guests sit down from the top left. Whoever has a taken table fills it.
  const chair = (n: number) => (isTaken ? "bg-dt-ink-3/55" : state === "picked" && n < guests ? "bg-dt-accent" : state === "small" ? "bg-dt-ink-3/20" : "bg-dt-ink-3/35");
  // When somebody else books or leaves, they sit down or get up one after another.
  const inTurn = (n: number) => (changedBy === 0 ? undefined : { transitionDelay: `${n * 60}ms` });
  const chairs = (from: number) => (
    <span className="flex justify-evenly px-1">
      {Array.from({ length: side }, (_, i) => (
        <span key={i} style={inTurn(from + i)} className={cn("h-2 w-4 rounded-[3px] transition-colors duration-150", chair(from + i))} />
      ))}
    </span>
  );
  const end = (n: number) => <span style={inTurn(n)} className={cn("h-4 w-2 shrink-0 self-center rounded-[3px] transition-colors duration-150", chair(n))} />;
  return (
    <button
      type="button"
      disabled={isTaken || state === "small"}
      aria-pressed={state === "picked"}
      aria-label={`${table.name}, for up to ${seats}, ${SAYS[state]}`}
      onClick={onPick}
      className="group flex gap-0.5 rounded-lg outline-none transition-transform duration-150 focus-visible:ring-2 focus-visible:ring-dt-action focus-visible:ring-offset-2 enabled:active:scale-[0.97]"
    >
      {isLong && end(seats - 2)}
      <span className="flex flex-col gap-0.5">
        {chairs(0)}
        <span
          style={{ width: Math.max(60, side * 24 + 12) }}
          className={cn(
            "relative flex h-[60px] flex-col items-center justify-center border-[1.5px] leading-tight transition-[background-color,border-color,color] duration-150",
            seats === 2 ? "rounded-full" : "rounded-lg",
            state === "picked" && "border-dt-ink bg-dt-ink text-dt-on-ink",
            state === "free" && "border-dt-ink/45 bg-dt-surface text-dt-ink group-hover:border-dt-action",
            isTaken && "border-transparent bg-dt-ink/12 text-dt-ink-2",
            state === "small" && "border-dashed border-dt-ink/35 text-dt-ink-2"
          )}
        >
          <Ping key={changedBy === 0 ? "still" : changeId} changedBy={changedBy} />
          <span className="text-[14px] font-semibold">{table.name}</span>
          <span className="text-[12px] tabular-nums">{isTaken ? "Taken" : `${seats} seats`}</span>
        </span>
        {chairs(side)}
      </span>
      {isLong && end(seats - 1)}
    </button>
  );
}
