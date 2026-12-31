"use client";

import { useMemo, type CSSProperties } from "react";
import { Check, Clock } from "lucide-react";
import { cn } from "@open-deltat/shared/utils";
import { FitToWidth } from "./fit-to-width";
import { Ping } from "./ping";
import type { LiveChanges } from "../hooks/use-live-changes";
import type { SeatInfo, SeatSection } from "../lib/seat-sections";
import type { AvailabilitySlot, Booking } from "../lib/schemas";
import type { Hold } from "@open-deltat/client";

export type SeatStatus = "available" | "booked" | "held" | "unavailable";

/** What the seats were read with. A booking or a hold that overlaps the show decides before the open hours. */
export interface SeatReads {
  availability: ReadonlyMap<string, AvailabilitySlot[]>;
  bookings: ReadonlyMap<string, Booking[]>;
  holds?: ReadonlyMap<string, Hold[]>;
}

export const bookingAt = ({ bookings }: SeatReads, seatId: string, { start, end }: AvailabilitySlot) =>
  bookings.get(seatId)?.find((b) => b.start < end && b.end > start);

const holdAt = ({ holds }: SeatReads, seatId: string, { start, end }: AvailabilitySlot) =>
  holds?.get(seatId)?.find((h) => h.start < end && h.end > start && h.expiresAt > Date.now());

export function seatStatusAt(reads: SeatReads, seatId: string, slot: AvailabilitySlot): SeatStatus {
  if (bookingAt(reads, seatId, slot)) return "booked";
  if (holdAt(reads, seatId, slot)) return "held";
  return reads.availability.get(seatId)?.some((a) => a.start <= slot.start && a.end >= slot.end) ? "available" : "unavailable";
}

interface SeatMapProps {
  sections: SeatSection[];
  availabilityByResource: Map<string, AvailabilitySlot[]>;
  bookingsByResource: Map<string, Booking[]>;
  holdsByResource?: Map<string, Hold[]>;
  slotStart: number;
  slotEnd: number;
  selectedIds: Set<string>;
  onToggle: (seatId: string) => void;
  onBookingClick: (booking: Booking) => void;
  onHoldClick?: (hold: Hold) => void;
  /** A cinema: the rows curve round the screen, which the page draws above, and rise at their ends. */
  curved?: boolean;
  /** What somebody else just took (below zero) or gave back: those seats turn. */
  changes?: LiveChanges;
  /** A section of this name is not named again, because the page's title already says it. */
  title?: string;
  /** The ids of the bookings the visitor made here: those seats stay theirs to look at. */
  myBookings?: ReadonlySet<string>;
}

/** Parse seat name like "1A" or "A1" into { row, col }.
 *  Handles both number-first (plane/stadium) and letter-first (theater) formats. */
function parseSeatName(name: string): { row: string; col: string } | null {
  // "1A" format: row = number, col = letter
  const numFirst = name.match(/^(\d+)([A-Za-z]+)$/);
  if (numFirst) return { row: numFirst[1], col: numFirst[2].toUpperCase() };
  // "A1" format: row = letter, col = number
  const letterFirst = name.match(/^([A-Za-z]+)(\d+)$/);
  if (letterFirst) return { row: letterFirst[1].toUpperCase(), col: letterFirst[2] };
  return null;
}

function sortMixed(a: string, b: string): number {
  const aNum = parseInt(a, 10);
  const bNum = parseInt(b, 10);
  if (!isNaN(aNum) && !isNaN(bNum)) return aNum - bNum;
  return a.localeCompare(b);
}

export interface Grid {
  rows: (SeatInfo | null)[][];
  columns: string[];
  rowLabels: string[];
}

type ParsedSeat = SeatInfo & { parsed: { row: string; col: string } };

