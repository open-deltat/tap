// Who has which seat, as one number per seat of the whole stadium. The drawing, the list and the
// labels all read this, so they can't disagree.

import { SEAT_TOTAL, type Section } from "./bowl";
import { cellFromLabel } from "./seat-names";

export const SEAT = { unknown: 0, free: 1, taken: 2, mine: 3, picked: 4 } as const;
export type SeatState = (typeof SEAT)[keyof typeof SEAT];

interface Booked {
  id: string;
  label?: string | null;
}

/**
 * The seat each booking of a section stands on. A section sells places, not seats, so a label can
 * name no seat, or one that somebody else has too: those take the first seats left over, and the
 * seats drawn as taken always add up to the bookings there are.
 */
export function bookedCells(section: Section, bookings: readonly Booked[]): Map<number, string> {
  const cells = new Map<number, string>();
  const homeless: string[] = [];
  for (const booking of bookings.slice(0, section.capacity)) {
    const cell = cellFromLabel(section, booking.label);
    if (cell === null || cells.has(cell)) homeless.push(booking.id);
    else cells.set(cell, booking.id);
  }
  let next = 0;
  for (const id of homeless) {
    while (cells.has(next)) next += 1;
    cells.set(next, id);
  }
  return cells;
}

export interface StandState {
  section: Section;
  booked: ReadonlyMap<number, string>;
}

export interface Selection {
  section: Section;
  cells: ReadonlySet<number>;
}

export function seatStates(stands: readonly StandState[], selection: Selection | null, mine: ReadonlySet<string>): Uint8Array {
  const states = new Uint8Array(SEAT_TOTAL);
  for (const { section, booked } of stands) {
    states.fill(SEAT.free, section.firstSeat, section.firstSeat + section.capacity);
    for (const [cell, id] of booked) states[section.firstSeat + cell] = mine.has(id) ? SEAT.mine : SEAT.taken;
  }
  if (selection) {
    for (const cell of selection.cells) {
      const at = selection.section.firstSeat + cell;
      if (states[at] === SEAT.free) states[at] = SEAT.picked;
    }
  }
  return states;
}

export type Fill = "plenty" | "filling" | "nearly full" | "full";

export function fillOf(remaining: number, capacity: number): Fill {
  if (remaining <= 0) return "full";
  const share = remaining / capacity;
  if (share > 0.5) return "plenty";
  return share > 0.15 ? "filling" : "nearly full";
}
