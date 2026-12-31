"use client";

import { useState } from "react";
import { Check, ChevronLeft, ChevronRight } from "lucide-react";
import { cn } from "@open-deltat/shared/utils";
import { SECTIONS, type Section } from "./bowl";
import type { Stand } from "./read";
import { rowName, seatName } from "./seat-names";
import { openSeats, type Selection, type StandSeats } from "./seat-states";
import { TIERS } from "./structure";

interface StandListProps {
  stands: readonly (Stand | null)[];
  seats: readonly (StandSeats | null)[] | null;
  selection: Selection | null;
  onPick(section: Section, cell: number): void;
}

/** The same stadium as a plain list: for a keyboard, a screen reader, or a browser without WebGL. */
export function StandList(props: StandListProps) {
  const { stands, seats, selection, onPick } = props;
  const [open, setOpen] = useState<Section | null>(null);
  if (open) return <Seats {...props} section={open} onBack={() => setOpen(null)} />;
  return (
    <div className="space-y-9">
      {TIERS.map((tier, ring) => (
        <section key={tier.name} aria-labelledby={`tier-${ring}`}>
          <div className="mb-3 flex items-baseline justify-between">
            <h3 id={`tier-${ring}`} className="text-[15px] font-semibold text-dt-ink">{tier.name}</h3>
            <span className="text-[13px] tabular-nums text-dt-ink-3">${tier.price.toLocaleString("en-US")}{tier.assigned ? "" : " a seat"}</span>
          </div>
          <ul className="grid grid-cols-2 gap-2 sm:grid-cols-3 md:grid-cols-4">
            {SECTIONS.filter((s) => s.ring === ring).map((section) => {
              const [stand, taken] = [stands[section.index], seats?.[section.index]];
              if (!stand) return null;
              const free = taken ? openSeats(section, taken) : null;
              const mine = (taken?.mine.length ?? 0) > 0;
              const picked = selection?.section === section && selection.cells.size > 0;
              return (
                <li key={stand.id}>
                  <button
                    type="button"
                    disabled={free === null || (free === 0 && !mine)}
                    aria-pressed={section.isBox ? picked : undefined}
                    onClick={() => (section.isBox ? onPick(section, 0) : setOpen(section))}
                    className={cn(
                      "relative flex h-16 w-full items-center justify-between rounded-2xl border px-3.5 text-left transition-[background-color,border-color,transform] duration-150 active:scale-[0.98] disabled:opacity-50",
                      picked ? "border-dt-ink bg-dt-ink text-dt-on-ink" : "border-dt-line bg-dt-surface text-dt-ink hover:border-dt-line-strong",
                    )}
                  >
                    {free !== null && !section.isBox && (
                      <span aria-hidden className="absolute inset-x-3.5 bottom-2 h-[3px] overflow-hidden rounded-full bg-current/10">
                        <span className="block h-full rounded-full bg-current opacity-60" style={{ width: `${(1 - free / section.capacity) * 100}%` }} />
                      </span>
                    )}
                    <span className={cn(!section.isBox && "pb-2")}>
                      <span className="block text-[14px] font-medium leading-tight">{stand.name}</span>
                      <span className={cn("block text-[12px] leading-tight tabular-nums", picked ? "opacity-70" : "text-dt-ink-3")}>{standing(section, free, mine)}</span>
                    </span>
                    {!section.isBox && <ChevronRight className="size-4 shrink-0 text-dt-ink-3" />}
                  </button>
                </li>
              );
            })}
          </ul>
        </section>
      ))}
    </div>
  );
}

function standing(section: Section, free: number | null, mine: boolean): string {
  if (free === null) return "…";
  if (section.isBox) return mine ? "Yours" : free > 0 ? "Open" : "Taken";
  return `${free > 0 ? `${free.toLocaleString("en-US")} open` : "Full"}${mine ? " · yours" : ""}`;
}

function Seats({ stands, seats, selection, onPick, section, onBack }: StandListProps & { section: Section; onBack(): void }) {
  const taken = new Set(seats?.[section.index]?.taken);
  const mine = new Set(seats?.[section.index]?.mine);
  const firstOf = (row: number) => section.rowCounts.slice(0, row).reduce((a, b) => a + b, 0);
  const cellsOf = (row: number) => Array.from({ length: section.rowCounts[row] }, (_, i) => firstOf(row) + i);
  const freeIn = (row: number) => cellsOf(row).filter((cell) => !taken.has(cell) && !mine.has(cell)).length;
  const [row, setRow] = useState(() => Math.max(0, section.rowCounts.findIndex((_, r) => freeIn(r) > 0)));
  const picked = selection?.section === section ? selection.cells : new Set<number>();
  const tier = TIERS[section.ring];

  return (
    <div>
      <button type="button" autoFocus onClick={onBack} className="-ml-2 flex h-11 items-center gap-1 rounded-full pl-1.5 pr-3.5 text-[13px] font-medium text-dt-ink-2 hover:text-dt-ink">
        <ChevronLeft className="size-4" />
        All stands
      </button>
      <div className="mt-1 flex flex-wrap items-end justify-between gap-4">
        <div>
          <h3 className="text-xl font-semibold tracking-tight text-dt-ink">{stands[section.index]?.name}</h3>
          <p className="text-[13px] tabular-nums text-dt-ink-3">{tier.name} · ${tier.price} a seat</p>
        </div>
        <label className="flex items-center gap-2.5 text-[13px] text-dt-ink-2">
          Row
          <select value={row} onChange={(e) => setRow(Number(e.target.value))} className="h-11 rounded-full border border-dt-line-strong bg-dt-surface px-4 text-base text-dt-ink sm:text-[14px]">
            {section.rowCounts.map((_, r) => (
              <option key={r} value={r}>{`${rowName(r)} · ${freeIn(r)} open`}</option>
            ))}
          </select>
        </label>
      </div>
      <div role="group" aria-label={`Seats in row ${rowName(row)}`} className="mt-5 grid grid-cols-[repeat(auto-fill,minmax(3.25rem,1fr))] gap-1.5">
        {cellsOf(row).map((cell) => {
          const on = picked.has(cell) || mine.has(cell);
          return (
            <button
              key={cell}
              type="button"
              aria-pressed={picked.has(cell)}
              aria-label={`Seat ${seatName(section, cell)}${taken.has(cell) ? ", taken" : mine.has(cell) ? ", yours" : ""}`}
              disabled={taken.has(cell) || mine.has(cell)}
              onClick={() => onPick(section, cell)}
              className={cn(
                "h-11 rounded-xl border text-[13px] font-medium tabular-nums transition-[background-color,border-color,color,transform] duration-150 active:scale-[0.95]",
                on ? "border-dt-ink bg-dt-ink text-dt-on-ink" : taken.has(cell) ? "border-transparent bg-dt-taken text-dt-ink-3 line-through" : "border-dt-accent/40 bg-dt-accent-soft text-dt-ink hover:border-dt-accent",
              )}
            >
              {mine.has(cell) && <Check className="mr-0.5 inline size-3 align-[-1px]" />}
              {seatName(section, cell)}
            </button>
          );
        })}
      </div>
    </div>
  );
}