export function buildGrid(seats: SeatInfo[]): Grid {
  const parsed = seats.map((s) => ({ ...s, parsed: parseSeatName(s.name) }));
  const resolved = parsed.filter((p): p is ParsedSeat => p.parsed !== null);

  if (resolved.length !== parsed.length || seats.length === 0) {
    const cols = Math.min(seats.length, 8);
    const rows: SeatInfo[][] = [];
    for (let i = 0; i < parsed.length; i += cols) {
      rows.push(parsed.slice(i, i + cols));
    }
    return {
      rows,
      columns: Array.from({ length: cols }, (_, i) => String(i + 1)),
      rowLabels: rows.map((_, i) => String(i + 1)),
    };
  }

  const allCols = [...new Set(resolved.map((p) => p.parsed.col))].sort(sortMixed);
  const allRows = [...new Set(resolved.map((p) => p.parsed.row))].sort(sortMixed);

  const seatByPos = new Map<string, SeatInfo>();
  for (const p of resolved) {
    seatByPos.set(`${p.parsed.row}-${p.parsed.col}`, p);
  }

  const gridRows: (SeatInfo | null)[][] = allRows.map((row) =>
    allCols.map((col) => seatByPos.get(`${row}-${col}`) ?? null)
  );

  return { rows: gridRows, columns: allCols, rowLabels: allRows };
}

function getAisleAfter(cols: string[]): number {
  if (cols.length >= 12) return 5; // large venues: split after 6th
  if (cols.length === 6) return 2; // after 3rd column (index 2)
  if (cols.length === 4) return 1;
  return Math.floor(cols.length / 2) - 1;
}

function formatPrice(price: number): string {
  return price % 1 === 0 ? `$${price}` : `$${price.toFixed(2)}`;
}

/** "mine" is held for the visitor, "bought" is booked by them. */
type Look = "mine" | "bought" | SeatStatus;

/** Told apart by shape as well as colour: outlined is free, dark is the visitor's, a clock is held, faint is gone. */
const SEAT_LOOK: Record<Look, string> = {
  available: "border-2 border-dt-accent bg-dt-accent-soft text-dt-accent-ink group-hover:bg-dt-accent group-hover:text-dt-on-action",
  mine: "bg-dt-ink text-dt-on-ink shadow-[0_0_0_3px_var(--dt-accent)]",
  bought: "bg-dt-ink text-dt-on-ink",
  held: "border-2 border-dt-held bg-dt-held-soft text-dt-held-ink",
  booked: "bg-dt-ink/25 opacity-35 group-hover:opacity-70",
  unavailable: "border border-dashed border-dt-line-strong text-transparent",
};

/** What the picture shows, in words, for the sentence about a seat. */
const SAYS: Record<Look, string> = {
  available: "Free",
  mine: "Yours",
  bought: "Yours, booked",
  held: "Someone is choosing",
  booked: "Taken",
  unavailable: "Not available",
};

/** A seat seen from above, with its back away from the screen. */
const SEAT_SHAPE = "rounded-b-[5px] rounded-t-[10px]";

/** The sentence about a seat or a show, on hover and keyboard focus. The control says it in its label too. */
export function Tip({ children }: { children: string }) {
  return (
    <span
      aria-hidden
      className="pointer-events-none absolute bottom-full left-1/2 z-20 mb-1 hidden w-max -translate-x-1/2 rounded-md bg-dt-ink px-2 py-1 font-sans text-[12px] font-medium leading-4 tracking-normal text-dt-on-ink shadow-dt-float ring-1 ring-white/25 group-hover:block group-focus-visible:block"
    >
      {children}
    </span>
  );
}

interface SectionGridProps {
  section: SeatSection;
  grid: Grid;
  reads: SeatReads;
  slot: AvailabilitySlot;
  selectedIds: Set<string>;
  onToggle: (seatId: string) => void;
  onBookingClick: (booking: Booking) => void;
  onHoldClick?: (hold: Hold) => void;
  curved: boolean;
  changes?: LiveChanges;
  isNamed: boolean;
  myBookings?: ReadonlySet<string>;
}

