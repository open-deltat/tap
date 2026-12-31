// Who has which seat, as one number per seat of the whole stadium. The drawing, the list and the
// labels all read this, so they can't disagree.

import { SEAT_TOTAL, SECTIONS, type Section } from "./bowl";
import { cellsFromLabel } from "./seat-names";

export const SEAT = { unknown: 0, free: 1, taken: 2, mine: 3, picked: 4 } as const;
export type SeatState = (typeof SEAT)[keyof typeof SEAT];

interface Booked {
  id: string;
  label?: string | null;
}

/**
 * The seats each booking of a section stands on. A section sells places, not seats, so a label can
 * name no seat, or only ones that somebody else has too: such a booking takes the first seat left
 * over, so that everybody who booked is drawn while there is room.
 */
export function bookedCells(section: Section, bookings: readonly Booked[]): Map<number, string> {
  const cells = new Map<number, string>();
  const homeless: string[] = [];
  for (const { id, label } of bookings) {
    const free = cellsFromLabel(section, label).filter((cell) => !cells.has(cell));
    if (free.length === 0) homeless.push(id);
    for (const cell of free) cells.set(cell, id);
  }
  let next = 0;
  for (const id of homeless) {
    while (cells.has(next)) next += 1;
    if (next >= section.capacity) break;
    cells.set(next, id);
  }
  return cells;
}

/** The seats of one stand that somebody has: other people, and the visitor. */
export interface StandSeats {
  taken: readonly number[];
  mine: readonly number[];
}

/**
 * Seats on their way to the browser: how many are not among them, how many are, how many are not, and
 * so on from the first seat. A full stand is two numbers and not 1,400.
 */
export function packCells(cells: readonly number[]): number[] {
  const lengths: number[] = [];
  let next = 0;
  for (const cell of [...cells].sort((a, b) => a - b)) {
    if (cell === next && lengths.length > 0) lengths[lengths.length - 1] += 1;
    else lengths.push(cell - next, 1);
    next = cell + 1;
  }
  return lengths;
}

export function unpackCells(lengths: readonly number[]): number[] {
  const cells: number[] = [];
  let next = 0;
  lengths.forEach((length, i) => {
    if (i % 2 === 1) for (let cell = next; cell < next + length; cell++) cells.push(cell);
    next += length;
  });
  return cells;
}

export interface Selection {
  section: Section;
  cells: ReadonlySet<number>;
}

/** What is picked without the seats that somebody booked since. */
export function stillFree(selection: Selection | null, stands: readonly (StandSeats | null)[] | null): Selection | null {
  const seats = selection && stands?.[selection.section.index];
  if (!seats) return selection;
  const gone = new Set([...seats.taken, ...seats.mine]);
  const cells = new Set([...selection.cells].filter((cell) => !gone.has(cell)));
  return cells.size === selection.cells.size ? selection : { section: selection.section, cells };
}

export const openSeats =(section: Section, seats: StandSeats) => section.capacity - seats.taken.length - seats.mine.length;

/** `stands` follows the order of SECTIONS; null is a stand nothing is known about yet. */
export function seatStates(stands: readonly (StandSeats | null)[], selection: Selection | null): Uint8Array {
  const states = new Uint8Array(SEAT_TOTAL);
  stands.forEach((seats, i) => {
    if (!seats) return;
    const { firstSeat, capacity } = SECTIONS[i];
    states.fill(SEAT.free, firstSeat, firstSeat + capacity);
    for (const cell of seats.taken) states[firstSeat + cell] = SEAT.taken;
    for (const cell of seats.mine) states[firstSeat + cell] = SEAT.mine;
  });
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