function SectionGrid({ section, grid, reads, slot, selectedIds, onToggle, onBookingClick, onHoldClick, curved, changes, isNamed, myBookings }: SectionGridProps) {
  const aisleAfter = getAisleAfter(grid.columns);
  const lookOf = (seatId: string): Look => {
    if (selectedIds.has(seatId)) return "mine";
    const booking = bookingAt(reads, seatId, slot);
    return booking && myBookings?.has(booking.id) ? "bought" : seatStatusAt(reads, seatId, slot);
  };
  const looks = section.seats.map((s) => lookOf(s.id));
  const free = looks.filter((l) => l === "available" || l === "mine").length;
  const booked = looks.filter((l) => l === "booked" || l === "bought").length;
  const turning = [...(changes?.by.keys() ?? [])];
  /** From -1 at the left end of a row to 1 at the right end. */
  const across = (column: number) => (curved && grid.columns.length > 1 ? (column / (grid.columns.length - 1)) * 2 - 1 : 0);
  /** Rows of a cinema curve up towards the screen at both ends. */
  const lift = (x: number): CSSProperties | undefined => (curved ? { translate: `0 calc(var(--rise) * ${-(x * x)})` } : undefined);
  const cell = curved ? "h-11 w-9 sm:h-12 sm:w-14" : "h-11 w-9 sm:h-10 sm:w-10";
  const rowLabel = "w-3 text-center font-mono text-[11px] text-dt-ink-3 sm:w-5";

  return (
    <div className="flex flex-col items-center">
      {/* A curved room needs the space: the ends of its front row rise into it. */}
      <div className={cn("flex items-center justify-center gap-3 text-[13px] tabular-nums text-dt-ink-2", curved ? "mb-5 sm:mb-7" : "mb-3")}>
        <h3 className={cn("font-mono text-[11px] uppercase tracking-[0.06em]", !isNamed && "sr-only")}>{section.name}</h3>
        {section.price !== null && <span className="font-semibold text-dt-ink">{formatPrice(section.price)}</span>}
        <span className="flex items-center gap-1.5" title={`${free} seats free, ${booked} booked`}>
          {/* The seat beside the number recedes like a taken one when there is none left. */}
          <span aria-hidden className={cn("size-3.5 rounded-b-[2px] rounded-t-[5px]", free > 0 ? "border-2 border-dt-accent bg-dt-accent-soft" : "bg-dt-ink/[0.12]")} />
          <span aria-hidden>{free}</span>
          <span className="sr-only">
            {free} seats free, {booked} booked
          </span>
        </span>
      </div>

      {!curved && (
        <div className="flex items-center">
          <div className={rowLabel} />
          {grid.columns.map((col, ci) => (
            <div key={col} className={cn("text-center font-mono text-[11px] text-dt-ink-3", "w-9 sm:w-10", ci === aisleAfter && "mr-3 sm:mr-4")}>
              {col}
            </div>
          ))}
          <div className={rowLabel} />
        </div>
      )}

      {grid.rows.map((row, ri) => (
        <div key={ri} className={cn("flex items-center", curved && "dt-rise")} style={curved ? { animationDelay: `${ri * 60}ms` } : undefined}>
          <div className={rowLabel} style={lift(across(0))}>
            {grid.rowLabels[ri]}
          </div>
          {row.map((seat, ci) => {
            const gap = ci === aisleAfter && "mr-3 sm:mr-4";
            if (!seat) return <div key={`empty-${ri}-${ci}`} className={cn(cell, gap)} />;

            const look = lookOf(seat.id);
            const booking = bookingAt(reads, seat.id, slot);
            const hold = look === "held" ? holdAt(reads, seat.id, slot) : undefined;
            const changedBy = changes?.by.get(seat.id) ?? 0;
            const x = across(ci);
            const sentence = `Row ${grid.rowLabels[ri]}, seat ${grid.columns[ci]}. ${SAYS[look]}.`;

            return (
              <button
                key={seat.id}
                type="button"
                aria-label={sentence}
                aria-pressed={look === "mine"}
                disabled={look === "unavailable"}
                style={lift(x)}
                className={cn(
                  "group relative flex items-center justify-center outline-none",
                  cell,
                  gap,
                  look === "unavailable" ? "cursor-not-allowed" : "cursor-pointer"
                )}
                onClick={() => {
                  if (look === "mine" || look === "available") onToggle(seat.id);
                  else if (booking) onBookingClick(booking);
                  else if (hold) onHoldClick?.(hold);
                }}
              >
                {/* Keyed by the change, so that it swings round once for each one. */}
                <span
                  key={changedBy === 0 ? "still" : changes?.id}
                  style={{ rotate: `${-x * 7}deg`, animationDelay: changedBy === 0 ? undefined : `${turning.indexOf(seat.id) * 70}ms` }}
                  className={cn(
                    "relative flex items-center justify-center font-mono text-[11px] font-semibold tabular-nums transition-[background-color,color,box-shadow,scale] duration-150 group-active:scale-90 group-focus-visible:outline-2 group-focus-visible:outline-offset-4 group-focus-visible:outline-dt-ink",
                    curved ? "size-8 sm:h-10 sm:w-11" : "size-8",
                    SEAT_SHAPE,
                    SEAT_LOOK[look],
                    changedBy !== 0 && "dt-turn"
                  )}
                >
                  {look === "held" && <Clock aria-hidden className="size-4" strokeWidth={2.75} />}
                  {look === "mine" && seat.name}
                  {look === "bought" && <Check aria-hidden className="size-4" strokeWidth={3} />}
                  {/* A seat somebody else starts to hold rings once, as does one that was just taken or given back. */}
                  <Ping key={hold?.id ?? (changedBy === 0 ? "still" : changes?.id)} changedBy={look === "held" ? -1 : changedBy} />
                </span>
                <Tip>{sentence}</Tip>
              </button>
            );
          })}
          <div aria-hidden className={rowLabel} style={lift(across(grid.columns.length - 1))}>
            {grid.rowLabels[ri]}
          </div>
        </div>
      ))}
    </div>
  );
}

export function SeatMap({
  sections,
  availabilityByResource,
  bookingsByResource,
  holdsByResource,
  slotStart,
  slotEnd,
  selectedIds,
  onToggle,
  onBookingClick,
  onHoldClick,
  curved = false,
  changes,
  title,
  myBookings,
}: SeatMapProps) {
  const grids = useMemo(
    () => sections.map((s) => buildGrid(s.seats)),
    [sections]
  );
  const reads: SeatReads = { availability: availabilityByResource, bookings: bookingsByResource, holds: holdsByResource };

  return (
    <div className="flex flex-col items-center">
      {/* On phones the fixed-size grid is uniformly scaled down to fit the width (all seats keep the
          same shape); desktop is wide enough that the scale is 1, a no-op. */}
      <FitToWidth>
        {/* Room above for the ends of curved rows, and for the sentence over the top row. Keyed by the show,
            so that the rows of another one rise in. */}
        <div key={`${sections[0]?.id} ${slotStart}`} className={cn("flex flex-col items-center gap-6 px-1 pb-1 pt-2", curved && "[--rise:10px] sm:[--rise:22px]")}>
          {sections.map((section, i) => (
            <SectionGrid
              key={section.id}
              section={section}
              grid={grids[i]}
              reads={reads}
              slot={{ start: slotStart, end: slotEnd }}
              selectedIds={selectedIds}
              onToggle={onToggle}
              onBookingClick={onBookingClick}
              onHoldClick={onHoldClick}
              curved={curved}
              changes={changes}
              isNamed={section.name !== title}
              myBookings={myBookings}
            />
          ))}
        </div>
      </FitToWidth>
    </div>
  );
}
